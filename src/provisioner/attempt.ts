import type postgres from 'postgres';
import { ProvisionHouseholdError, provisionHouseholdDatabase } from '../db/provision-household';

type Options = {
  url: string;
  centralDb?: string;
  report: () => Promise<void>;
  /** Falso depois do aviso de parada do processo: o laço não começa a próxima Família (EDU-213). */
  running: () => boolean;
  log: (line: string) => void;
  provision?: typeof provisionHouseholdDatabase;
};

type Previous = {
  db_name: string;
  attempts: number;
  last: Date | null;
  failed: boolean;
  retry: boolean;
  abandoned: boolean;
  due: boolean;
};

/** Com a trava de sessão desta Família. Nenhuma transação fica aberta durante a criação do banco. */
async function attempt(conn: postgres.ReservedSql, id: string, opts: Options) {
  const [house] = await conn<Previous[]>`
    SELECT h.db_name,
           h.provision_attempts AS attempts,
           h.provision_last_try_at AS last,
           h.provision_failed_at IS NOT NULL AS failed,
           EXISTS (
             SELECT 1 FROM provision_retries
              WHERE household_id = h.id AND created_at > h.provision_failed_at
           ) AS retry,
           h.provision_last_try_at < now() - interval '10 minutes' AS abandoned,
           CASE h.provision_attempts
             WHEN 0 THEN true
             WHEN 1 THEN h.provision_last_try_at <= now() - interval '30 seconds'
             WHEN 2 THEN h.provision_last_try_at <= now() - interval '2 minutes'
             ELSE false
           END AS due
      FROM households h
      JOIN memberships m ON m.household_id = h.id
      JOIN accounts a ON m.account_id = a.id
      JOIN invites i ON i.used_by_account_id = a.id
     WHERE h.id = ${id}
       AND h.status = 'provisioning'
       AND m.role = 'titular'
       AND m.left_at IS NULL
       AND a.status = 'active'
       AND a.totp_enabled_at IS NOT NULL
       AND i.kind = 'titular'
       AND i.used_at IS NOT NULL
       AND i.signup_deleted_at IS NULL`;
  if (!house || (house.failed && !house.retry)) return false;
  if (!house.retry && !house.due) {
    if (house.attempts >= 3 && house.abandoned) {
      await conn`
        UPDATE households
           SET provision_failed_at = clock_timestamp()
         WHERE id = ${id} AND status = 'provisioning' AND provision_failed_at IS NULL`;
      await opts.report();
    }
    return false;
  }
  const previous = house.retry ? 0 : house.attempts;
  const started = await conn`
    UPDATE households
       SET provision_attempts = ${previous + 1},
           provision_last_try_at = clock_timestamp(),
           provision_failed_at = NULL
     WHERE id = ${id} AND status = 'provisioning'
     RETURNING id`;
  if (started.length !== 1) return false;
  await opts.report();
  try {
    const { schemaVersion } = await (opts.provision ?? provisionHouseholdDatabase)(opts.url, {
      dbName: house.db_name,
      householdId: id,
      centralDb: opts.centralDb,
      seedTitular: true,
    });
    const active = await conn`
      UPDATE households
         SET status = 'active', schema_version = ${schemaVersion}, updated_at = clock_timestamp()
       WHERE id = ${id} AND status = 'provisioning'
       RETURNING id`;
    if (active.length !== 1) throw new Error('Família indisponível.');
  } catch (error) {
    if (error instanceof ProvisionHouseholdError && error.code === 'LOCK_BUSY') {
      await conn`
        UPDATE households
           SET provision_attempts = ${previous},
               provision_last_try_at = ${house.retry ? null : house.last}
         WHERE id = ${id} AND status = 'provisioning'`;
    } else {
      const step = error instanceof ProvisionHouseholdError ? error.step : 'active';
      const code =
        error instanceof ProvisionHouseholdError && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : 'UNKNOWN';
      opts.log(`[provision] household=${id} passo=${step} code=${code}`);
      if (previous === 2) {
        await conn`
          UPDATE households
             SET provision_failed_at = clock_timestamp()
           WHERE id = ${id} AND status = 'provisioning'`;
      }
    }
  } finally {
    await opts.report();
  }
  return true;
}

export async function runAttempt(sql: postgres.Sql, opts: Options) {
  const conn = await sql.reserve();
  try {
    const rows = await conn<
      { id: string }[]
    >`select id from households where status='provisioning' order by provision_last_try_at nulls first,id`;
    for (const { id } of rows) {
      if (!opts.running()) break;
      const [lock] = await conn`select pg_try_advisory_lock(hashtextextended(${id},105)) as acquired`;
      if (!lock?.acquired) continue;
      try {
        if (await attempt(conn, id, opts)) return true;
      } finally {
        await conn`select pg_advisory_unlock(hashtextextended(${id},105))`;
      }
    }
    return false;
  } finally {
    conn.release();
  }
}
