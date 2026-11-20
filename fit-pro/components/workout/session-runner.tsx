"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Check, CheckCircle2, ChevronDown, ChevronUp, ArrowUp, Volume2, VolumeX, Circle, CloudOff, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useSessionSync } from "@/lib/offline/use-session-sync";
import {
  MUSCLE_GROUP_LABELS,
  GROUP_TYPE_LABELS,
  groupTypeForSize,
  metricUsesReps,
  metricUsesLoad,
  metricUsesDuration,
  metricUsesDistance,
  type MuscleGroup,
} from "@/lib/workout/vocabulary";
import {
  buildClusters,
  getGroupKey,
  getCurrentRound,
  getJustFinishedRound,
  isRoundComplete,
  getActiveGroupKey,
  computeRemainingSeconds,
} from "@/lib/workout/session-rounds";
import { startRest, pauseRest, resumeRest, adjustRest, skipRest } from "@/lib/actions/session-rest";
import { finishWorkoutSession } from "@/lib/actions/session";
import { AbandonSessionButton } from "@/components/workout/abandon-session-button";
import { parseDecimalInput, parseIntegerInput, formatDecimalInput, formatKg } from "@/lib/workout/parse-number";

export type SessionExerciseForRunner = {
  id: string;
  exercise_name: string;
  muscle_group: string;
  metric_type: string;
  order_index: number;
  group_type: string;
  group_id: string | null;
  sets: number;
  reps_min: number | null;
  reps_max: number | null;
  duration_target_seconds: number | null;
  distance_target_meters: number | null;
  /** Carga sugerida no template (Etapa B: referência informativa, nunca preenche o campo sozinha). */
  initial_load_kg: number | null;
  /** Última carga REAL registrada pra este exercício (nesta sessão ou numa anterior) — null se nunca feito. */
  general_load_kg: number | null;
  rest_seconds: number;
};

export type SessionSetForRunner = {
  id: string;
  session_exercise_id: string;
  set_number: number;
  status: "pending" | "completed" | "skipped";
  weight_kg: number | null;
  reps: number | null;
  duration_seconds: number | null;
  distance_meters: number | null;
};

export type RestTimerState = {
  restEndsAt: string | null;
  pausedRemainingSeconds: number | null;
};

type SetValues = {
  weightKg: number | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceMeters: number | null;
};

/** Valores do formulário (camelCase) → colunas de `session_sets` (snake_case) pro estado local. */
function toSetColumns(values: SetValues) {
  return {
    weight_kg: values.weightKg,
    reps: values.reps,
    duration_seconds: values.durationSeconds,
    distance_meters: values.distanceMeters,
  };
}

/** Copia a carga do exercício pra todas as séries concluídas dele (estado local). */
function withExerciseLoad(list: SessionSetForRunner[], exerciseId: string, weightKg: number | null) {
  if (weightKg === null) return list;
  return list.map((s) =>
    s.session_exercise_id === exerciseId && s.status === "completed" ? { ...s, weight_kg: weightKg } : s
  );
}

/** Valores de série sem carga — a carga vem do campo do exercício. */
type SetFieldValues = Omit<SetValues, "weightKg">;

// Um único AudioContext reaproveitado entre descansos — criado (ou
// retomado) sempre dentro de um gesto real do usuário ("Concluir série"),
// o que evita a política de autoplay do navegador bloquear o som quando o
// descanso termina minutos depois, fora de qualquer clique.
let sharedAudioCtx: AudioContext | null = null;

function ensureAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!sharedAudioCtx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      sharedAudioCtx = new Ctor();
    }
    if (sharedAudioCtx.state === "suspended") void sharedAudioCtx.resume();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/** Dois bipes curtos — alerta de fim de descanso (Fase 0, seções 14-15: incluído por padrão, com mudo por sessão). */
function playBeep() {
  const ctx = ensureAudioContext();
  if (!ctx) return;
  [0, 0.25].forEach((offset) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 880;
    const t0 = ctx.currentTime + offset;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.2, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(t0);
    oscillator.stop(t0 + 0.22);
  });
}

function restKey(groupKey: string, roundNumber: number) {
  return `${groupKey}:${roundNumber}`;
}

