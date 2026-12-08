"use client";

import { useState, useTransition } from "react";
import { KeyRound, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CopyButton } from "@/components/coach/copy-button";
import { createStudentAccount, type CreateStudentResult } from "@/lib/actions/coach";

type Created = Extract<CreateStudentResult, { ok: true }>;

/**
 * Cria a conta do aluno com senha provisória. A senha aparece só aqui,
 * uma vez — não é guardada em lugar nenhum além do próprio Supabase Auth.
 */
export function CreateStudentForm() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await createStudentAccount({ display_name: name, email });
      if ("error" in result) {
        setError(result.error);
        return;
      }
      setCreated(result);
      setName("");
      setEmail("");
    });
  }

  const shareText = created
    ? `Olá, ${created.displayName}! Criei sua conta no Fit-Pro.\nE-mail: ${created.email}\nSenha provisória: ${created.temporaryPassword}\nNo primeiro acesso, troque a senha em Mais → Trocar senha.`
    : "";

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <UserPlus className="h-4 w-4" />
        <p className="font-medium">Criar conta de aluno</p>
      </div>

      {created && (
        <div className="flex flex-col gap-2 rounded-xl border border-primary/40 bg-primary/5 p-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <KeyRound className="h-4 w-4 text-primary" />
            Conta criada para {created.displayName}
          </div>
          <p className="text-sm">
            E-mail: <span className="font-medium">{created.email}</span>
          </p>
          <p className="text-sm">
            Senha provisória: <span className="font-mono text-base font-semibold">{created.temporaryPassword}</span>
          </p>
          <p className="text-xs text-muted-foreground">
            Anote ou envie agora — esta senha não aparece de novo. O aluno troca em Mais → Trocar senha.
          </p>
          <div className="flex gap-2">
            <CopyButton text={shareText} label="Copiar mensagem" />
            <Button type="button" variant="ghost" size="sm" onClick={() => setCreated(null)}>
              Fechar
            </Button>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="student-name">Nome</Label>
          <Input id="student-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="student-email">E-mail</Label>
          <Input
            id="student-email"
            type="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
          />
        </div>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={isPending || !name.trim() || !email.trim()}>
          {isPending ? "Criando..." : "Criar conta"}
        </Button>
      </form>
    </Card>
  );
}
