import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, UserRound } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { Card } from "@/components/ui/card";
import { CsvImportWorkout } from "@/components/workout/csv-import-client";

/**
 * `?aluno=<id>` = modo treinador: importa na conta do aluno (a permissão de
 * verdade é checada na RPC import_workout_csv_for_user e pelo RLS).
 */
export default async function ImportarTreinoPage(props: PageProps<"/treino/importar">) {
  const searchParams = await props.searchParams;
  const alunoParam = typeof searchParams.aluno === "string" ? searchParams.aluno : null;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  let student: { id: string; name: string } | null = null;
  if (alunoParam && alunoParam !== user!.id) {
    const { data: students } = await supabase.rpc("list_my_students");
    const found = (students ?? []).find((s) => s.student_id === alunoParam);
    if (!found) notFound();
    student = { id: found.student_id, name: found.display_name ?? found.email };
  }
  const ownerId = student?.id ?? user!.id;

  const [{ data: exercises }, { data: templates }] = await Promise.all([
    supabase
      .from("exercises")
      .select("id, name, muscle_group, exercise_aliases(alias)")
      .eq("user_id", ownerId)
      .is("deleted_at", null),
    supabase
      .from("workout_templates")
      .select("code")
      .eq("user_id", ownerId)
      .is("deleted_at", null),
  ]);

  return (
    <div className="flex flex-col gap-4 py-2">
      <Link
        href={student ? `/mais/alunos/${student.id}` : "/treino"}
        className="flex items-center gap-1 text-sm text-muted-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        {student ? student.name : "Treino"}
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Importar CSV</h1>

      {student && (
        <Card className="flex items-center gap-2 border-primary/40 bg-primary/5">
          <UserRound className="h-4 w-4 shrink-0 text-primary" />
          <p className="text-sm">
            Importando para <span className="font-semibold">{student.name}</span> — os treinos vão para a conta do
            aluno, não para a sua.
          </p>
        </Card>
      )}

      <CsvImportWorkout
        key={ownerId}
        existingExercises={(exercises ?? []).map((e) => ({
          id: e.id,
          name: e.name,
          muscle_group: e.muscle_group,
          aliases: (e.exercise_aliases ?? []).map((a) => a.alias),
        }))}
        existingTemplateCodes={(templates ?? []).map((t) => t.code)}
        targetUserId={student?.id}
      />
    </div>
  );
}
