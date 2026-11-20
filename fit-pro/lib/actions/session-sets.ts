"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

export type SetActionResult = { error: string } | { ok: true };

type SetValues = {
  weightKg: number | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceMeters: number | null;
};

type CompleteSetInput = SetValues & {
  setId: string;
  sessionId: string;
  sessionExerciseId: string;
};

/**
 * Rejeita NaN/Infinity/negativo antes de chegar no banco. Sem isso, um
 * `NaN` (ex.: "12,5" convertido com Number() no client) virava `null` no
 * JSON do supabase-js e a carga era perdida em silêncio.
 */
function invalidValue(values: SetValues): string | null {
  const entries: [string, number | null][] = [
    ["Carga", values.weightKg],
    ["Repetições", values.reps],
    ["Duração", values.durationSeconds],
    ["Distância", values.distanceMeters],
  ];
  for (const [label, value] of entries) {
    if (value === null) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      return `${label} inválida — use só números (ex.: 12,5).`;
    }
  }
  return null;
}

/**
 * Carga por exercício: grava a carga em `session_exercises.general_load_kg`
 * (lido por `start_workout_session` pra sugerir a carga da próxima vez) e
 * replica o mesmo valor em TODAS as séries já concluídas do exercício nesta
 * sessão — a carga não varia mais por série.
 */
async function applyExerciseLoad(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  sessionExerciseId: string,
  weightKg: number
): Promise<string | null> {
  const { error: exError } = await supabase
    .from("session_exercises")
    .update({ general_load_kg: weightKg })
    .eq("id", sessionExerciseId)
    .eq("user_id", userId);
  if (exError) return `Erro ao salvar carga: ${exError.message}`;

  const { error: setsError } = await supabase
    .from("session_sets")
    .update({ weight_kg: weightKg })
    .eq("session_exercise_id", sessionExerciseId)
    .eq("user_id", userId)
    .eq("status", "completed");
  if (setsError) return `Erro ao replicar carga nas séries: ${setsError.message}`;

  return null;
}

/**
 * Marca uma série como concluída — ou atualiza os valores de uma série já
 * concluída, ao reabrir para correção (mesmo endpoint para os dois casos).
 * Se vier carga, ela vale para o exercício inteiro (ver `applyExerciseLoad`).
 */
export async function completeSet(input: CompleteSetInput): Promise<SetActionResult> {
  const invalid = invalidValue(input);
  if (invalid) return { error: invalid };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada — faça login novamente." };

  const { error: setError } = await supabase
    .from("session_sets")
    .update({
      status: "completed",
      weight_kg: input.weightKg,
      reps: input.reps,
      duration_seconds: input.durationSeconds,
      distance_meters: input.distanceMeters,
      completed_at: new Date().toISOString(),
    })
    .eq("id", input.setId)
    .eq("user_id", user.id);

  if (setError) return { error: `Erro ao salvar série: ${setError.message}` };

  if (input.weightKg !== null) {
    const loadError = await applyExerciseLoad(supabase, user.id, input.sessionExerciseId, input.weightKg);
    if (loadError) return { error: loadError };
  }

  revalidatePath(`/treino/sessao/${input.sessionId}`);
  return { ok: true };
}

/**
 * Altera a carga do exercício depois de já ter séries concluídas (o usuário
 * corrigiu o campo de carga do card) — atualiza a carga do exercício e
 * todas as séries concluídas dele, sem mexer em reps/status.
 */
export async function setExerciseLoad(input: {
  sessionId: string;
  sessionExerciseId: string;
  weightKg: number;
}): Promise<SetActionResult> {
  if (typeof input.weightKg !== "number" || !Number.isFinite(input.weightKg) || input.weightKg < 0) {
    return { error: "Carga inválida — use só números (ex.: 12,5)." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada — faça login novamente." };

  const loadError = await applyExerciseLoad(supabase, user.id, input.sessionExerciseId, input.weightKg);
  if (loadError) return { error: loadError };

  revalidatePath(`/treino/sessao/${input.sessionId}`);
  return { ok: true };
}

/**
 * Desfaz uma série marcada por engano — volta para pending e limpa os
 * valores registrados, liberando-a de novo como a série corrente.
 */
export async function uncompleteSet(input: {
  setId: string;
  sessionId: string;
}): Promise<SetActionResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada — faça login novamente." };

  const { error } = await supabase
    .from("session_sets")
    .update({
      status: "pending",
      weight_kg: null,
      reps: null,
      duration_seconds: null,
      distance_meters: null,
      completed_at: null,
    })
    .eq("id", input.setId)
    .eq("user_id", user.id);

  if (error) return { error: `Erro ao desfazer série: ${error.message}` };

  revalidatePath(`/treino/sessao/${input.sessionId}`);
  return { ok: true };
}
