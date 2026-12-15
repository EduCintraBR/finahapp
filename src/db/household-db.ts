/**
 * Resolvedor único do banco da Família (EDU-83, Famílias F1-4).
 *
 * - Entrada fechada: só a sessão já validada no central (`validSession`), nunca um `householdId` solto.
 * - Família fora de `active` é recusada aqui, sem abrir consulta no banco dela, e sai do cache. O status vem da
 *   sessão, que o central lê a cada requisição; o cache guarda só o pool.
 * - Família ativa com `schema_version` diferente da imagem (ou nula) fica "Em manutenção" do mesmo jeito: recusada
 *   antes de abrir pool, e o pool quente sai do cache (EDU-128).
 * - Conexão sempre com o usuário de `DATABASE_URL` (`finah_app`); a URL troca só o caminho (API `URL`).
 * - Um pool por banco, sem `SET` de sessão. Criação memorizada (uma promessa por Família). Teto de conexões do app
 *   conta o central; o pool mais antigo sai primeiro (LRU) e fecha esperando as consultas em andamento.
 */
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import type { ValidSession } from '@/server/auth/session-check';
import { UserError } from '@/server/context';
import { errorCode } from '@/server/error-code';
import { assertDatabaseName, CENTRAL_DB, sanitizeDatabaseUrl } from './central';
import { CENTRAL_POOL_MAX } from './central-client';
import type { AnyDB } from './client';
import * as schema from './schema';
import { householdNeedsMaintenance } from './schema-version';

/** Conexões por pool de Família. */
export const HOUSEHOLD_POOL_MAX = 2;
/** Segundos parado até fechar a conexão. */
export const HOUSEHOLD_IDLE_TIMEOUT_S = 60;
/** Teto de conexões do app (central + Famílias). */
export const APP_CONNECTION_BUDGET = 40;
/** Pools de Família abertos ao mesmo tempo: o que sobra do teto depois do central. */
export const MAX_HOUSEHOLD_POOLS = Math.floor(
  (APP_CONNECTION_BUDGET - CENTRAL_POOL_MAX) / HOUSEHOLD_POOL_MAX,
);
/** Segundos que o fechamento espera as consultas em andamento. */
const END_TIMEOUT_S = 5;

/** Família indisponível: fora de `active`, banco recusado ou conferência falhou. Mensagem genérica (C6). */
export class HouseholdUnavailableError extends UserError {
  override name = 'HouseholdUnavailableError';
  constructor(message = 'Família indisponível.') {
    super(message);
  }
}

/**
 * Família ativa com `schema_version` diferente da imagem (ou nula): "Em manutenção" (EDU-128, M1). Recusada antes de
 * abrir pool ou consulta no banco dela. Mensagem genérica, sem versão nem banco (C6).
 */
export class HouseholdMaintenanceError extends HouseholdUnavailableError {
  override name = 'HouseholdMaintenanceError';
  constructor() {
    super('Família em manutenção.');
  }
}

/** Banco aceito para uma Família: formato do central, sem banco do sistema nem o próprio central (C3). */
function isHouseholdDatabaseName(name: unknown): name is string {
  if (typeof name !== 'string' || name === CENTRAL_DB) return false;
  try {
    assertDatabaseName(name);
    return true;
  } catch {
    return false;
  }
}

/** Um pool aberto. `currentDatabase` só roda na criação. */
export type HouseholdPool = {
  db: AnyDB;
  currentDatabase(): Promise<string>;
  end(timeoutS: number): Promise<void>;
};

export type OpenHouseholdPool = (url: string) => HouseholdPool;

const openPostgresPool: OpenHouseholdPool = (url) => {
  const client = postgres(url, {
    max: HOUSEHOLD_POOL_MAX,
    idle_timeout: HOUSEHOLD_IDLE_TIMEOUT_S,
    onnotice: () => {},
  });
  const db = drizzle(client, { schema });
  return {
    db,
    async currentDatabase() {
      const rows = await db.execute<{ db: string }>(sql`select current_database() as db`);
      return String(rows[0]?.db);
    },
    end: (timeout) => client.end({ timeout }),
  };
};

type Entry = { dbName: string; pool: HouseholdPool; ready: Promise<AnyDB> };

export type HouseholdResolverOptions = {
  /** URL do banco da Família de hoje, com o usuário do app; o caminho é trocado pelo `dbName`. */
  baseUrl: string;
  maxPools?: number;
  open?: OpenHouseholdPool;
  log?: (line: string) => void;
};

