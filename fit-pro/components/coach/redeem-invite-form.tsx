"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { redeemInviteCode } from "@/lib/actions/coach";

export function RedeemInviteForm() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(false);
    startTransition(async () => {
      const result = await redeemInviteCode({ code });
      if ("error" in result) {
        setError(result.error);
        return;
      }
      setSuccess(true);
      setCode("");
      router.refresh();
    });
  }

  return (
    <Card className="flex flex-col gap-3">
      <p className="font-medium">Tenho um código de convite</p>
      <p className="text-sm text-muted-foreground">
        Ao usar o código, o treinador passa a poder montar seus treinos e acompanhar seu histórico, evolução e
        nutrição. Você pode desfazer isso quando quiser.
      </p>
      <form onSubmit={handleSubmit} className="flex gap-2">
        <Input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="Ex.: K7M2QX9A"
          maxLength={8}
          autoCapitalize="characters"
          autoComplete="off"
          className="font-mono tracking-widest"
          aria-label="Código de convite"
        />
        <Button type="submit" disabled={isPending || code.trim().length !== 8}>
          {isPending ? "..." : "Usar"}
        </Button>
      </form>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {success && <p className="text-sm text-primary">Pronto! Vínculo criado.</p>}
    </Card>
  );
}
