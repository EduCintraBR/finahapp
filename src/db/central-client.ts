import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { sanitizeDatabaseUrl } from './central';
import * as schema from './central-schema';

/** Conexões do pool do central no app (entra no teto de `household-db.ts`). */
export const CENTRAL_POOL_MAX = 4;

export type CentralSchema = typeof schema;
export type CentralDB = PostgresJsDatabase<CentralSchema>;
/** Qualquer banco central Drizzle (postgres-js em produção, PGlite nos testes). */
export type AnyCentralDB = PgDatabase<PgQueryResultHKT, CentralSchema>;
export type CentralTx = Parameters<Parameters<AnyCentralDB['transaction']>[0]>[0];

export function createCentralDb(url: string, options: postgres.Options<Record<string, never>> = {}) {
  const safeUrl = sanitizeDatabaseUrl(url);
  const client = postgres(safeUrl, { max: CENTRAL_POOL_MAX, onnotice: () => {}, ...options });
  return { db: drizzle(client, { schema }), client };
}

const globalForCentral = globalThis as unknown as { __finahCentralDb?: CentralDB };

/** Única conexão do app ao central, sempre como finah_app (max: 4). Lazy: o build não precisa de banco. */
export function getCentralDb(): CentralDB {
  if (!globalForCentral.__finahCentralDb) {
    const url = process.env.CENTRAL_DATABASE_URL;
    if (!url) throw new Error('CENTRAL_DATABASE_URL não definida.');
    globalForCentral.__finahCentralDb = createCentralDb(url).db;
  }
  return globalForCentral.__finahCentralDb;
}
