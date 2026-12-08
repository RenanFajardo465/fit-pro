import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

/**
 * Cliente com a chave `service_role` — IGNORA o RLS. Usado só em Server
 * Actions, e só pra operações que um usuário comum não pode fazer sozinho:
 * hoje, criar a conta de um aluno (`auth.admin.createUser`) e gravar o
 * vínculo treinador→aluno dessa conta recém-criada (lib/actions/coach.ts).
 *
 * NUNCA importe este arquivo em componente client. A chave fica em
 * `SUPABASE_SERVICE_ROLE_KEY` (sem prefixo NEXT_PUBLIC_, então o Next nunca
 * a envia ao navegador) — em `.env.local` e nas variáveis do Vercel.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) return null;

  return createSupabaseClient<Database>(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
