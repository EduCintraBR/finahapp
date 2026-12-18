/**
 * Bancos das Famílias para o worker (EDU-85, F1-6). Só o worker usa: na lista fechada do ESLint e proibido em
 * `src/app/`, `src/components/` e `src/server/` (o app chega ao banco da Família só pela sessão, C1).
 *
 * - Famílias `active` e `blocked` (D8: bloqueada continua com a geração diária). Nunca `provisioning`, `deleting` nem
 *   `deleted`: o filtro vale na consulta ao central e de novo aqui.
 * - Sem cache: o pool vive só durante a geração daquela Família e fecha no `finally` (e sozinho após 60 s parado).
 * - Uma Família por vez, pool de 1 conexão, sempre com o usuário da URL base (`finah_app`); a URL troca só o caminho.
 * - A linha da Família é relida no central logo antes de abrir: a que saiu de `active`/`blocked` no meio da rodada não
 *   abre.
 * - Versão do esquema conferida na linha relida, antes de abrir: Família em manutenção (versão nula, atrás ou à
 *   frente da que esta imagem espera) é pulada e conta como falha, para a geração do dia não sumir calada.
 * - Antes de rodar: nome do banco validado (C3) e `current_database()` conferido. O pool fecha no `finally`.
 * - Erro numa Família não para as outras; o log leva só o id da Família e o código do erro.
 */
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { isHouseholdDatabaseName, sanitizeDatabaseUrl } from '@/db/central';
import type { AnyCentralDB } from '@/db/central-client';
import { households } from '@/db/central-schema';
import type { AnyDB } from '@/db/client';
import * as schema from '@/db/schema';
import { householdNeedsMaintenance } from '@/db/schema-version';
import { errorCode } from '@/server/error-code';

export const WORKER_HOUSEHOLD_STATUSES = ['active', 'blocked'] as const;
const ALLOWED = new Set<string>(WORKER_HOUSEHOLD_STATUSES);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Segundos que o fechamento espera as consultas em andamento. */
const END_TIMEOUT_S = 5;
/**
 * Pool do banco de uma Família no worker: 1 conexão, fechada sozinha depois de 60 s parada (mesmo teto do app). Assim
 * nenhuma conexão do worker segura o banco de uma Família que vai ser excluída, nem se o `end()` não chegar.
 * `statement_timeout`: consulta presa numa Família cai em 60 s e a rodada segue para a próxima.
 */
export const WORKER_POOL_OPTIONS = {
  max: 1,
  idle_timeout: 60,
  connection: { statement_timeout: 60_000 },
} as const;

export type WorkerHousehold = {
  householdId: string;
  dbName: string;
  status: string;
  schemaVersion: string | null;
};

const HOUSEHOLD_COLUMNS = {
  householdId: households.id,
  dbName: households.dbName,
  status: households.status,
  schemaVersion: households.schemaVersion,
};

/** Famílias em que o worker roda, em ordem fixa. Leitura no central como `finah_app`. */
export async function listWorkerHouseholds(central: AnyCentralDB): Promise<WorkerHousehold[]> {
  const rows = await central
    .select(HOUSEHOLD_COLUMNS)
    .from(households)
    .where(inArray(households.status, [...WORKER_HOUSEHOLD_STATUSES]))
    .orderBy(households.createdAt, households.id);
  return rows.filter((r) => ALLOWED.has(r.status));
}

/** Linha atual de uma Família no central, com qualquer status. */
export async function readWorkerHousehold(
  central: AnyCentralDB,
  householdId: string,
): Promise<WorkerHousehold | undefined> {
  const [row] = await central
    .select(HOUSEHOLD_COLUMNS)
    .from(households)
    .where(eq(households.id, householdId));
  return row;
}

export type WorkerPool = {
  db: AnyDB;
  currentDatabase(): Promise<string>;
  end(timeoutS: number): Promise<void>;
};

/** Abre o pool de uma Família. `connect` só muda nos testes. */
export const openWorkerPool = (url: string, connect: typeof postgres = postgres): WorkerPool => {
  const client = connect(url, { ...WORKER_POOL_OPTIONS, onnotice: () => {} });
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

export type HouseholdRun<T> =
  { householdId: string; ok: true; value: T } | { householdId: string; ok: false };

export type ForEachHouseholdOptions<T> = {
  households: readonly Pick<WorkerHousehold, 'householdId'>[];
  /** Relê a Família no central logo antes de abrir o banco dela (`readWorkerHousehold`). */
  reload: (householdId: string) => Promise<WorkerHousehold | undefined>;
  /** URL do worker (`finah_app`); só o caminho muda para o banco de cada Família. */
  baseUrl: string;
  run: (db: AnyDB, householdId: string) => Promise<T>;
  open?: (url: string) => WorkerPool;
  log?: (line: string) => void;
};

/**
 * Roda `run` em cada Família, uma por vez. Nunca lança: o resultado diz quem falhou. Família fora de
 * `active`/`blocked` não entra no resultado. Lista vazia só avisa no log: central vazio não pode passar calado.
 */
export async function forEachHousehold<T>(options: ForEachHouseholdOptions<T>): Promise<HouseholdRun<T>[]> {
  const open = options.open ?? openWorkerPool;
  const log = options.log ?? ((line: string) => console.error(line));
  const results: HouseholdRun<T>[] = [];
  if (options.households.length === 0) log('[worker] nenhuma Família ativa ou bloqueada para gerar');

  for (const { householdId } of options.households) {
    if (!UUID_RE.test(householdId)) {
      log('[worker] Família com id inválido recusada');
      continue;
    }

    let pool: WorkerPool | undefined;
    try {
      const h = await options.reload(householdId);
      if (!h || !ALLOWED.has(h.status)) {
        const status = h && /^[a-z_]{1,20}$/.test(h.status) ? h.status : 'inválido';
        log(`[worker] Família ${householdId} pulada: ${h ? `status ${status}` : 'não existe mais'}`);
        continue;
      }
      if (householdNeedsMaintenance(h)) {
        log(`[worker] Família ${householdId} em manutenção: pulada`);
        results.push({ householdId, ok: false });
        continue;
      }
      if (!isHouseholdDatabaseName(h.dbName)) {
        log(`[worker] Família ${householdId} recusada: banco recusado`);
        results.push({ householdId, ok: false });
        continue;
      }
      pool = open(sanitizeDatabaseUrl(options.baseUrl, h.dbName));
      if ((await pool.currentDatabase()) !== h.dbName) throw new Error('current_database diferente');
      results.push({ householdId, ok: true, value: await options.run(pool.db, householdId) });
    } catch (err) {
      log(`[worker] Família ${householdId} falhou: ${errorCode(err)}`);
      results.push({ householdId, ok: false });
    } finally {
      await pool?.end(END_TIMEOUT_S).catch(() => {});
    }
  }
  return results;
}
