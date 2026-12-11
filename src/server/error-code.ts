/**
 * Resumo padronizado do erro para log: nome, código (SQLSTATE do Postgres ou código do Node) e a regra do banco que
 * recusou a linha. A mensagem fica de fora.
 *
 * A regra vem de `constraint_name` (postgres.js, produção) ou `constraint` (PGlite, testes). Cada parte só entra se
 * tiver formato de identificador, então nenhum texto livre passa.
 */
export function errorCode(err: unknown): string {
  const e = err as ErrorLike | null;
  const cause = e?.cause;
  const name = pick(e?.name, /^\w{1,64}$/);
  const code = pick(cause?.code ?? e?.code, /^[A-Z0-9_]{1,32}$/);
  const rule = pick(
    cause?.constraint_name ?? cause?.constraint ?? e?.constraint_name ?? e?.constraint,
    /^\w{1,63}$/,
  );
  const parts = [name, code, rule && `regra ${rule}`].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : 'desconhecido';
}

type ErrorFields = { name?: unknown; code?: unknown; constraint_name?: unknown; constraint?: unknown };
type ErrorLike = ErrorFields & { cause?: ErrorFields };

const pick = (value: unknown, format: RegExp): string | null =>
  typeof value === 'string' && format.test(value) ? value : null;
