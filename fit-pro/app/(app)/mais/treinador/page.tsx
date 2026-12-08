import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { Card } from "@/components/ui/card";
import { RedeemInviteForm } from "@/components/coach/redeem-invite-form";
import { UnlinkButton } from "@/components/coach/unlink-button";

export default async function TreinadorPage() {
  const supabase = await createClient();
  const { data: coaches } = await supabase.rpc("list_my_coaches");

  return (
    <div className="flex flex-col gap-4 py-2">
      <Link href="/mais" className="flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowLeft className="h-4 w-4" />
        Mais
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Meu treinador</h1>

      {(coaches ?? []).length === 0 ? (
        <Card>
          <p className="text-sm text-muted-foreground">Você não está vinculado a nenhum treinador.</p>
        </Card>
      ) : (
        (coaches ?? []).map((c) => (
          <Card key={c.coach_id} className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{c.display_name ?? c.email}</span>
              <span className="truncate text-xs text-muted-foreground">
                Pode montar seus treinos e ver seu histórico, evolução e nutrição.
              </span>
            </div>
            <UnlinkButton role="student" otherUserId={c.coach_id} label="Desvincular" />
          </Card>
        ))
      )}

      <RedeemInviteForm />
    </div>
  );
}
