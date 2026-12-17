/**
 * Validação do nome do banco e limpeza da URL de conexão (EDU-83, EDU-139). Sem imports: `central.ts` importa
 * `roles.ts`, e os dois usam este arquivo.
 */
const DB_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** Bancos do próprio Postgres: ficam fora de `createRestrictedDatabase` (ver `restrictSystemDatabases`). */
export const SYSTEM_DATABASES = ['postgres', 'template1'] as const;
const RESERVED_DB_NAMES = new Set<string>([...SYSTEM_DATABASES, 'template0']);

export function assertDatabaseName(name: string): string {
  if (!DB_NAME_RE.test(name) || RESERVED_DB_NAMES.has(name)) {
    throw new Error('Nome de banco inválido.');
  }
  return name;
}

/** Parâmetros de query aceitos numa URL de conexão Postgres (transporte apenas). */
const ALLOWED_DB_QUERY_PARAMS = new Set(['sslmode', 'connect_timeout']);
/**
 * Parâmetros de query recusados com erro: os que podem sobrescrever banco, credencial, destino ou sessão no driver
 * (postgres.js) e as opções de TLS fora da lista aceita (usar `sslmode`).
 */
const FORBIDDEN_DB_QUERY_PARAMS = new Set([
  'database',
  'dbname',
  'db',
  'user',
  'username',
  'password',
  'pass',
  'host',
  'hostname',
  'port',
  'options',
  'role',
  'search_path',
  'ssl',
  'sslrootcert',
  'sslcert',
  'sslkey',
  'sslnegotiation',
]);

/**
 * Monta e valida uma URL de conexão Postgres:
 * - aceita só `postgres:` / `postgresql:`;
 * - recusa query params que podem sobrescrever path, credencial, host ou opções de sessão (`?dbname`, `?user`,
 *   `?password`, `?options`, etc. — postgres 4.3.0 #1389) e opções de TLS fora da lista segura (`?ssl`,
 *   `?sslrootcert`, `?sslcert`, `?sslkey`, `?sslnegotiation`);
 * - remove qualquer outro parâmetro fora da lista segura (`sslmode`, `connect_timeout`) e o `#hash`;
 * - quando `dbName` é informado, troca só o caminho (`url.pathname = '/' + dbName`).
 */
export function sanitizeDatabaseUrl(rawUrl: string, dbName?: string): string {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error('URL de banco inválida.');
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    throw new Error('Protocolo de URL de banco inválido.');
  }
  const kept = new URLSearchParams();
  for (const [k, v] of u.searchParams.entries()) {
    const lower = k.toLowerCase();
    if (FORBIDDEN_DB_QUERY_PARAMS.has(lower)) {
      throw new Error('Parâmetro de conexão não permitido na URL do banco.');
    }
    if (ALLOWED_DB_QUERY_PARAMS.has(lower)) {
      kept.set(lower, v);
    }
  }
  u.search = kept.toString();
  u.hash = '';
  if (dbName !== undefined) {
    u.pathname = `/${assertDatabaseName(dbName)}`;
  }
  return u.toString();
}
