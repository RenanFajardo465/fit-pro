"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

/**
 * Login por e-mail/senha ou Google. Cadastro é público (decisão explícita,
 * mudando o que era "Fase 0, seção 28, decisão 2: sem cadastro público,
 * contas criadas manualmente no painel do Supabase") — qualquer pessoa pode
 * criar a própria conta, por senha ou por Google. Os dados de cada conta
 * continuam isolados por Row Level Security, como todo o resto do app.
 */
export async function login(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    redirect(`/login?error=${encodeURIComponent("Informe e-mail e senha.")}`);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    const message =
      error.code === "email_not_confirmed"
        ? "Este e-mail ainda não foi confirmado. Confira sua caixa de entrada (e o spam) para o link de confirmação, ou cadastre-se novamente para receber um novo."
        : error.code === "invalid_credentials"
          ? "E-mail ou senha incorretos (confira espaços extras ao copiar/colar a senha)."
          : `Erro ao entrar: ${error.message} (code: ${error.code ?? "desconhecido"})`;

    redirect(`/login?error=${encodeURIComponent(message)}`);
  }

  redirect("/hoje");
}

/** Resolve a origem atual (protocolo + host) a partir dos headers da própria requisição — funciona em qualquer domínio, sem precisar fixar uma URL em variável de ambiente. */
async function getOrigin() {
  const headersList = await headers();
  const host = headersList.get("x-forwarded-host") ?? headersList.get("host");
  const protocol = headersList.get("x-forwarded-proto") ?? "https";
  return `${protocol}://${host}`;
}

export async function signUp(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    redirect(`/login?mode=cadastro&error=${encodeURIComponent("Informe e-mail e senha.")}`);
  }
  if (password.length < 6) {
    redirect(
      `/login?mode=cadastro&error=${encodeURIComponent("A senha precisa ter pelo menos 6 caracteres.")}`
    );
  }

  const origin = await getOrigin();
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: name ? { display_name: name } : undefined,
      emailRedirectTo: `${origin}/auth/confirm?next=/hoje`,
    },
  });

  if (error) {
    const message =
      error.code === "user_already_exists"
        ? "Já existe uma conta com esse e-mail. Tente entrar em vez de cadastrar."
        : `Erro ao cadastrar: ${error.message} (code: ${error.code ?? "desconhecido"})`;
    redirect(`/login?mode=cadastro&error=${encodeURIComponent(message)}`);
  }

  // Se o projeto Supabase tiver "Confirm email" desligado, a sessão já vem
  // criada aqui — entra direto. Se estiver ligado (padrão), `session` vem
  // nulo até o usuário confirmar pelo link recebido por e-mail.
  if (data.session) {
    redirect("/hoje");
  }

  redirect(
    `/login?info=${encodeURIComponent(
      "Conta criada! Confira seu e-mail (e o spam) para confirmar o cadastro antes de entrar."
    )}`
  );
}

export async function signInWithGoogle() {
  const origin = await getOrigin();
  const supabase = await createClient();

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${origin}/auth/callback?next=/hoje`,
    },
  });

  if (error || !data.url) {
    redirect(
      `/login?error=${encodeURIComponent(
        `Não foi possível iniciar o login com Google: ${error?.message ?? "erro desconhecido"}.`
      )}`
    );
  }

  redirect(data.url);
}
