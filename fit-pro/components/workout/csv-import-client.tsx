"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Upload, AlertTriangle, CheckCircle2, FileWarning, HelpCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { MUSCLE_GROUP_LABELS, GROUP_TYPE_LABELS, type MuscleGroup } from "@/lib/workout/vocabulary";
import { parseWorkoutCsv, type WorkoutCsvInput, type CsvRowIssue } from "@/lib/csv/workout-import";
import { importWorkoutCsv } from "@/lib/actions/import-workout-csv";
import { findSimilarByName, normalizeExerciseName } from "@/lib/workout/exercise-normalize";

export type ImportExistingExercise = {
  id: string;
  name: string;
  muscle_group: string;
  aliases: string[];
};

/** Abaixo disso o nome é considerado diferente o bastante pra virar exercício novo sem perguntar. */
const SIMILARITY_THRESHOLD = 0.55;

type Resolution =
  | { kind: "existing"; exercise: ImportExistingExercise }
  | { kind: "ambiguous"; csvName: string; candidates: ImportExistingExercise[] }
  | { kind: "new" };

function muscleLabel(group: string) {
  return MUSCLE_GROUP_LABELS[group as MuscleGroup] ?? group;
}

export function CsvImportWorkout({
  existingExercises,
  existingTemplateCodes,
  targetUserId,
}: {
  existingExercises: ImportExistingExercise[];
  existingTemplateCodes: string[];
  /** Modo treinador: importa na conta deste aluno. */
  targetUserId?: string;
}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [workouts, setWorkouts] = useState<WorkoutCsvInput[]>([]);
  const [errors, setErrors] = useState<CsvRowIssue[]>([]);
  const [warnings, setWarnings] = useState<CsvRowIssue[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  /** nome normalizado do CSV → id do exercício existente, ou "new". */
  const [choices, setChoices] = useState<Record<string, string>>({});
  /** nomes normalizados do CSV que devem virar sinônimo (padrão: sim). */
  const [skipAlias, setSkipAlias] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();

  const existingByNormalized = useMemo(() => {
    const map = new Map<string, ImportExistingExercise>();
    for (const e of existingExercises) map.set(normalizeExerciseName(e.name), e);
    for (const e of existingExercises) {
      for (const a of e.aliases) {
        const key = normalizeExerciseName(a);
        if (!map.has(key)) map.set(key, e);
      }
    }
    return map;
  }, [existingExercises]);
  const existingCodesSet = useMemo(() => new Set(existingTemplateCodes), [existingTemplateCodes]);

  // Uma resolução por nome distinto do CSV (normalizado).
  const resolutions = useMemo(() => {
    const map = new Map<string, Resolution>();
    for (const w of workouts) {
      for (const item of w.items) {
        const key = normalizeExerciseName(item.exercise_name);
        if (map.has(key)) continue;
        const exact = existingByNormalized.get(key);
        if (exact) {
          map.set(key, { kind: "existing", exercise: exact });
          continue;
        }
        const candidates = findSimilarByName(item.exercise_name, existingExercises, SIMILARITY_THRESHOLD)
          .slice(0, 3)
          .map((c) => c.item);
        map.set(
          key,
          candidates.length > 0 ? { kind: "ambiguous", csvName: item.exercise_name, candidates } : { kind: "new" }
        );
      }
    }
    return map;
  }, [workouts, existingByNormalized, existingExercises]);

  const ambiguous = useMemo(
    () =>
      [...resolutions.entries()].filter(
        (entry): entry is [string, Extract<Resolution, { kind: "ambiguous" }>] => entry[1].kind === "ambiguous"
      ),
    [resolutions]
  );
  const pendingDecisions = ambiguous.filter(([key]) => !choices[key]).length;

  async function handleFile(file: File) {
    setSubmitError(null);
    setSuccess(null);
    setChoices({});
    setSkipAlias(new Set());
    setFileName(file.name);
    const text = await file.text();
    setCsvText(text);
    const result = parseWorkoutCsv(text);
    setWorkouts(result.workouts);
    setErrors(result.errors);
    setWarnings(result.warnings);
  }

  function choose(key: string, value: string) {
    setChoices((prev) => ({ ...prev, [key]: value }));
  }

  function toggleAlias(key: string) {
    setSkipAlias((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function handleConfirm() {
    if (!csvText || !fileName) return;
    setSubmitError(null);
    const saveAsAlias = ambiguous
      .map(([key]) => key)
      .filter((key) => choices[key] && choices[key] !== "new" && !skipAlias.has(key));
    startTransition(async () => {
      const result = await importWorkoutCsv(fileName, csvText, targetUserId, {
        exerciseChoices: choices,
        saveAsAlias,
      });
      if ("error" in result) {
        setSubmitError(result.error);
        return;
      }
      setSuccess(
        `Importado: ${result.summary.workouts_count} treino(s), ${result.summary.items_count} exercício(s), ${result.summary.exercises_created_count} exercício(s) novo(s) criado(s) na biblioteca.`
      );
      setWorkouts([]);
      setCsvText(null);
      setFileName(null);
      setChoices({});
      router.refresh();
    });
  }

  const canConfirm = workouts.length > 0 && errors.length === 0 && pendingDecisions === 0 && !isPending;

  function renderBadge(key: string, csvName: string) {
    const r = resolutions.get(key);
    if (!r) return null;
    if (r.kind === "existing") {
      if (r.exercise.name.trim() === csvName.trim()) return null;
      return (
        <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
          usa: {r.exercise.name}
        </span>
      );
    }
    if (r.kind === "ambiguous") {
      const choice = choices[key];
      if (!choice) {
        return (
          <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
            escolha abaixo
          </span>
        );
      }
      if (choice !== "new") {
        const chosen = r.candidates.find((c) => c.id === choice);
        return (
          <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground">
            usa: {chosen?.name}
          </span>
        );
      }
    }
    return (
      <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] text-primary">
        novo exercício
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Selecione o arquivo CSV no formato oficial de treino (colunas documentadas na Fase 0).
          Importar um código de treino que já existe substitui os exercícios dele — não duplica.
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFile(file);
            e.target.value = "";
          }}
        />
        <Button type="button" variant="outline" onClick={() => fileInputRef.current?.click()}>
          <Upload className="h-4 w-4" />
          {fileName ?? "Escolher arquivo CSV"}
        </Button>
      </Card>

      {success && (
        <Card className="flex items-start gap-2 border-primary/40 bg-primary/5">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <p className="text-sm">{success}</p>
        </Card>
      )}

      {errors.length > 0 && (
        <Card className="flex flex-col gap-2 border-destructive/40 bg-destructive/5">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" />
            <p className="text-sm font-medium text-destructive">
              {errors.length} erro(s) — corrija o CSV e selecione o arquivo de novo
            </p>
          </div>
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
            {errors.slice(0, 30).map((e, i) => (
              <li key={i}>
                Linha {e.row}: {e.message}
              </li>
            ))}
            {errors.length > 30 && <li>... e mais {errors.length - 30} erro(s).</li>}
          </ul>
        </Card>
      )}

      {warnings.length > 0 && (
        <Card className="flex flex-col gap-2 border-amber-500/40 bg-amber-500/5">
          <div className="flex items-center gap-2">
            <FileWarning className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <p className="text-sm font-medium">{warnings.length} aviso(s) — não impedem a importação</p>
          </div>
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
            {warnings.slice(0, 20).map((w, i) => (
              <li key={i}>
                Linha {w.row}: {w.message}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {ambiguous.length > 0 && (
        <Card className="flex flex-col gap-3 border-amber-500/40 bg-amber-500/5">
          <div className="flex items-start gap-2">
            <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <p className="text-sm font-medium">
                {ambiguous.length} exercício(s) parecido(s) com os que já estão na biblioteca
              </p>
              <p className="text-xs text-muted-foreground">
                Escolha se quer usar o exercício existente (mantém o histórico de cargas junto) ou criar um novo.
              </p>
            </div>
          </div>

          {ambiguous.map(([key, r]) => {
            const choice = choices[key];
            return (
              <div key={key} className="flex flex-col gap-2 rounded-lg bg-background/60 p-2">
                <p className="text-sm">
                  No CSV: <span className="font-medium">{r.csvName}</span>
                </p>
                <div className="flex flex-col gap-1.5">
                  {r.candidates.map((c) => (
                    <Button
                      key={c.id}
                      type="button"
                      size="sm"
                      variant={choice === c.id ? "default" : "outline"}
                      className="h-auto justify-start whitespace-normal py-1.5 text-left"
                      onClick={() => choose(key, c.id)}
                    >
                      Usar &quot;{c.name}&quot;
                      <span className="opacity-70"> · {muscleLabel(c.muscle_group)}</span>
                    </Button>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    variant={choice === "new" ? "default" : "outline"}
                    className="h-auto justify-start whitespace-normal py-1.5 text-left"
                    onClick={() => choose(key, "new")}
                  >
                    Criar novo exercício &quot;{r.csvName}&quot;
                  </Button>
                </div>
                {choice && choice !== "new" && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input type="checkbox" checked={!skipAlias.has(key)} onChange={() => toggleAlias(key)} />
                    Salvar &quot;{r.csvName}&quot; como sinônimo (próximas importações reconhecem sozinhas)
                  </label>
                )}
              </div>
            );
          })}
        </Card>
      )}

      {workouts.length > 0 && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Prévia — confira antes de confirmar:
          </p>
          {workouts.map((w) => {
            const isReplace = existingCodesSet.has(w.code);
            return (
              <Card key={w.code} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-bold text-primary-foreground">
                      {w.code}
                    </span>
                    <span className="font-medium">{w.name}</span>
                  </div>
                  <span
                    className={
                      isReplace
                        ? "rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-600 dark:text-amber-400"
                        : "rounded-full bg-primary/15 px-2 py-0.5 text-xs text-primary"
                    }
                  >
                    {isReplace ? "Substitui treino existente" : "Novo treino"}
                  </span>
                </div>

                <ul className="flex flex-col gap-1">
                  {w.items.map((item, i) => (
                    <li
                      key={i}
                      className="flex items-center justify-between gap-2 rounded-lg bg-secondary/50 px-2 py-1.5 text-xs"
                    >
                      <span>
                        {item.group_type !== "single" && (
                          <span className="mr-1 text-muted-foreground">
                            [{GROUP_TYPE_LABELS[item.group_type]}]
                          </span>
                        )}
                        {item.exercise_name}
                        <span className="text-muted-foreground"> · {muscleLabel(item.muscle_group)}</span>
                      </span>
                      {renderBadge(normalizeExerciseName(item.exercise_name), item.exercise_name)}
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}

          {submitError && (
            <p className="text-sm text-destructive" role="alert">
              {submitError}
            </p>
          )}

          {pendingDecisions > 0 && (
            <p className="text-sm text-amber-600 dark:text-amber-400">
              Falta decidir {pendingDecisions} exercício(s) parecido(s) acima antes de importar.
            </p>
          )}

          <Button type="button" onClick={handleConfirm} disabled={!canConfirm} className="w-full">
            {isPending ? "Importando..." : "Confirmar importação"}
          </Button>
        </div>
      )}
    </div>
  );
}
