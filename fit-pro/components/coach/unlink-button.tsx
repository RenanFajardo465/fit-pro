"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { unlinkCoachStudent } from "@/lib/actions/coach";

/** Toque duplo pra confirmar (mesmo padrão do "Finalizar treino"). */
export function UnlinkButton({
  role,
  otherUserId,
  label,
  redirectTo,
}: {
  role: "coach" | "student";
  otherUserId: string;
  label: string;
  redirectTo?: string;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleClick() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await unlinkCoachStudent({ role, otherUserId });
      if ("error" in result) {
        setError(result.error);
        setConfirming(false);
        return;
      }
      if (redirectTo) router.push(redirectTo);
      else router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <Button type="button" variant={confirming ? "destructive" : "ghost"} size="sm" onClick={handleClick} disabled={isPending}>
        {isPending ? "Removendo..." : confirming ? "Toque de novo para confirmar" : label}
      </Button>
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
