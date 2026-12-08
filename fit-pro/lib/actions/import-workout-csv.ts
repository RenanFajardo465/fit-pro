"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { parseWorkoutCsv, type CsvRowIssue } from "@/lib/csv/workout-import";
import { normalizeExerciseName } from "@/lib/workout/exercise-normalize";

export type ImportWorkoutCsvSummary = {
  workouts_count: number;
  items_count: number;
  exercises_created_count: number;
  templates: { id: string; code: string; name: string }[];
};

export type ImportWorkoutCsvResult =
  | { error: string; rowErrors?: CsvRowIssue[] }
  | { success: true; summary: ImportWorkoutCsvSummary };

export type ImportWorkoutCsvOptions = {
  /**
   * Decisões tomadas na prévia para nomes do CSV PARECIDOS (não idênticos)
   * com exercícios da biblioteca. Chave = nome do CSV normalizado; valor =
   * id do exercício existente a usar, ou "new" pra criar um exercício novo.
   */
  exerciseChoices?: Record<string, string>;
  /** Nomes do CSV (normalizados) que devem virar sinônimo do exercício escolhido. */
  saveAsAlias?: string[];
};

/**
 * Recebe o texto bruto do CSV (não o resultado já processado no navegador)
 * e reparseia do zero com a mesma função usada no preview — o servidor
 * nunca confia no agrupamento calculado no cliente (Fase 0, seção 22).
 */
export async function importWorkoutCsv(
  fileName: string,
  csvText: string,
  /** Modo treinador: id do aluno que vai receber os treinos (omitido = eu mesmo). */
  targetUserId?: string,
  options: ImportWorkoutCsvOptions = {}
): Promise<ImportWorkoutCsvResult> {
  const parsed = parseWorkoutCsv(csvText);
  if (parsed.errors.length > 0 || parsed.workouts.length === 0) {
    return {
      error: "CSV inválido — corrija os erros indicados e tente novamente.",
      rowErrors: parsed.errors,
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const ownerId = targetUserId && targetUserId !== user.id ? targetUserId : user.id;

  // Resolve cada nome do CSV para o nome OFICIAL do exercício já existente
  // (por nome normalizado, por sinônimo ou pela escolha feita na prévia).
  // Assim a RPC sempre encontra o exercício e nunca tenta criar uma
  // duplicata que o trigger anti-duplicata (0019) bloquearia.
  const { data: exercises, error: exercisesError } = await supabase
    .from("exercises")
    .select("id, name, exercise_aliases(alias)")
    .eq("user_id", ownerId)
    .is("deleted_at", null);
  if (exercisesError) {
    return { error: `Erro ao carregar a biblioteca de exercícios: ${exercisesError.message}` };
  }

  const byId = new Map<string, string>();
  const byNormalized = new Map<string, { id: string; name: string }>();
  for (const e of exercises ?? []) {
    byId.set(e.id, e.name);
    byNormalized.set(normalizeExerciseName(e.name), { id: e.id, name: e.name });
  }
  for (const e of exercises ?? []) {
    for (const a of e.exercise_aliases ?? []) {
      const key = normalizeExerciseName(a.alias);
      if (!byNormalized.has(key)) byNormalized.set(key, { id: e.id, name: e.name });
    }
  }

  const choices = options.exerciseChoices ?? {};
  const aliasesToSave = new Map<string, { exerciseId: string; alias: string }>();
  const saveAsAlias = new Set(options.saveAsAlias ?? []);

  for (const workout of parsed.workouts) {
    for (const item of workout.items) {
      const key = normalizeExerciseName(item.exercise_name);
      const exact = byNormalized.get(key);
      if (exact) {
        item.exercise_name = exact.name;
        continue;
      }
      const chosenId = choices[key];
      if (chosenId && chosenId !== "new") {
        const officialName = byId.get(chosenId);
        if (!officialName) {
          return { error: `Exercício escolhido para "${item.exercise_name}" não foi encontrado na biblioteca.` };
        }
        if (saveAsAlias.has(key) && !aliasesToSave.has(key)) {
          aliasesToSave.set(key, { exerciseId: chosenId, alias: item.exercise_name.trim() });
        }
        item.exercise_name = officialName;
      }
    }
  }

  // A permissão real (ser treinador vinculado ao aluno) é checada dentro da
  // RPC e pelo RLS — aqui só escolhe qual função chamar.
  const { data, error } =
    ownerId !== user.id
      ? await supabase.rpc("import_workout_csv_for_user", {
          p_user_id: ownerId,
          p_file_name: fileName,
          p_workouts: parsed.workouts,
        })
      : await supabase.rpc("import_workout_csv", {
          p_file_name: fileName,
          p_workouts: parsed.workouts,
        });

  if (error) {
    return { error: `Erro ao importar: ${error.message}` };
  }

  // Sinônimos são um extra: se algum falhar (ex.: RLS no modo treinador ou
  // colisão), a importação em si já foi concluída e não deve ser desfeita.
  for (const { exerciseId, alias } of aliasesToSave.values()) {
    await supabase.from("exercise_aliases").insert({ exercise_id: exerciseId, user_id: ownerId, alias });
  }

  revalidatePath("/treino/templates");
  revalidatePath("/treino/importar");
  revalidatePath("/treino/biblioteca");
  if (targetUserId) revalidatePath(`/mais/alunos/${targetUserId}`);

  return { success: true, summary: data as ImportWorkoutCsvSummary };
}
