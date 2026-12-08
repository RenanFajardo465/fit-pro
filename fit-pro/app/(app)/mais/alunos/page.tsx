import Link from "next/link";
import { ArrowLeft, ChevronRight, Users } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { Card } from "@/components/ui/card";
import { CreateStudentForm } from "@/components/coach/create-student-form";
import { InviteCodeCard } from "@/components/coach/invite-code-card";

export default async function AlunosPage() {
  const supabase = await createClient();
  const { data: students } = await supabase.rpc("list_my_students");

  return (
    <div className="flex flex-col gap-4 py-2">
      <Link href="/mais" className="flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowLeft className="h-4 w-4" />
        Mais
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Alunos</h1>

      {(students ?? []).length === 0 ? (
        <Card className="flex items-start gap-3">
          <Users className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            Você ainda não tem alunos. Crie a conta de alguém abaixo ou gere um código de convite pra quem já usa o
            Fit-Pro. Depois disso dá pra importar treinos em CSV direto na conta do aluno e acompanhar tudo dele.
          </p>
        </Card>
      ) : (
        <div className="flex flex-col gap-2">
          {(students ?? []).map((s) => (
            <Link key={s.student_id} href={`/mais/alunos/${s.student_id}`}>
              <Card className="flex items-center justify-between gap-3 transition-colors hover:border-primary/50">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{s.display_name ?? s.email}</span>
                  <span className="truncate text-xs text-muted-foreground">{s.email}</span>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </Card>
            </Link>
          ))}
        </div>
      )}

      <CreateStudentForm />
      <InviteCodeCard />
    </div>
  );
}
