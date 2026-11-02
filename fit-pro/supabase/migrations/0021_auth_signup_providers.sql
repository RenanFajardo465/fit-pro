-- Fit-Pro — cadastro público (e-mail/senha) + login Google.
-- Execute no SQL Editor do Supabase, depois de 0020.
--
-- Não cria nada novo: só ajusta `handle_new_user()` (criada na 0001) pra
-- aproveitar o nome que o Google já manda no metadata do usuário (chaves
-- "full_name"/"name") quando a conta vem do login Google, em vez de cair
-- direto no prefixo do e-mail. Cadastro por e-mail/senha continua usando
-- "display_name" (campo "Nome" do formulário de cadastro) como antes.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(
      new.raw_user_meta_data ->> 'display_name',
      new.raw_user_meta_data ->> 'full_name',
      new.raw_user_meta_data ->> 'name',
      split_part(new.email, '@', 1)
    )
  );
  return new;
end;
$$;
