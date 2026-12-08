-- Fit-Pro — Modo treinador (Incremento 1).
-- Execute no SQL Editor do Supabase, depois de 0022.
--
-- Decisão do usuário: qualquer conta pode ser treinadora de outras. O
-- treinador (1) cria a conta do aluno (via service role, no servidor —
-- lib/actions/coach.ts) ou gera um código de convite que um aluno que já
-- tem conta resgata; (2) importa CSV de treino direto na conta do aluno;
-- (3) enxerga TUDO do aluno (treino, histórico, evolução e nutrição).
--
-- Segurança:
--   * O vínculo só nasce por dois caminhos controlados: service role ao
--     criar a conta, ou `redeem_coach_invite` (o próprio aluno resgata o
--     código). Não há policy de INSERT em coach_students pra usuário comum.
--   * Treinador ganha SELECT em todas as tabelas do aluno e escrita só no
--     que é "montar treino" (templates, itens, exercícios, sinônimos, lote
--     de importação). Sessões, cargas e dieta do aluno continuam escritas
--     só pelo aluno.
--   * Todas as telas e RPCs existentes já filtram por user_id/auth.uid()
--     explicitamente (auditado antes desta migration), então as policies
--     novas de leitura não misturam dados do aluno nas telas do treinador.
--   * Qualquer um dos dois lados pode desfazer o vínculo a qualquer momento.

-- 1. Vínculo treinador → aluno -------------------------------------------
create table if not exists public.coach_students (
  id uuid primary key default gen_random_uuid(),
  coach_id uuid not null references auth.users (id) on delete cascade,
  student_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint coach_students_unique unique (coach_id, student_id),
  constraint coach_students_not_self check (coach_id <> student_id)
);

create index if not exists coach_students_student_idx on public.coach_students (student_id);

alter table public.coach_students enable row level security;

drop policy if exists "coach_students: select own" on public.coach_students;
create policy "coach_students: select own"
  on public.coach_students for select
  using (auth.uid() = coach_id or auth.uid() = student_id);

drop policy if exists "coach_students: delete own" on public.coach_students;
create policy "coach_students: delete own"
  on public.coach_students for delete
  using (auth.uid() = coach_id or auth.uid() = student_id);

-- 2. Códigos de convite (uso único, 7 dias) --------------------------------
create table if not exists public.coach_invites (
  code text primary key,
  coach_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references auth.users (id) on delete set null,
  used_at timestamptz
);

alter table public.coach_invites enable row level security;

drop policy if exists "coach_invites: select own" on public.coach_invites;
create policy "coach_invites: select own"
  on public.coach_invites for select
  using (auth.uid() = coach_id);

drop policy if exists "coach_invites: delete own" on public.coach_invites;
create policy "coach_invites: delete own"
  on public.coach_invites for delete
  using (auth.uid() = coach_id);

-- 3. Helpers ---------------------------------------------------------------
-- SECURITY DEFINER pra poder ser usado dentro de policies de outras tabelas
-- sem recursão de RLS; só responde sobre o próprio auth.uid().
create or replace function public.is_coach_of(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.coach_students
    where coach_id = auth.uid() and student_id = p_student_id
  );
$$;

create or replace function public.is_linked_with(p_other_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.coach_students
    where (coach_id = auth.uid() and student_id = p_other_id)
       or (student_id = auth.uid() and coach_id = p_other_id)
  );
$$;

-- 4. Leitura: treinador vê tudo do aluno -------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'workout_templates', 'workout_template_items', 'exercises', 'exercise_aliases',
    'csv_import_batches', 'workout_sessions', 'session_exercises', 'session_sets',
    'session_group_rest', 'sequence_state', 'schedule_settings', 'schedule_rules',
    'weekday_assignments', 'manual_overrides', 'external_activities',
    'foods', 'recipes', 'recipe_items', 'diet_templates', 'diet_meals', 'diet_meal_items',
    'diet_days', 'diet_day_meals', 'diet_day_items', 'extra_food_logs', 'diet_csv_import_batches'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', t || ': coach select', t);
    execute format(
      'create policy %I on public.%I for select using (public.is_coach_of(user_id))',
      t || ': coach select', t
    );
  end loop;
end;
$$;

-- Perfil: cada lado do vínculo enxerga o nome do outro.
drop policy if exists "profiles: select linked" on public.profiles;
create policy "profiles: select linked"
  on public.profiles for select
  using (public.is_linked_with(id));

-- 5. Escrita: treinador monta os treinos do aluno ----------------------------
do $$
declare
  t text;
