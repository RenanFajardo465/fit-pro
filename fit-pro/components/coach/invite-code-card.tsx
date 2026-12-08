"use client";

import { useState, useTransition } from "react";
import { Ticket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/coach/copy-button";
import { createInviteCode } from "@/lib/actions/coach";

/** Pra quem JÁ tem conta: o aluno digita o código em Mais → Meu treinador. */
export function InviteCodeCard() {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleGenerate() {
    setError(null);
    startTransition(async () => {
      const result = await createInviteCode();
      if ("error" in result) setError(result.error);
      else setCode(result.code);
    });
  }

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Ticket className="h-4 w-4" />
        <p className="font-medium">Aluno que já tem conta</p>
      </div>
      <p className="text-sm text-muted-foreground">
        Gere um código e peça pra pessoa digitar em Mais → Meu treinador. Vale por 7 dias e só pode ser usado uma
        vez.
      </p>
      {code && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/40 bg-primary/5 p-3">
          <span className="font-mono text-xl font-semibold tracking-widest">{code}</span>
          <CopyButton text={code} />
        </div>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button type="button" variant="outline" onClick={handleGenerate} disabled={isPending}>
        {isPending ? "Gerando..." : code ? "Gerar outro código" : "Gerar código de convite"}
      </Button>
    </Card>
  );
}
