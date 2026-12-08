import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Upload, Dumbbell, History, TrendingUp, Apple } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { Card } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getCompletedSetHistory, listExercisesWithLoad } from "@/lib/workout/evolution";
import { getNutritionHistory } from "@/lib/nutrition/day-totals";
import { formatIsoDateShort } from "@/lib/date/today";
import { LoadProgressChart } from "@/components/workout/load-progress-chart";
import { UnlinkButton } from "@/components/coach/unlink-button";

const SESSION_STATUS_LABELS: Record<string, string> = {
  completed: "concluído",
  abandoned: "abandonado",
  in_progress: "em andamento",
};

/**
 * Painel do aluno (modo treinador): tudo somente leitura, via as policies
 * "coach select" da migration 0023. A única escrita é importar treinos.
 */
export default async function AlunoPage(props: PageProps<"/mais/alunos/[id]">) {
  const { id: studentId } = await props.params;
  const supabase = await createClient();

  const { data: students } = await supabase.rpc("list_my_students");
  const student = (students ?? []).find((s) => s.student_id === studentId);
  if (!student) notFound();

  const [{ data: templates }, { data: sessions }, history, nutrition] = await Promise.all([
    supabase
      .from("workout_templates")
      .select("id, code, name, workout_template_items(id)")
      .eq("user_id", studentId)
      .is("deleted_at", null)
      .order("code"),
    supabase
      .from("workout_sessions")
      .select("id, template_name, date, status")
      .eq("user_id", studentId)
      .order("started_at", { ascending: false })
      .limit(10),
    getCompletedSetHistory(supabase, studentId),
    getNutritionHistory(supabase, studentId),
  ]);

  const exercisesWithLoad = listExercisesWithLoad(history);
  const recentNutrition = nutrition.slice(0, 7);

  return (
    <div className="flex flex-col gap-4 py-2">
      <Link href="/mais/alunos" className="flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowLeft className="h-4 w-4" />
        Alunos
      </Link>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{student.display_name ?? student.email}</h1>
        <p className="text-sm text-muted-foreground">{student.email}</p>
      </div>

      <Link href={`/treino/importar?aluno=${studentId}`} className={cn(buttonVariants(), "w-full")}>
        <Upload className="h-4 w-4" />
        Importar treino (CSV) para este aluno
      </Link>

      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Dumbbell className="h-4 w-4" />
          <p className="font-medium">Treinos</p>
        </div>
        {(templates ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum treino cadastrado ainda.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {(templates ?? []).map((t) => (
              <li key={t.id} className="flex items-center justify-between text-sm">
                <span>
                  <span className="font-semibold">{t.code}</span> · {t.name}
                </span>
                <span className="text-xs text-muted-foreground">{t.workout_template_items?.length ?? 0} exercícios</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4" />
          <p className="font-medium">Últimos treinos</p>
        </div>
        {(sessions ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">Ainda não treinou pelo app.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {(sessions ?? []).map((s) => (
              <li key={s.id} className="flex items-center justify-between text-sm">
                <span>{s.template_name}</span>
                <span className="text-xs text-muted-foreground">
                  {formatIsoDateShort(s.date)} · {SESSION_STATUS_LABELS[s.status] ?? s.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4" />
          <p className="font-medium">Evolução de carga</p>
        </div>
        <LoadProgressChart exercises={exercisesWithLoad} records={history} />
      </Card>

      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Apple className="h-4 w-4" />
          <p className="font-medium">Nutrição — últimos dias</p>
        </div>
        {recentNutrition.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum dia com dieta registrada.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {recentNutrition.map((day) => (
              <li key={day.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate">
                  {formatIsoDateShort(day.date)} · {day.dietName}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {Math.round(day.totals.consumedCalories)}/{Math.round(day.totals.plannedCalories)} kcal ·{" "}
                  {Math.round(day.totals.consumedProteinG)}g prot.
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <UnlinkButton role="coach" otherUserId={studentId} label="Remover aluno" redirectTo="/mais/alunos" />
    </div>
  );
}