// Funções puras de módulo (fora do componente) que encapsulam Date.now()/
// `new Date()` sem argumento — o React Compiler sinaliza esses dois como
// chamadas impuras quando aparecem direto dentro do corpo de um componente,
// mas não quando estão numa função auxiliar comum como estas (mesmo padrão
// de getHoursSince em lib/date/today.ts, Fase 3 Incremento 1).
function isoNowPlusSeconds(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function isoNow(): string {
  return new Date().toISOString();
}

/**
 * Fase 3, Incremento 3: rodadas de bi-set/tri-set/superset (2 checks
 * individuais por bloco, não 1 compartilhado) + cronômetro de descanso.
 * Estado local otimista, como no Incremento 2 — o cronômetro em si sempre
 * deriva de rest_ends_at (nunca decrementa um contador em memória), então
 * sobrevive a segundo plano/bloqueio de tela sem perder precisão.
 */
export function SessionRunner({
  sessionId,
  exercises,
  sets,
  restRows,
}: {
  sessionId: string;
  exercises: SessionExerciseForRunner[];
  sets: SessionSetForRunner[];
  restRows: { group_key: string; round_number: number; rest_ends_at: string | null; paused_remaining_seconds: number | null }[];
}) {
  const [setsState, setSetsState] = useState(sets);
  const [editingSetId, setEditingSetId] = useState<string | null>(null);
  // Etapa D: ids de exercício cujo estado padrão de colapso (concluído
  // começa fechado, pendente começa aberto) foi invertido por um toque
  // manual do usuário.
  const [toggledCollapseIds, setToggledCollapseIds] = useState<Set<string>>(new Set());
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const [muted, setMuted] = useState(false);
  const [dismissedRestKeys, setDismissedRestKeys] = useState<Set<string>>(new Set());

  // Fase 0, seção 11 (resiliência offline): se a chamada ao servidor falhar
  // por falta de rede, a mutação é enfileirada e sincronizada sozinha
  // quando a conexão voltar — ver lib/offline/use-session-sync.ts.
  const { queueLength, isSyncing, isOnline, safeCompleteSet, safeUncompleteSet, safeSetExerciseLoad } = useSessionSync();

  // Carga por exercício: um único campo de carga por exercício (no card),
  // usado em todas as séries. Começa com a carga já registrada nesta sessão
  // (retomada) ou, se ainda não houver, com a última carga real do
  // exercício trazida por `start_workout_session` (`general_load_kg`).
  const [loadInputs, setLoadInputs] = useState<Map<string, string>>(
    () =>
      new Map(
        exercises.map((ex) => {
          const doneWithWeight = sets
            .filter((s) => s.session_exercise_id === ex.id && s.status === "completed" && s.weight_kg != null)
            .sort((a, b) => b.set_number - a.set_number)[0];
          return [ex.id, formatDecimalInput(doneWithWeight?.weight_kg ?? ex.general_load_kg)];
        })
      )
  );
  const [loadErrors, setLoadErrors] = useState<Map<string, string>>(new Map());

  function setLoadError(exerciseId: string, message: string | null) {
    setLoadErrors((prev) => {
      const next = new Map(prev);
      if (message) next.set(exerciseId, message);
      else next.delete(exerciseId);
      return next;
    });
  }

  /** Carga atual do campo do exercício: `null` se vazio/não se aplica, `NaN` se inválida. */
  function resolveExerciseLoad(exercise: SessionExerciseForRunner): number | null {
    if (!metricUsesLoad(exercise.metric_type)) return null;
    return parseDecimalInput(loadInputs.get(exercise.id) ?? "");
  }

  function handleLoadChange(exerciseId: string, value: string) {
    setLoadInputs((prev) => new Map(prev).set(exerciseId, value));
    setLoadError(exerciseId, null);
  }

  /**
   * Ao sair do campo de carga: se já existem séries concluídas com outra
   * carga, atualiza todas (e a carga do exercício no banco). Sem séries
   * concluídas ainda, não precisa salvar nada agora — a carga vai junto com
   * a primeira série concluída.
   */
  async function handleLoadCommit(exercise: SessionExerciseForRunner) {
    const value = resolveExerciseLoad(exercise);
    if (value === null) return;
    if (Number.isNaN(value)) {
      setLoadError(exercise.id, "Carga inválida — use só números (ex.: 12,5).");
      return;
    }
    setLoadInputs((prev) => new Map(prev).set(exercise.id, formatDecimalInput(value)));

    const affected = setsState.filter(
      (s) => s.session_exercise_id === exercise.id && s.status === "completed" && s.weight_kg !== value
    );
    if (affected.length === 0) return;

    const previousById = new Map(affected.map((s) => [s.id, s]));
    setSetsState((prev) => withExerciseLoad(prev, exercise.id, value));

    const result = await safeSetExerciseLoad({ sessionId, sessionExerciseId: exercise.id, weightKg: value });
    if (result && "error" in result) {
      setSetsState((prev) => prev.map((s) => previousById.get(s.id) ?? s));
      setLoadError(exercise.id, result.error);
    }
  }

  const [restTimers, setRestTimers] = useState<Map<string, RestTimerState>>(() => {
    const map = new Map<string, RestTimerState>();
    for (const r of restRows) {
      map.set(restKey(r.group_key, r.round_number), {
        restEndsAt: r.rest_ends_at,
        pausedRemainingSeconds: r.paused_remaining_seconds,
      });
    }
    return map;
  });

  const clusters = useMemo(() => buildClusters(exercises), [exercises]);

  const totalSets = setsState.length;
  const completedCount = setsState.filter((s) => s.status === "completed").length;
  const pendingCount = setsState.filter((s) => s.status === "pending").length;

  const [confirmFinish, setConfirmFinish] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [isFinishing, startFinishTransition] = useTransition();
  // Etapa F: modal que abre sozinha ao concluir a última série pendente do
  // treino — ver o `if` de transição dentro de handleSaveSet/handleSaveRound.
  const [showAutoFinishDialog, setShowAutoFinishDialog] = useState(false);

  function doFinish() {
    setFinishError(null);
    startFinishTransition(async () => {
      const result = await finishWorkoutSession(sessionId);
      if (result && "error" in result) setFinishError(result.error);
    });
  }

  function handleFinishClick() {
    if (pendingCount > 0 && !confirmFinish) {
      setConfirmFinish(true);
      return;
    }
    doFinish();
  }

  // FAB "ir para exercício atual": aponta pro primeiro bloco ainda não
  // concluído (não uma série específica — um bloco pode ter mais de uma
  // série "corrente" ao mesmo tempo, uma por exercício da rodada).
  const activeGroupKey = useMemo(() => getActiveGroupKey(clusters, setsState), [clusters, setsState]);

  const [notIntersecting, setNotIntersecting] = useState(false);
  useEffect(() => {
    if (!activeGroupKey) return;
    const el = document.getElementById(`session-cluster-${activeGroupKey}`);
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setNotIntersecting(!entry.isIntersecting), {
      threshold: 0.15,
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeGroupKey]);
  const showFab = Boolean(activeGroupKey) && notIntersecting;

  // Etapa E: âncora visual pro bloco de descanso. `justStartedRestKey` é
  // setado por `triggerStartRest` assim que uma rodada termina; este
  // efeito roda depois do React já ter desenhado o `RestTimerCard`
  // correspondente (o card carrega `id={session-rest-<key>}`), rola até
  // ele e o mantém destacado por um instante antes de limpar sozinho.
  const [justStartedRestKey, setJustStartedRestKey] = useState<string | null>(null);
  useEffect(() => {
    if (!justStartedRestKey) return;
    const el = document.getElementById(`session-rest-${justStartedRestKey}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    const timeout = setTimeout(() => setJustStartedRestKey(null), 1600);
    return () => clearTimeout(timeout);
  }, [justStartedRestKey]);

  function scrollToActiveCluster() {
    if (!activeGroupKey) return;
    document.getElementById(`session-cluster-${activeGroupKey}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function handleSaveSet(
    setId: string,
    exerciseId: string,
    groupKey: string,
    clusterExerciseIds: string[],
    roundRestSeconds: number,
    values: SetValues
  ) {
    // Desbloqueia o áudio dentro deste gesto do usuário — antes de qualquer
    // await — para o bipe do descanso funcionar mesmo minutos depois.
    ensureAudioContext();

    const previous = setsState.find((s) => s.id === setId);
    if (!previous) return;

    // Etapa F: só dispara a modal automática na TRANSIÇÃO pra "tudo
    // concluído" — reabrir/corrigir uma série de um treino já finalizado
    // não deve reabrir a modal de novo a cada correção.
    const wasIncomplete = setsState.some((s) => s.status === "pending");

    const nextSets = withExerciseLoad(
      setsState.map((s) =>
        s.id === setId ? { ...s, status: "completed" as const, ...toSetColumns(values) } : s
      ),
      exerciseId,
      values.weightKg
    );
    const previousExerciseSets = new Map(
      setsState.filter((s) => s.session_exercise_id === exerciseId).map((s) => [s.id, s])
    );
    setSetsState(nextSets);
    setSavingIds((prev) => new Set(prev).add(setId));
    setErrors((prev) => {
      const next = new Map(prev);
      next.delete(setId);
      return next;
    });

    const result = await safeCompleteSet({
      setId,
      sessionId,
      sessionExerciseId: exerciseId,
      ...values,
    });

    setSavingIds((prev) => {
      const next = new Set(prev);
      next.delete(setId);
      return next;
    });

    if (result && "error" in result) {
      setSetsState((prev) => prev.map((s) => previousExerciseSets.get(s.id) ?? s));
      setErrors((prev) => new Map(prev).set(setId, result.error));
      return;
    }

    setEditingSetId(null);

    const roundNumber = previous.set_number;
    if (roundRestSeconds > 0 && isRoundComplete(clusterExerciseIds, roundNumber, nextSets)) {
      void triggerStartRest(groupKey, roundNumber, roundRestSeconds);
    }

    if (wasIncomplete && nextSets.every((s) => s.status !== "pending")) {
      setShowAutoFinishDialog(true);
    }
  }

  /**
   * Etapa C: conclusão unificada de uma rodada de bi-set/tri-set/superset —
   * mesmo formato de `handleSaveSet` (otimista, depois reconcilia com o
   * resultado real), só que pra vários `session_sets` de uma vez. Uma
   * falha isolada não desfaz as outras entradas que deram certo — só a(s)
   * que falhou(aram) volta(m) pro estado anterior, e o descanso da rodada
   * só dispara se TODAS tiverem sido salvas com sucesso.
   */
  async function handleSaveRound(
    groupKey: string,
    roundNumber: number,
    clusterExerciseIds: string[],
    roundRestSeconds: number,
    entries: { setId: string; exerciseId: string; values: SetValues }[]
  ) {
    ensureAudioContext();

    const previousBySetId = new Map(entries.map((e) => [e.setId, setsState.find((s) => s.id === e.setId)]));
    const valuesBySetId = new Map(entries.map((e) => [e.setId, e.values]));

    // Etapa F: mesmo raciocínio de handleSaveSet — só dispara na transição.
    const wasIncomplete = setsState.some((s) => s.status === "pending");

    let nextSets = setsState.map((s) =>
      valuesBySetId.has(s.id) ? { ...s, status: "completed" as const, ...toSetColumns(valuesBySetId.get(s.id)!) } : s
    );
    for (const e of entries) nextSets = withExerciseLoad(nextSets, e.exerciseId, e.values.weightKg);
    const roundExerciseIds = new Set(entries.map((e) => e.exerciseId));
    const previousRoundSets = new Map(
      setsState.filter((s) => roundExerciseIds.has(s.session_exercise_id)).map((s) => [s.id, s])
    );
    setSetsState(nextSets);
    setSavingIds((prev) => {
      const next = new Set(prev);
      entries.forEach((e) => next.add(e.setId));
      return next;
    });
    setErrors((prev) => {
      const next = new Map(prev);
      entries.forEach((e) => next.delete(e.setId));
      return next;
    });

    const results = await Promise.all(
      entries.map((e) => safeCompleteSet({ setId: e.setId, sessionId, sessionExerciseId: e.exerciseId, ...e.values }))
    );

    setSavingIds((prev) => {
      const next = new Set(prev);
      entries.forEach((e) => next.delete(e.setId));
      return next;
    });

    const failedSetIds = new Set<string>();
    const failedMessages = new Map<string, string>();
    results.forEach((result, i) => {
      if (result && "error" in result) {
        failedSetIds.add(entries[i].setId);
        failedMessages.set(entries[i].setId, result.error);
      }
    });

    if (failedSetIds.size > 0) {
      // Volta ao estado anterior todas as séries dos exercícios que falharam
      // (a série da rodada e a carga replicada nas séries já concluídas).
      const failedExerciseIds = new Set(entries.filter((e) => failedSetIds.has(e.setId)).map((e) => e.exerciseId));
      setSetsState((prev) =>
        prev.map((s) =>
          failedExerciseIds.has(s.session_exercise_id) ? (previousRoundSets.get(s.id) ?? previousBySetId.get(s.id) ?? s) : s
        )
      );
      setErrors((prev) => {
        const next = new Map(prev);
        failedMessages.forEach((msg, id) => next.set(id, msg));
        return next;
      });
      return;
    }

    if (roundRestSeconds > 0 && isRoundComplete(clusterExerciseIds, roundNumber, nextSets)) {
      void triggerStartRest(groupKey, roundNumber, roundRestSeconds);
    }

    if (wasIncomplete && nextSets.every((s) => s.status !== "pending")) {
      setShowAutoFinishDialog(true);
    }
  }

  async function triggerStartRest(groupKey: string, roundNumber: number, seconds: number) {
    const key = restKey(groupKey, roundNumber);
    const endsAt = isoNowPlusSeconds(seconds);
    setRestTimers((prev) => new Map(prev).set(key, { restEndsAt: endsAt, pausedRemainingSeconds: null }));
    setDismissedRestKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    // Etapa E: âncora visual — assim que o descanso desta rodada começa, o
    // efeito abaixo (ligado a este estado) rola a tela até o card do
    // cronômetro e o destaca por um instante, pra ele ficar em evidência
    // imediatamente, sem o usuário precisar procurar.
    setJustStartedRestKey(key);

    const result = await startRest({ sessionId, groupKey, roundNumber, seconds });
    // Falha ao persistir não é crítica: o cronômetro local já está rodando
    // e termina normalmente — só não sobreviveria a um reload no meio do
    // descanso. Se deu certo, reconcilia com o valor vigente no banco (caso
    // outra chamada tenha vencido a corrida do upsert idempotente).
    if (!("error" in result) && result.rest) {
      setRestTimers((prev) =>
        new Map(prev).set(key, {
          restEndsAt: result.rest!.rest_ends_at,
          pausedRemainingSeconds: result.rest!.paused_remaining_seconds,
        })
      );
    }
  }

  async function handleUndoSet(setId: string) {
    const previous = setsState.find((s) => s.id === setId);
    if (!previous) return;

    setSetsState((prev) =>
      prev.map((s) =>
        s.id === setId
          ? { ...s, status: "pending", weight_kg: null, reps: null, duration_seconds: null, distance_meters: null }
          : s
      )
    );
    setSavingIds((prev) => new Set(prev).add(setId));

    const result = await safeUncompleteSet({ setId, sessionId });

    setSavingIds((prev) => {
      const next = new Set(prev);
      next.delete(setId);
      return next;
    });

    if (result && "error" in result) {
      setSetsState((prev) => prev.map((s) => (s.id === setId ? previous : s)));
      setErrors((prev) => new Map(prev).set(setId, result.error));
    } else {
      setEditingSetId(null);
    }
  }

  function updateRestLocal(key: string, next: RestTimerState) {
    setRestTimers((prev) => new Map(prev).set(key, next));
  }

  async function handlePauseRest(groupKey: string, roundNumber: number) {
    const key = restKey(groupKey, roundNumber);
    const current = restTimers.get(key);
    if (!current || !current.restEndsAt) return;
    const remaining = computeRemainingSeconds(current.restEndsAt, null);
    updateRestLocal(key, { restEndsAt: null, pausedRemainingSeconds: remaining });
    await pauseRest({ sessionId, groupKey, roundNumber });
  }

  async function handleResumeRest(groupKey: string, roundNumber: number) {
    const key = restKey(groupKey, roundNumber);
    const current = restTimers.get(key);
    if (!current || current.pausedRemainingSeconds == null) return;
    const endsAt = isoNowPlusSeconds(current.pausedRemainingSeconds);
    updateRestLocal(key, { restEndsAt: endsAt, pausedRemainingSeconds: null });
    await resumeRest({ sessionId, groupKey, roundNumber });
  }

  async function handleAdjustRest(groupKey: string, roundNumber: number, delta: number) {
    const key = restKey(groupKey, roundNumber);
    const current = restTimers.get(key);
    if (!current) return;
    if (current.restEndsAt) {
      const endsAt = new Date(new Date(current.restEndsAt).getTime() + delta * 1000).toISOString();
      updateRestLocal(key, { ...current, restEndsAt: endsAt });
    } else if (current.pausedRemainingSeconds != null) {
      updateRestLocal(key, { ...current, pausedRemainingSeconds: Math.max(0, current.pausedRemainingSeconds + delta) });
    }
    await adjustRest({ sessionId, groupKey, roundNumber, deltaSeconds: delta });
  }

  async function handleSkipRest(groupKey: string, roundNumber: number) {
    const key = restKey(groupKey, roundNumber);
    const current = restTimers.get(key);
    if (!current) return;
    updateRestLocal(key, { restEndsAt: isoNow(), pausedRemainingSeconds: null });
    await skipRest({ sessionId, groupKey, roundNumber });
  }

  function handleDismissRest(groupKey: string, roundNumber: number) {
    setDismissedRestKeys((prev) => new Set(prev).add(restKey(groupKey, roundNumber)));
  }

  return (
    <div className="flex flex-col gap-4 pb-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          {completedCount}/{totalSets} séries concluídas
        </p>
        <button
          type="button"
          onClick={() => setMuted((m) => !m)}
          className="flex items-center gap-1 text-xs text-muted-foreground"
          aria-label={muted ? "Ativar som do descanso" : "Silenciar som do descanso"}
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          {muted ? "Mudo" : "Som"}
        </button>
      </div>

      {(!isOnline || queueLength > 0) && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
          {isSyncing ? (
            <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
          ) : (
            <CloudOff className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>
            {!isOnline
              ? "Sem conexão — suas séries continuam sendo salvas aqui e sincronizam sozinhas quando a internet voltar."
              : `Sincronizando ${queueLength} série(s) pendente(s)...`}
          </span>
        </div>
      )}

      <div className="flex flex-col gap-3">
        {clusters.map((cluster) => {
          const isGroup = cluster.length > 1;
          const groupKey = getGroupKey(cluster);
          const clusterExerciseIds = cluster.map((e) => e.id);
          const currentRound = getCurrentRound(clusterExerciseIds, setsState);
          const roundRestSeconds = cluster[cluster.length - 1].rest_seconds;

          const justFinishedRound = getJustFinishedRound(clusterExerciseIds, setsState);
          const timerKey = justFinishedRound != null ? restKey(groupKey, justFinishedRound) : null;
          const timerState = timerKey ? restTimers.get(timerKey) : undefined;
          const showTimer = Boolean(timerState) && !dismissedRestKeys.has(timerKey!);

          // Etapa C: num bloco agrupado, os exercícios cuja série da rodada
          // corrente ainda está pendente entram no `RoundForm` (conclusão
          // unificada) em vez do `SetForm` individual de cada um.
          const roundEntries: RoundEntry[] =
            isGroup && currentRound != null
              ? cluster.flatMap((exercise) => {
                  const exSets = setsState
                    .filter((s) => s.session_exercise_id === exercise.id)
                    .sort((a, b) => a.set_number - b.set_number);
                  const currentSet = exSets.find((s) => s.set_number === currentRound && s.status === "pending");
                  if (!currentSet) return [];
                  return [{ exercise, set: currentSet, defaults: getDefaultsForSet(exercise, currentSet) }];
                })
              : [];

          const block = (
            <div className="flex flex-col gap-2">
              {cluster.map((exercise) => (
                <ExerciseCard
                  key={exercise.id}
                  exercise={exercise}
                  exSetsSorted={setsState
                    .filter((s) => s.session_exercise_id === exercise.id)
                    .sort((a, b) => a.set_number - b.set_number)}
                  currentRound={currentRound}
                  editingSetId={editingSetId}
                  onStartEdit={setEditingSetId}
                  onCancelEdit={() => setEditingSetId(null)}
                  onSave={(setId, values) => {
                    const weightKg = resolveExerciseLoad(exercise);
                    if (weightKg !== null && Number.isNaN(weightKg)) {
                      setLoadError(exercise.id, "Carga inválida — use só números (ex.: 12,5).");
                      return;
                    }
                    void handleSaveSet(setId, exercise.id, groupKey, clusterExerciseIds, roundRestSeconds, {
                      ...values,
                      weightKg,
                    });
                  }}
                  loadValue={loadInputs.get(exercise.id) ?? ""}
                  loadError={loadErrors.get(exercise.id) ?? null}
                  onLoadChange={(v) => handleLoadChange(exercise.id, v)}
                  onLoadCommit={() => void handleLoadCommit(exercise)}
                  onUndo={handleUndoSet}
                  savingIds={savingIds}
                  errors={errors}
                  manuallyToggled={toggledCollapseIds.has(exercise.id)}
                  onToggleCollapse={() =>
                    setToggledCollapseIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(exercise.id)) next.delete(exercise.id);
                      else next.add(exercise.id);
                      return next;
                    })
                  }
                  showRestHint={!isGroup || exercise.id === cluster[cluster.length - 1].id}
                  hideCurrentForm={isGroup}
                />
              ))}
              {roundEntries.length > 0 && currentRound != null && (
                <RoundForm
                  key={restKey(groupKey, currentRound)}
                  entries={roundEntries}
                  groupKey={groupKey}
                  roundNumber={currentRound}
                  clusterExerciseIds={clusterExerciseIds}
                  roundRestSeconds={roundRestSeconds}
                  savingIds={savingIds}
                  errors={errors}
                  onSaveRound={(gk, rn, ids, rest, payload) => {
                    const withLoads: { setId: string; exerciseId: string; values: SetValues }[] = [];
                    for (const entry of payload) {
                      const exercise = cluster.find((ex) => ex.id === entry.exerciseId)!;
                      const weightKg = resolveExerciseLoad(exercise);
                      if (weightKg !== null && Number.isNaN(weightKg)) {
                        setLoadError(exercise.id, "Carga inválida — use só números (ex.: 12,5).");
                        return;
                      }
                      withLoads.push({ ...entry, values: { ...entry.values, weightKg } });
                    }
                    void handleSaveRound(gk, rn, ids, rest, withLoads);
                  }}
                />
              )}
            </div>
          );

          return (
            <div key={groupKey} id={`session-cluster-${groupKey}`} className="flex flex-col gap-2">
              {isGroup ? (
                <div className="flex flex-col gap-2 rounded-2xl border-2 border-primary/40 bg-primary/5 p-2">
                  <span className="px-1 text-xs font-semibold uppercase tracking-wide text-primary">
                    {GROUP_TYPE_LABELS[groupTypeForSize(cluster.length)]}
                    {roundRestSeconds ? ` · descanso ${roundRestSeconds}s ao final da rodada` : ""}
                  </span>
                  {block}
                </div>
              ) : (
                block
              )}

              {showTimer && timerState && justFinishedRound != null && (
                <div
                  id={`session-rest-${restKey(groupKey, justFinishedRound)}`}
                  className={cn(
                    "rounded-2xl transition-shadow duration-500",
                    justStartedRestKey === restKey(groupKey, justFinishedRound) &&
                      "ring-4 ring-primary/50 ring-offset-2 ring-offset-background"
                  )}
                >
                  <RestTimerCard
                    state={timerState}
                    muted={muted}
                    onPause={() => handlePauseRest(groupKey, justFinishedRound)}
                    onResume={() => handleResumeRest(groupKey, justFinishedRound)}
                    onAdjust={(delta) => handleAdjustRest(groupKey, justFinishedRound, delta)}
                    onSkip={() => handleSkipRest(groupKey, justFinishedRound)}
                    onDismiss={() => handleDismissRest(groupKey, justFinishedRound)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-col gap-2 pt-2">
        {confirmFinish && pendingCount > 0 && (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {pendingCount} série(s) ainda pendente(s) — serão marcadas como puladas. Toque de novo
            para confirmar.
          </p>
        )}
        <Button type="button" size="lg" onClick={handleFinishClick} disabled={isFinishing}>
          {isFinishing ? "Finalizando..." : confirmFinish ? "Confirmar finalização" : "Finalizar treino"}
        </Button>
        {finishError && (
          <p className="text-sm text-destructive" role="alert">
            {finishError}
          </p>
        )}
        <AbandonSessionButton sessionId={sessionId} />
      </div>

      {showFab && (
        <button
          type="button"
          onClick={scrollToActiveCluster}
          className="fixed left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground shadow-lg"
          style={{ bottom: "calc(env(safe-area-inset-bottom) + 5.5rem)" }}
        >
          <ArrowUp className="h-4 w-4" />
          Ir para exercício atual
        </button>
      )}

      {/* Etapa F: abre sozinha ao concluir a última série pendente do
          treino (ver a checagem de transição em handleSaveSet/
          handleSaveRound) — confirmação oficial de encerramento, distinta
          do fluxo de "Finalizar treino" com pendências (que usa o toque
          duplo do botão fixo, sem modal). */}
      <Dialog open={showAutoFinishDialog} onOpenChange={setShowAutoFinishDialog}>
        <DialogTitle>Treino concluído! 🎉</DialogTitle>
        <DialogDescription>
          Você concluiu a última série. Deseja encerrar oficialmente esta sessão de treino agora?
        </DialogDescription>
        {finishError && (
          <p className="text-sm text-destructive" role="alert">
            {finishError}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => setShowAutoFinishDialog(false)}
            disabled={isFinishing}
          >
            Continuar revisando
          </Button>
          <Button
            type="button"
            onClick={() => {
              setShowAutoFinishDialog(false);
              doFinish();
            }}
            disabled={isFinishing}
          >
            {isFinishing ? "Finalizando..." : "Finalizar treino"}
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}

function RestTimerCard({
  state,
  muted,
  onPause,
  onResume,
  onAdjust,
  onSkip,
  onDismiss,
}: {
  state: RestTimerState;
  muted: boolean;
  onPause: () => void;
  onResume: () => void;
  onAdjust: (delta: number) => void;
  onSkip: () => void;
  onDismiss: () => void;
}) {
  // Só força re-render em loop enquanto o cronômetro está rodando; pausado
  // não precisa (o valor não muda sozinho). O tempo em si é sempre
  // recalculado de state.restEndsAt — este contador só serve pra "acordar"
  // o componente a cada 250ms, nunca é ele que guarda o tempo restante.
  const [, forceTick] = useState(0);
  useEffect(() => {
    if (!state.restEndsAt) return;
    const id = setInterval(() => forceTick((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [state.restEndsAt]);

  const remaining = computeRemainingSeconds(state.restEndsAt, state.pausedRemainingSeconds);
  const isRunning = state.restEndsAt !== null;
  const isDone = remaining <= 0;

  const playedRef = useRef(false);
  useEffect(() => {
    if (isRunning && isDone) {
      if (!playedRef.current) {
        playedRef.current = true;
        if (!muted) playBeep();
      }
    } else {
      playedRef.current = false;
    }
  }, [isRunning, isDone, muted]);

  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  const label = `${minutes}:${seconds.toString().padStart(2, "0")}`;

  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-primary/40 bg-primary/10 p-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-muted-foreground">
          {isDone ? "Descanso concluído" : "Descansando..."}
        </span>
        {isDone && (
          <button type="button" onClick={onDismiss} className="text-xs text-muted-foreground underline">
            Fechar
          </button>
        )}
      </div>
      <p className="text-center text-4xl font-semibold tabular-nums">{label}</p>
      {!isDone && (
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => onAdjust(15)}>
            +15s
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => onAdjust(-15)}>
            -15s
          </Button>
          <Button type="button" variant="outline" size="sm" className="flex-1" onClick={isRunning ? onPause : onResume}>
            {isRunning ? "Pausar" : "Retomar"}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onSkip}>
            Pular
          </Button>
        </div>
      )}
    </div>
  );
}

function ExerciseCard({
  exercise,
  exSetsSorted,
  currentRound,
  editingSetId,
  onStartEdit,
  onCancelEdit,
  onSave,
  onUndo,
  savingIds,
  errors,
  manuallyToggled,
  onToggleCollapse,
  showRestHint,
  hideCurrentForm,
  loadValue,
  loadError,
  onLoadChange,
  onLoadCommit,
}: {
  exercise: SessionExerciseForRunner;
  exSetsSorted: SessionSetForRunner[];
  currentRound: number | null;
  editingSetId: string | null;
  onStartEdit: (setId: string) => void;
  onCancelEdit: () => void;
  onSave: (setId: string, values: SetFieldValues) => void;
  onUndo: (setId: string) => void;
  savingIds: Set<string>;
  errors: Map<string, string>;
  /** Etapa D: true se o usuário já tocou pra inverter o estado padrão de
      colapso deste card (aberto↔fechado) nesta sessão. */
  manuallyToggled: boolean;
  onToggleCollapse: () => void;
  showRestHint: boolean;
  /** Etapa C: true num bloco agrupado — a série corrente é preenchida pelo
      `RoundForm` (conclusão unificada), não aqui individualmente. */
  hideCurrentForm: boolean;
  /** Carga por exercício: texto do campo de carga (vale pra todas as séries). */
  loadValue: string;
  loadError: string | null;
  onLoadChange: (value: string) => void;
  onLoadCommit: () => void;
}) {
  const usesLoad = metricUsesLoad(exercise.metric_type);
  const isComplete = exSetsSorted.length > 0 && exSetsSorted.every((s) => s.status !== "pending");
  const hasEditingSet = editingSetId !== null && exSetsSorted.some((s) => s.id === editingSetId);
  // Etapa D: qualquer card pode ser colapsado/expandido manualmente, não só
  // os concluídos — o padrão continua sendo "concluído começa fechado,
  // pendente começa aberto" (comportamento de antes), mas um toque em
  // qualquer estado inverte esse padrão pra aquele exercício. Reabrir uma
  // série pra editar sempre força aberto, por cima de qualquer colapso.
  const defaultExpanded = !isComplete;
  const expanded = hasEditingSet || (manuallyToggled ? !defaultExpanded : defaultExpanded);

  const completedCount = exSetsSorted.filter((s) => s.status !== "pending").length;

  const prescriptionSummary = [
    `${exercise.sets}× ${exercise.reps_min ?? "?"}–${exercise.reps_max ?? "?"}`,
    // Referência do template (nunca preenche o campo — Etapa B). A carga
    // REAL da última vez aparece perto do campo, dentro do SetForm.
    exercise.initial_load_kg ? `sugestão ${formatKg(exercise.initial_load_kg)}` : null,
    exercise.duration_target_seconds ? `${exercise.duration_target_seconds}s` : null,
    exercise.distance_target_meters ? `${exercise.distance_target_meters}m` : null,
    showRestHint && exercise.rest_seconds ? `descanso ${exercise.rest_seconds}s` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (!expanded) {
    const lastCompleted = [...exSetsSorted].reverse().find((s) => s.status === "completed");
    return (
      <button
        type="button"
        onClick={onToggleCollapse}
        className="flex w-full items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3 text-left"
      >
        <div className="flex items-center gap-3">
          {isComplete ? (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-primary" />
          ) : (
            <Circle className="h-5 w-5 shrink-0 text-muted-foreground" />
          )}
          <div className="flex flex-col">
            <span className="font-medium">{exercise.exercise_name}</span>
            <span className="text-xs text-muted-foreground">
              {completedCount}/{exercise.sets} séries {isComplete ? "concluídas" : "feitas"}
              {usesLoad && loadValue.trim() !== "" ? ` · ${loadValue.trim()}kg` : ""}
              {lastCompleted?.reps != null ? ` · última ${lastCompleted.reps} reps` : ""}
            </span>
          </div>
        </div>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-medium">{exercise.exercise_name}</p>
          <p className="text-xs text-muted-foreground">
            {MUSCLE_GROUP_LABELS[exercise.muscle_group as MuscleGroup] ?? exercise.muscle_group}
            {" · "}
            {prescriptionSummary}
          </p>
        </div>
        {!hasEditingSet && (
          <button
            type="button"
            onClick={onToggleCollapse}
            className="shrink-0 text-muted-foreground"
            aria-label="Recolher"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
        )}
      </div>

      {usesLoad && (
        <ExerciseLoadField
          exercise={exercise}
          value={loadValue}
          error={loadError}
          onChange={onLoadChange}
          onCommit={onLoadCommit}
        />
      )}

      <div className="flex flex-col gap-2">
        {exSetsSorted.map((set) => {
          const isCurrent = set.status === "pending" && set.set_number === currentRound;
          const isEditing = set.id === editingSetId;

          // Etapa C: num bloco agrupado, a série corrente pendente é
          // preenchida pelo `RoundForm` (renderizado uma vez por rodada,
          // depois de todos os cards do bloco) — aqui não desenha nada.
          if (isCurrent && hideCurrentForm) {
            return null;
          }

          if (set.status === "pending" && !isCurrent) {
            return (
              <div
                key={set.id}
                className="rounded-xl border border-dashed border-border p-2.5 text-sm text-muted-foreground opacity-60"
              >
                Série {set.set_number}
              </div>
            );
          }

          if (set.status === "skipped") {
            return (
              <div
                key={set.id}
                className="rounded-xl border border-border p-2.5 text-sm text-muted-foreground line-through opacity-60"
              >
                Série {set.set_number} — pulada
              </div>
            );
          }

          if (set.status === "completed" && !isEditing) {
            return (
              <button
                key={set.id}
                type="button"
                onClick={() => onStartEdit(set.id)}
                className="flex items-center justify-between gap-2 rounded-xl border border-border bg-secondary/40 p-2.5 text-left text-sm"
              >
                <span className="flex items-center gap-2">
                  <Check className="h-4 w-4 shrink-0 text-primary" />
                  <span>
                    Série {set.set_number}
                    {" — "}
                    {[
                      set.reps != null ? `${set.reps} reps` : null,
                      set.duration_seconds != null ? `${set.duration_seconds}s` : null,
                      set.distance_meters != null ? `${set.distance_meters}m` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">editar</span>
              </button>
            );
          }

          // Corrente (pending, editável agora) ou uma série concluída reaberta.
          const defaults = getDefaultsForSet(exercise, set);
          return (
            <SetForm
              key={set.id}
              exercise={exercise}
              set={set}
              defaults={defaults}
              saving={savingIds.has(set.id)}
              error={errors.get(set.id) ?? null}
              isEditingCompleted={set.status === "completed"}
              onSave={(values) => onSave(set.id, values)}
              onCancel={onCancelEdit}
              onUndo={() => onUndo(set.id)}
            />
          );
        })}
      </div>
    </div>
  );
}

/** Valores iniciais dos campos de uma série (a carga não entra — é por exercício). */
function getDefaultsForSet(exercise: SessionExerciseForRunner, set: SessionSetForRunner): SetFieldValues {
  return {
    reps: set.reps ?? exercise.reps_max ?? exercise.reps_min ?? null,
    durationSeconds: set.duration_seconds ?? exercise.duration_target_seconds ?? null,
    distanceMeters: set.distance_meters ?? exercise.distance_target_meters ?? null,
  };
}

/**
 * Carga por exercício: um único campo no card do exercício, que vale pra
 * todas as séries. Digitar e sair do campo já atualiza as séries
 * concluídas; as próximas séries usam o mesmo valor ao serem concluídas.
 * A carga sugerida no template (`initial_load_kg`) continua só como
 * referência (Etapa B) — nunca preenche o campo sozinha.
 */
function ExerciseLoadField({
  exercise,
  value,
  error,
  onChange,
  onCommit,
}: {
  exercise: SessionExerciseForRunner;
  value: string;
  error: string | null;
  onChange: (value: string) => void;
  onCommit: () => void;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-secondary/20 p-2.5">
      <label className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
        <span className="shrink-0">Carga do exercício</span>
        <Input
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onCommit}
          placeholder={exercise.initial_load_kg != null ? formatDecimalInput(exercise.initial_load_kg) : "0"}
          className="h-9 max-w-28 text-right"
          aria-label={`Carga de ${exercise.exercise_name} em kg`}
        />
        <span className="shrink-0">kg</span>
      </label>
      <span className="text-[11px] text-muted-foreground">
        {value.trim() === "" && exercise.initial_load_kg != null
          ? `Sugestão do treino: ${formatKg(exercise.initial_load_kg)} (nunca feito antes)`
          : "Vale para todas as séries."}
      </span>
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Campos de uma série (carga/reps/duração/distância), sem estado próprio
 * nem botão — totalmente controlado por quem usa. Extraído do antigo
 * `SetForm` na Etapa C pra ser reaproveitado também pelo `RoundForm`
 * (conclusão unificada de bi-set/tri-set), evitando duplicar a lógica de
 * quais campos mostrar por `metric_type`.
 */
function SetFieldsInputs({
  exercise,
  reps,
  duration,
  distance,
  onRepsChange,
  onDurationChange,
  onDistanceChange,
}: {
  exercise: SessionExerciseForRunner;
  reps: string;
  duration: string;
  distance: string;
  onRepsChange: (value: string) => void;
  onDurationChange: (value: string) => void;
  onDistanceChange: (value: string) => void;
}) {
  const usesReps = metricUsesReps(exercise.metric_type);
  const usesDuration = metricUsesDuration(exercise.metric_type);
  const usesDistance = metricUsesDistance(exercise.metric_type);

  return (
    <div className="flex flex-wrap gap-2">
      {usesReps && (
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
          Reps
          <Input
            inputMode="numeric"
            value={reps}
            onChange={(e) => onRepsChange(e.target.value)}
            placeholder={exercise.reps_max ? String(exercise.reps_max) : "0"}
          />
        </label>
      )}
      {usesDuration && (
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
          Duração (s)
          <Input
            inputMode="numeric"
            value={duration}
            onChange={(e) => onDurationChange(e.target.value)}
            placeholder="0"
          />
        </label>
      )}
      {usesDistance && (
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
          Distância (m)
          <Input
            inputMode="decimal"
            value={distance}
            onChange={(e) => onDistanceChange(e.target.value)}
            placeholder="0"
          />
        </label>
      )}
    </div>
  );
}

function SetForm({
  exercise,
  set,
  defaults,
  saving,
  error,
  isEditingCompleted,
  onSave,
  onCancel,
  onUndo,
}: {
  exercise: SessionExerciseForRunner;
  set: SessionSetForRunner;
  defaults: SetFieldValues;
  saving: boolean;
  error: string | null;
  isEditingCompleted: boolean;
  onSave: (values: SetFieldValues) => void;
  onCancel: () => void;
  onUndo: () => void;
}) {
  const usesReps = metricUsesReps(exercise.metric_type);
  const usesDuration = metricUsesDuration(exercise.metric_type);

  // key={set.id} no ponto de uso remonta este form ao trocar de série, então
  // é seguro inicializar o estado local só a partir dos defaults recebidos.
  const [reps, setReps] = useState(defaults.reps?.toString() ?? "");
  const [duration, setDuration] = useState(defaults.durationSeconds?.toString() ?? "");
  const [distance, setDistance] = useState(formatDecimalInput(defaults.distanceMeters));
  const [localError, setLocalError] = useState<string | null>(null);

  const primaryFilled = usesDuration ? duration.trim() !== "" : usesReps ? reps.trim() !== "" : true;

  function handleSubmit() {
    const values = parseSetFields(exercise, { reps, duration, distance });
    if (!values) {
      setLocalError("Valor inválido — use só números (ex.: 12 ou 1,5).");
      return;
    }
    setLocalError(null);
    onSave(values);
  }

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-xl border p-2.5",
        isEditingCompleted ? "border-border bg-secondary/20" : "border-primary/50 bg-primary/5"
      )}
    >
      <p className="text-xs font-medium text-muted-foreground">Série {set.set_number}</p>
      <SetFieldsInputs
        exercise={exercise}
        reps={reps}
        duration={duration}
        distance={distance}
        onRepsChange={setReps}
        onDurationChange={setDuration}
        onDistanceChange={setDistance}
      />

      {localError && (
        <p className="text-xs text-destructive" role="alert">
          {localError}
        </p>
      )}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error} — os valores digitados foram mantidos, toque em concluir para tentar de novo.
        </p>
      )}

      <div className="flex gap-2">
        <Button type="button" className="flex-1" onClick={handleSubmit} disabled={saving || !primaryFilled}>
          {saving ? "Salvando..." : "Concluir série"}
        </Button>
        {isEditingCompleted && (
          <>
            <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
              Cancelar
            </Button>
            <Button type="button" variant="ghost" onClick={onUndo} disabled={saving}>
              Desfazer
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

type RoundEntry = {
  exercise: SessionExerciseForRunner;
  set: SessionSetForRunner;
  defaults: SetFieldValues;
};

type RoundFieldValues = { reps: string; duration: string; distance: string };

const EMPTY_ROUND_FIELDS: RoundFieldValues = { reps: "", duration: "", distance: "" };

/** Lê os campos de texto de uma série; `null` se algum valor for inválido. */
function parseSetFields(exercise: SessionExerciseForRunner, fields: RoundFieldValues): SetFieldValues | null {
  const reps = metricUsesReps(exercise.metric_type) ? parseIntegerInput(fields.reps) : null;
  const durationSeconds = metricUsesDuration(exercise.metric_type) ? parseIntegerInput(fields.duration) : null;
  const distanceMeters = metricUsesDistance(exercise.metric_type) ? parseDecimalInput(fields.distance) : null;
  if ([reps, durationSeconds, distanceMeters].some((v) => v !== null && Number.isNaN(v))) return null;
  return { reps, durationSeconds, distanceMeters };
}

/**
 * Etapa C: conclusão unificada de bi-set/tri-set/superset — um único toque
 * fecha a rodada inteira, em vez de um "Concluir série" por exercício.
 * Só é usado enquanto a rodada corrente tem mais de 1 exercício ainda
 * pendente (`entries`); exercícios da mesma rodada já concluídos
 * individualmente antes continuam aparecendo normalmente no card deles
 * (reabrir pra corrigir um valor isolado depois continua indo pelo
 * `SetForm` de sempre — a unificação é só pra fechar a rodada a primeira
 * vez).
 */
function RoundForm({
  entries,
  groupKey,
  roundNumber,
  clusterExerciseIds,
  roundRestSeconds,
  savingIds,
  errors,
  onSaveRound,
}: {
  entries: RoundEntry[];
  groupKey: string;
  roundNumber: number;
  clusterExerciseIds: string[];
  roundRestSeconds: number;
  savingIds: Set<string>;
  errors: Map<string, string>;
  onSaveRound: (
    groupKey: string,
    roundNumber: number,
    clusterExerciseIds: string[],
    roundRestSeconds: number,
    entries: { setId: string; exerciseId: string; values: SetFieldValues }[]
  ) => void;
}) {
  // key={roundKey(groupKey, roundNumber)} no ponto de uso remonta este form
  // ao avançar de rodada — seguro inicializar direto dos defaults recebidos,
  // mesmo raciocínio do SetForm.
  const [fieldsByExercise, setFieldsByExercise] = useState<Map<string, RoundFieldValues>>(
    () =>
      new Map(
        entries.map((e) => [
          e.exercise.id,
          {
            reps: e.defaults.reps?.toString() ?? "",
            duration: e.defaults.durationSeconds?.toString() ?? "",
            distance: formatDecimalInput(e.defaults.distanceMeters),
          },
        ])
      )
  );

  function updateField(exerciseId: string, field: keyof RoundFieldValues, value: string) {
    setFieldsByExercise((prev) => {
      const next = new Map(prev);
      const current = next.get(exerciseId) ?? EMPTY_ROUND_FIELDS;
      next.set(exerciseId, { ...current, [field]: value });
      return next;
    });
  }

  const [localError, setLocalError] = useState<string | null>(null);
  const saving = entries.some((e) => savingIds.has(e.set.id));
  const combinedError = entries.map((e) => errors.get(e.set.id)).find((msg) => Boolean(msg)) ?? null;

  const allFilled = entries.every((e) => {
    const fields = fieldsByExercise.get(e.exercise.id);
    if (!fields) return false;
    if (metricUsesDuration(e.exercise.metric_type)) return fields.duration.trim() !== "";
    if (metricUsesReps(e.exercise.metric_type)) return fields.reps.trim() !== "";
    return true;
  });

  function handleSubmit() {
    const payload: { setId: string; exerciseId: string; values: SetFieldValues }[] = [];
    for (const e of entries) {
      const values = parseSetFields(e.exercise, fieldsByExercise.get(e.exercise.id) ?? EMPTY_ROUND_FIELDS);
      if (!values) {
        setLocalError(`Valor inválido em ${e.exercise.exercise_name} — use só números (ex.: 12 ou 1,5).`);
        return;
      }
      payload.push({ setId: e.set.id, exerciseId: e.exercise.id, values });
    }
    setLocalError(null);
    onSaveRound(groupKey, roundNumber, clusterExerciseIds, roundRestSeconds, payload);
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-primary/50 bg-primary/5 p-2.5">
      <p className="text-xs font-medium text-muted-foreground">Rodada {roundNumber} — conclusão unificada</p>

      {entries.map((e) => {
        const fields = fieldsByExercise.get(e.exercise.id) ?? EMPTY_ROUND_FIELDS;
        return (
          <div key={e.exercise.id} className="flex flex-col gap-1.5 rounded-lg bg-card/60 p-2">
            <p className="text-xs font-medium">{e.exercise.exercise_name}</p>
            <SetFieldsInputs
              exercise={e.exercise}
              reps={fields.reps}
              duration={fields.duration}
              distance={fields.distance}
              onRepsChange={(v) => updateField(e.exercise.id, "reps", v)}
              onDurationChange={(v) => updateField(e.exercise.id, "duration", v)}
              onDistanceChange={(v) => updateField(e.exercise.id, "distance", v)}
            />
          </div>
        );
      })}

      {localError && (
        <p className="text-xs text-destructive" role="alert">
          {localError}
        </p>
      )}
      {combinedError && (
        <p className="text-xs text-destructive" role="alert">
          {combinedError} — os valores digitados foram mantidos, toque em concluir para tentar de novo.
        </p>
      )}

      <Button type="button" onClick={handleSubmit} disabled={saving || !allFilled}>
        {saving ? "Salvando..." : "Concluir rodada"}
      </Button>
    </div>
  );
}
