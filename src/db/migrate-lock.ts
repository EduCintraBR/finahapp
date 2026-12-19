/**
 * Trava global dos passos que aplicam `drizzle/` (E4): `pg_try_advisory_lock` de sessão no banco central.
 * Usada pelo migrate das Famílias (`prepare`, `migrate` e `grants`) e pelo passo antigo `dist/migrate.mjs`, para
 * duas publicações em paralelo nunca aplicarem migrações no mesmo banco ao mesmo tempo.
 * Trava de sessão vale por banco: todos os passos travam no central.
 */
import postgres from 'postgres';

/** Par de int32 fixo para `pg_try_advisory_lock` no central. */
export const HOUSEHOLD_MIGRATE_LOCK_KEY = [0x66696e61, 0x686d6967] as const;

export class HouseholdMigrationLockError extends Error {
  readonly code = 'LOCK_BUSY';
  constructor() {
    super('Outro migrate de Famílias já está em andamento.');
    this.name = 'HouseholdMigrationLockError';
  }
}

/** Segura a trava numa conexão reservada do central durante `fn`; recusa na hora se outro passo a tem. */
export async function withCentralAdvisoryLock<T>(
  central: postgres.Sql,
  fn: (conn: postgres.ReservedSql) => Promise<T>,
): Promise<T> {
  const conn = await central.reserve();
  let locked = false;
  try {
    const [row] = await conn.unsafe<{ locked: boolean }[]>(
      `SELECT pg_try_advisory_lock($1::int4, $2::int4) AS locked`,
      [HOUSEHOLD_MIGRATE_LOCK_KEY[0], HOUSEHOLD_MIGRATE_LOCK_KEY[1]],
    );
    if (!row?.locked) {
      throw new HouseholdMigrationLockError();
    }
    locked = true;
    return await fn(conn);
  } finally {
    if (locked) {
      await conn
        .unsafe(`SELECT pg_advisory_unlock($1::int4, $2::int4)`, [
          HOUSEHOLD_MIGRATE_LOCK_KEY[0],
          HOUSEHOLD_MIGRATE_LOCK_KEY[1],
        ])
        .catch(() => {});
    }
    conn.release();
  }
}

function isMissingDatabase(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '3D000';
}

/**
 * Para o passo antigo (`dist/migrate.mjs`): segura a mesma trava no central durante `fn`. Sem central
 * (instalação nova ou só o banco principal), roda sem trava: não há migrate de Famílias para concorrer.
 */
export async function withOptionalCentralLock<T>(
  centralUrl: string,
  fn: () => Promise<T>,
  log: (line: string) => void = () => {},
): Promise<T> {
  const central = postgres(centralUrl, { max: 1, onnotice: () => {} });
  try {
    try {
      await central.unsafe('SELECT 1');
    } catch (err) {
      if (!isMissingDatabase(err)) throw err;
      log('[migrate] banco central ausente: seguindo sem a trava das Famílias.');
      return await fn();
    }
    return await withCentralAdvisoryLock(central, () => fn());
  } finally {
    await central.end();
  }
}