begin
  foreach t in array array['workout_templates', 'workout_template_items', 'exercises', 'exercise_aliases']
  loop
    execute format('drop policy if exists %I on public.%I', t || ': coach insert', t);
    execute format(
      'create policy %I on public.%I for insert with check (public.is_coach_of(user_id))',
      t || ': coach insert', t
    );
    execute format('drop policy if exists %I on public.%I', t || ': coach update', t);
    execute format(
      'create policy %I on public.%I for update using (public.is_coach_of(user_id)) with check (public.is_coach_of(user_id))',
      t || ': coach update', t
    );
    execute format('drop policy if exists %I on public.%I', t || ': coach delete', t);
    execute format(
      'create policy %I on public.%I for delete using (public.is_coach_of(user_id))',
      t || ': coach delete', t
    );
  end loop;
end;
$$;

drop policy if exists "csv_import_batches: coach insert" on public.csv_import_batches;
create policy "csv_import_batches: coach insert"
  on public.csv_import_batches for insert
  with check (public.is_coach_of(user_id));

-- 6. Convites ---------------------------------------------------------------
-- Código de 8 caracteres sem letras/números ambíguos (0/O, 1/I/L).
create or replace function public.create_coach_invite()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code text;
  i int;
begin
  if auth.uid() is null then
    raise exception 'Não autenticado';
  end if;

  loop
    v_code := '';
    for i in 1..8 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.coach_invites where code = v_code);
  end loop;

  insert into public.coach_invites (code, coach_id) values (v_code, auth.uid());
  return v_code;
end;
$$;

