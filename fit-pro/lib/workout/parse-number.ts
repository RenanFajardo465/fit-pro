/**
 * Leitura de números digitados pelo usuário nos campos da execução de
 * treino. Os inputs são texto (`inputMode="decimal"`), e o teclado
 * brasileiro produz vírgula: `Number("12,5")` dá `NaN`, que o supabase-js
 * serializa como `null` — a carga sumia silenciosamente. Aqui vírgula e
 * ponto valem igual.
 *
 * Retorno: `null` = campo vazio; `NaN` = texto inválido (quem chama decide
 * mostrar erro); número finito ≥ 0 caso contrário.
 */
export function parseDecimalInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const normalized = trimmed.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(normalized) && !/^\.\d+$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/** Igual a `parseDecimalInput`, mas só aceita inteiros (reps, segundos). */
export function parseIntegerInput(raw: string): number | null {
  const value = parseDecimalInput(raw);
  if (value === null || Number.isNaN(value)) return value;
  return Number.isInteger(value) ? value : Number.NaN;
}

/** Número → texto pro campo, no formato brasileiro (vírgula decimal). */
export function formatDecimalInput(value: number | null | undefined): string {
  if (value == null) return "";
  return String(value).replace(".", ",");
}

/** Número → texto de exibição ("12,5kg"). */
export function formatKg(value: number): string {
  return `${formatDecimalInput(value)}kg`;
}
