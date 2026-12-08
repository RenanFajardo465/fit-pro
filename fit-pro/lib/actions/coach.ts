"use server";

import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createStudentSchema, redeemInviteSchema } from "@/lib/schemas/coach";

export type CreateStudentResult =
  | { error: string }
  | { ok: true; email: string; temporaryPassword: string; displayName: string };

// Sem letras/números ambíguos (0/O, 1/l/I), pra ditar a senha sem confusão.
const PASSWORD_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";

function generateTemporaryPassword(length = 10): string {
  let out = "";
  for (let i = 0; i < length; i++) out += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  return out;
}

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

/**
 * Treinador cria a conta do aluno: e-mail já confirmado + senha provisória
 * (mostrada UMA vez pro treinador repassar). O aluno troca a senha em
 * Mais → Trocar senha. Não depende de envio de e-mail — o SMTP padrão do
 * Supabase tem limite baixíssimo de envios por hora.
 */
export async function createStudentAccount(values: unknown): Promise<CreateStudentResult> {
  const parsed = createStudentSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos" };

  const { user } = await requireUser();
  if (!user) return { error: "Sessão expirada — faça login novamente." };
  if (user.email?.toLowerCase() === parsed.data.email) {
    return { error: "Esse é o seu próprio e-mail." };
  }

  const admin = createAdminClient();
  if (!admin) {
    return {
      error:
        "Criação de contas não está configurada: falta a variável SUPABASE_SERVICE_ROLE_KEY no servidor (.env.local e Vercel).",
    };
  }

  const temporaryPassword = generateTemporaryPassword();
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: parsed.data.email,
    password: temporaryPassword,
    email_confirm: true,
    user_metadata: { display_name: parsed.data.display_name },
  });

  if (createError || !created.user) {
    const message = createError?.message ?? "";
    if (/already|registered|exists/i.test(message)) {
      return {
        error:
          "Já existe uma conta com esse e-mail. Gere um código de convite abaixo e peça pra pessoa usar em Mais → Meu treinador.",
      };
    }
    return { error: `Erro ao criar a conta: ${message || "desconhecido"}` };
  }

  const { error: linkError } = await admin
    .from("coach_students")
    .insert({ coach_id: user.id, student_id: created.user.id });

  if (linkError) {
    // Desfaz a conta criada pra não deixar um usuário órfão sem vínculo.
    await admin.auth.admin.deleteUser(created.user.id);
    return { error: `Erro ao vincular o aluno: ${linkError.message}` };
  }

  revalidatePath("/mais/alunos");
  return {
    ok: true,
    email: parsed.data.email,
    temporaryPassword,
    displayName: parsed.data.display_name,
  };
}

export async function createInviteCode(): Promise<{ error: string } | { ok: true; code: string }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada — faça login novamente." };

  const { data, error } = await supabase.rpc("create_coach_invite");
  if (error || !data) return { error: `Erro ao gerar código: ${error?.message ?? "desconhecido"}` };
  return { ok: true, code: data };
}

export async function redeemInviteCode(values: unknown): Promise<{ error: string } | { ok: true }> {
  const parsed = redeemInviteSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Código inválido" };

  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada — faça login novamente." };

  const { error } = await supabase.rpc("redeem_coach_invite", { p_code: parsed.data.code });
  if (error) return { error: error.message };

  revalidatePath("/mais/treinador");
  return { ok: true };
}

/** Desfaz um vínculo — o treinador removendo um aluno, ou o aluno saindo de um treinador. */
export async function unlinkCoachStudent(input: {
  role: "coach" | "student";
  otherUserId: string;
}): Promise<{ error: string } | { ok: true }> {
  const { supabase, user } = await requireUser();
  if (!user) return { error: "Sessão expirada — faça login novamente." };

  const query = supabase.from("coach_students").delete();
  const { error } =
    input.role === "coach"
      ? await query.eq("coach_id", user.id).eq("student_id", input.otherUserId)
      : await query.eq("student_id", user.id).eq("coach_id", input.otherUserId);

  if (error) return { error: `Erro ao desvincular: ${error.message}` };

  revalidatePath("/mais/alunos");
  revalidatePath("/mais/treinador");
  return { ok: true };
}