-- O ALUNO resgata o código: só aí o vínculo é criado (consentimento dele).
create or replace function public.redeem_coach_invite(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invite public.coach_invites%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Não autenticado';
  end if;

  select * into v_invite
  from public.coach_invites
  where code = upper(btrim(p_code))
  for update;

  if not found then
    raise exception 'Código de convite inválido';
  end if;
  if v_invite.used_at is not null then
    raise exception 'Este código já foi usado — peça um novo ao seu treinador';
  end if;
  if v_invite.expires_at < now() then
    raise exception 'Este código expirou — peça um novo ao seu treinador';
  end if;
  if v_invite.coach_id = auth.uid() then
    raise exception 'Você não pode usar o seu próprio código';
  end if;

  insert into public.coach_students (coach_id, student_id)
  values (v_invite.coach_id, auth.uid())
  on conflict (coach_id, student_id) do nothing;

  update public.coach_invites
  set used_by = auth.uid(), used_at = now()
  where code = v_invite.code;

  return v_invite.coach_id;
end;
$$;

-- 7. Listagens com nome e e-mail (e-mail vem de auth.users, por isso
--    SECURITY DEFINER — mas sempre restrito aos vínculos do próprio usuário).
create or replace function public.list_my_students()
returns table (student_id uuid, display_name text, email text, linked_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select cs.student_id, p.display_name, u.email::text, cs.created_at
  from public.coach_students cs
  join auth.users u on u.id = cs.student_id
  left join public.profiles p on p.id = cs.student_id
  where cs.coach_id = auth.uid()
  order by coalesce(p.display_name, u.email::text);
$$;

create or replace function public.list_my_coaches()
returns table (coach_id uuid, display_name text, email text, linked_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select cs.coach_id, p.display_name, u.email::text, cs.created_at
  from public.coach_students cs
  join auth.users u on u.id = cs.coach_id
  left join public.profiles p on p.id = cs.coach_id
  where cs.student_id = auth.uid()
  order by coalesce(p.display_name, u.email::text);
$$;

-- 8. Importação de CSV para outro usuário ----------------------------------
-- Mesma lógica do import_workout_csv (0004), parametrizada pelo dono dos
-- dados. Também resolve exercício pelo nome NORMALIZADO e pelos sinônimos
-- (Catálogo Inteligente, 0018/0019) — antes, um nome que só batia por
-- acento/sinônimo tentava criar um exercício novo e esbarrava no trigger
-- anti-duplicata.
create or replace function public.import_workout_csv_for_user(
  p_user_id uuid,
  p_file_name text,
  p_workouts jsonb
)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_workout jsonb;
  v_item jsonb;
  v_template_id uuid;
  v_exercise_id uuid;
  v_order_index int;
  v_templates_result jsonb := '[]'::jsonb;
  v_workouts_count int := 0;
  v_items_count int := 0;
  v_exercises_created int := 0;
begin
  if p_user_id is null or (p_user_id <> auth.uid() and not public.is_coach_of(p_user_id)) then
    raise exception 'Sem permissão para importar treinos para este usuário';
  end if;

  if p_workouts is null or jsonb_array_length(p_workouts) = 0 then
    raise exception 'Nenhum treino para importar';
  end if;

  for v_workout in select * from jsonb_array_elements(p_workouts)
  loop
    v_workouts_count := v_workouts_count + 1;
    v_template_id := null;

    select id into v_template_id
    from public.workout_templates
    where user_id = p_user_id
      and code = (v_workout ->> 'code')
      and deleted_at is null;

    if v_template_id is null then
      insert into public.workout_templates (user_id, name, code)
      values (p_user_id, v_workout ->> 'name', v_workout ->> 'code')
      returning id into v_template_id;
    else
      update public.workout_templates
      set name = v_workout ->> 'name'
      where id = v_template_id;

      delete from public.workout_template_items where template_id = v_template_id;
    end if;

    for v_item in select * from jsonb_array_elements(v_workout -> 'items')
    loop
      v_exercise_id := null;

      select id into v_exercise_id
      from public.exercises
      where user_id = p_user_id
        and deleted_at is null
        and public.normalize_exercise_name(name) = public.normalize_exercise_name(v_item ->> 'exercise_name')
      limit 1;

      if v_exercise_id is null then
        select ea.exercise_id into v_exercise_id
        from public.exercise_aliases ea
        join public.exercises e on e.id = ea.exercise_id and e.deleted_at is null
        where ea.user_id = p_user_id
          and public.normalize_exercise_name(ea.alias) = public.normalize_exercise_name(v_item ->> 'exercise_name')
        limit 1;
      end if;

      if v_exercise_id is null then
        insert into public.exercises (
          user_id, name, muscle_group, category, metric_type, image_url, gif_url, video_url
        )
        values (
          p_user_id,
          v_item ->> 'exercise_name',
          v_item ->> 'muscle_group',
          nullif(v_item ->> 'category', ''),
          v_item ->> 'exercise_type',
          nullif(v_item ->> 'image_url', ''),
          nullif(v_item ->> 'gif_url', ''),
          nullif(v_item ->> 'video_url', '')
        )
        returning id into v_exercise_id;
        v_exercises_created := v_exercises_created + 1;
      end if;

      v_order_index := (v_item ->> 'order_index')::int;

      insert into public.workout_template_items (
        template_id, user_id, order_index, group_type, group_id, group_order, exercise_id,
        sets, reps_min, reps_max, duration_target_seconds, distance_target_meters,
        initial_load_kg, rest_seconds, technique, notes
      )
      values (
        v_template_id, p_user_id, v_order_index,
        v_item ->> 'group_type',
        nullif(v_item ->> 'group_id', ''),
        nullif(v_item ->> 'group_order', '')::int,
        v_exercise_id,
        (v_item ->> 'sets')::int,
        nullif(v_item ->> 'reps_min', '')::int,
        nullif(v_item ->> 'reps_max', '')::int,
        nullif(v_item ->> 'duration_target_seconds', '')::int,
        nullif(v_item ->> 'distance_target_meters', '')::numeric,
        nullif(v_item ->> 'initial_load_kg', '')::numeric,
        (v_item ->> 'rest_seconds')::int,
        nullif(v_item ->> 'technique', ''),
        nullif(v_item ->> 'notes', '')
      );

      v_items_count := v_items_count + 1;
    end loop;

    v_templates_result := v_templates_result || jsonb_build_object(
      'id', v_template_id,
      'code', v_workout ->> 'code',
      'name', v_workout ->> 'name'
    );
  end loop;

  insert into public.csv_import_batches (
    user_id, file_name, workouts_count, items_count, exercises_created_count
  )
  values (p_user_id, p_file_name, v_workouts_count, v_items_count, v_exercises_created);

  return jsonb_build_object(
    'templates', v_templates_result,
    'workouts_count', v_workouts_count,
    'items_count', v_items_count,
    'exercises_created_count', v_exercises_created
  );
end;
$$;

-- A importação "pra mim" passa a usar a mesma função (ganha a resolução
-- por nome normalizado/sinônimo).
create or replace function public.import_workout_csv(p_file_name text, p_workouts jsonb)
returns jsonb
language sql
security invoker
as $$
  select public.import_workout_csv_for_user(auth.uid(), p_file_name, p_workouts);
$$;

revoke execute on function public.is_coach_of(uuid) from anon;
revoke execute on function public.is_linked_with(uuid) from anon;
revoke execute on function public.create_coach_invite() from anon;
revoke execute on function public.redeem_coach_invite(text) from anon;
revoke execute on function public.list_my_students() from anon;
revoke execute on function public.list_my_coaches() from anon;
