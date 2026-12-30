import { rename, rm, writeFile } from 'node:fs/promises';
import type postgres from 'postgres';
import { errorCode } from '../server/error-code';

/**
 * Apaga o estado da versão anterior ao subir: o volume sobrevive ao contêiner e o healthcheck só olha a idade do
 * arquivo. Só este caminho; `rm` remove um link simbólico sem seguir o destino. Arquivo ou pasta ausente não é erro.
 * Outra falha (ex.: permissão) lança de propósito: com o arquivo velho no lugar, o healthcheck veria um provisioner
 * quebrado como saudável. O processo sai, reinicia em loop e o deploy reprova e volta.
 */
export async function clearStatus(file: string) {
  await rm(file, { force: true });
}

/** A pasta pode ainda não existir na primeira subida. A próxima chamada tenta gravar de novo. */
export async function reportStatus(
  sql: postgres.Sql,
  file: string,
  full: number,
  log: (line: string) => void,
) {
  try {
    await publishStatus(sql, file, full);
  } catch (err) {
    log(`[provision] status code=${errorCode(err)}`);
  }
}

export async function publishStatus(
  sql: postgres.Sql,
  file: string,
  full: number,
  nowMs: number = Date.now(),
) {
  const [counts] = await sql<{ failed: number; waiting: number; unsaved: number }[]>`
    SELECT
      (SELECT count(*)::int FROM households WHERE status = 'provisioning' AND provision_failed_at IS NOT NULL) AS failed,
      -- EDU-202: contas com 2FA e "Guardei" pendente, no prazo ou à espera da limpeza. Só o número.
      (SELECT count(*)::int
         FROM accounts u
         JOIN invites v ON v.used_by_account_id = u.id
        WHERE u.status = 'active'
          AND u.totp_enabled_at IS NOT NULL
          AND cardinality(u.pending_recovery_code_hashes) > 0
          AND v.kind = 'titular'
          AND v.used_at IS NOT NULL
          AND v.signup_deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM memberships w WHERE w.account_id = u.id)) AS unsaved,
      count(*)::int AS waiting
      FROM accounts a
      JOIN invites i ON i.used_by_account_id = a.id
      LEFT JOIN memberships m ON m.account_id = a.id
      LEFT JOIN households h ON h.id = m.household_id
     WHERE a.status = 'active'
       AND a.totp_enabled_at IS NOT NULL
       AND i.kind = 'titular'
       AND i.used_at IS NOT NULL
       AND i.signup_deleted_at IS NULL
       AND (m.account_id IS NULL OR (m.left_at IS NULL AND m.role = 'titular' AND h.status = 'provisioning'))
       AND h.provision_failed_at IS NULL
       AND greatest(
             a.totp_enabled_at,
             (SELECT max(created_at) FROM provision_retries WHERE household_id = h.id)
           ) < now() - interval '10 minutes'`;
  const payload = {
    timestamp: Math.floor(nowMs / 1000),
    full,
    failed: Number(counts!.failed),
    waiting: Number(counts!.waiting),
    unsaved: Number(counts!.unsaved),
  };
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(payload), { mode: 0o644 });
  await rename(temp, file);
}
