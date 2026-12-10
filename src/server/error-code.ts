/**
 * Código do erro para log (SQLSTATE do Postgres, código do Node ou nome do erro), nunca a mensagem: a mensagem do
 * Drizzle traz os parâmetros da query, como descrição e valor.
 */
export function errorCode(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown }; name?: unknown } | null;
  const code = e?.cause?.code ?? e?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code)) return code;
  return typeof e?.name === 'string' && /^\w{1,64}$/.test(e.name) ? e.name : 'desconhecido';
}