export type HouseholdResolver = {
  getHouseholdDb(session: ValidSession): Promise<AnyDB>;
  /** Pools abertos agora (para testes e saúde). */
  size(): number;
  /** Fecha todos (testes e desligamento). */
  closeAll(): Promise<void>;
};

export function createHouseholdResolver(options: HouseholdResolverOptions): HouseholdResolver {
  const maxPools = options.maxPools ?? MAX_HOUSEHOLD_POOLS;
  const open = options.open ?? openPostgresPool;
  const log = options.log ?? ((line: string) => console.error(line));
  // Ordem de inserção = ordem de uso: o primeiro é o mais antigo.
  const pools = new Map<string, Entry>();

  function urlFor(dbName: string): string {
    return sanitizeDatabaseUrl(options.baseUrl, dbName);
  }

  /** Tira do cache na hora (ninguém mais recebe esse pool) e fecha esperando as consultas em andamento. */
  function evict(householdId: string): void {
    const entry = pools.get(householdId);
    if (!entry) return;
    pools.delete(householdId);
    entry.pool.end(END_TIMEOUT_S).catch(() => {});
  }

  function refuse(
    householdId: string,
    reason: string,
    error: HouseholdUnavailableError = new HouseholdUnavailableError(),
  ): never {
    evict(householdId);
    log(`[household-db] Família ${householdId} recusada: ${reason}`);
    throw error;
  }

  async function getHouseholdDb(session: ValidSession): Promise<AnyDB> {
    if (typeof session !== 'object' || session === null) throw new HouseholdUnavailableError();
    const { householdId, dbName, householdStatus } = session;
    if (householdStatus !== 'active') refuse(householdId, `status ${householdStatus}`);
    // Sem a versão no log nem na tela (C6).
    if (householdNeedsMaintenance(session)) {
      refuse(householdId, 'em manutenção', new HouseholdMaintenanceError());
    }
    if (!isHouseholdDatabaseName(dbName)) refuse(householdId, 'banco recusado');

    const cached = pools.get(householdId);
    if (cached && cached.dbName === dbName) {
      pools.delete(householdId);
      pools.set(householdId, cached);
      return cached.ready;
    }
    if (cached) evict(householdId);

    let url: string;
    try {
      url = urlFor(dbName);
    } catch {
      refuse(householdId, 'url recusada');
    }

    while (pools.size >= maxPools) {
      const oldest = pools.keys().next().value as string;
      evict(oldest);
    }

    const pool = open(url);
    const entry = { dbName, pool } as Entry;
    // Conferência do banco uma vez, na criação; quem chega junto espera a mesma promessa.
    entry.ready = (async () => {
      try {
        if ((await pool.currentDatabase()) !== dbName) throw new Error('current_database diferente');
        if (pools.get(householdId) !== entry) throw new Error('pool encerrado');
        return pool.db;
      } catch (err) {
        if (pools.get(householdId) === entry) evict(householdId);
        else pool.end(END_TIMEOUT_S).catch(() => {});
        log(`[household-db] Família ${householdId} sem conexão: ${errorCode(err)}`);
        throw new HouseholdUnavailableError();
      }
    })();
    pools.set(householdId, entry);
    return entry.ready;
  }

  return {
    getHouseholdDb,
    size: () => pools.size,
    async closeAll() {
      const all = [...pools.values()];
      pools.clear();
      await Promise.all(all.map((e) => e.pool.end(END_TIMEOUT_S).catch(() => {})));
    },
  };
}

const globalForHousehold = globalThis as unknown as { __finahHouseholdResolver?: HouseholdResolver };

/**
 * Banco da Família da sessão. Único caminho do app até o banco de uma Família.
 * Lança `HouseholdUnavailableError` com a Família fora de `active` ou sem conexão, e `HouseholdMaintenanceError`
 * com a Família atrasada.
 */
export function getHouseholdDb(session: ValidSession): Promise<AnyDB> {
  if (!globalForHousehold.__finahHouseholdResolver) {
    const baseUrl = process.env.DATABASE_URL;
    if (!baseUrl) throw new Error('DATABASE_URL não definida.');
    globalForHousehold.__finahHouseholdResolver = createHouseholdResolver({ baseUrl });
  }
  return globalForHousehold.__finahHouseholdResolver.getHouseholdDb(session);
}
