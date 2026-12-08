"use server";

import { createClient } from "@/lib/supabase/server";
import { changePasswordSchema } from "@/lib/schemas/coach";

export async function changePassword(values: unknown): Promise<{ error: string } | { ok: true }> {
  const parsed = changePasswordSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Senha inválida" };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada — faça login novamente." };

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return { error: `Erro ao trocar a senha: ${error.message}` };
  return { ok: true };
}
