import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Destino do link de confirmação de e-mail enviado pelo Supabase no
 * cadastro (`signUp`, em ../login/actions.ts). Só existe se o projeto
 * Supabase tiver "Confirm email" ligado (padrão) — com ele desligado, o
 * cadastro já entra direto, sem passar por aqui.
 */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const token_hash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const next = searchParams.get("next") ?? "/hoje";

  if (token_hash && type) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash });
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(
    `${origin}/login?error=${encodeURIComponent(
      "Link de confirmação inválido ou expirado. Cadastre-se novamente para receber um novo."
    )}`
  );
}
