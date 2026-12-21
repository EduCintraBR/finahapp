import type postgres from 'postgres';
import { titularInviteState, VACANCY_LOCK_KEY, type TitularInviteFacts } from '../server/titular-invites';

type Invite = TitularInviteFacts & { id: string; now: Date; status: string | null; member: string | null };

/** Mesmas colunas disponíveis ao painel. Não traz o hash do convite nem dados de login. */
export async function signupFacts(
  sql: postgres.Sql | postgres.TransactionSql,
  accountId: string | null = null,
) {
  const rows = await sql<Invite[]>`
    SELECT i.id,
           i.used_at AS "usedAt",
           i.used_by_account_id AS "usedByAccountId",
           i.signup_deleted_at AS "signupDeletedAt",
           i.revoked_at AS "revokedAt",
           i.expires_at AS "expiresAt",
           a.status,
           a.totp_enabled_at IS NOT NULL AS "mfaEnabled",
           m.account_id AS member,
           h.status AS "householdStatus",
           clock_timestamp() AS now
      FROM invites i
      LEFT JOIN accounts a ON i.used_by_account_id = a.id
      LEFT JOIN memberships m ON m.account_id = a.id
      LEFT JOIN households h ON h.id = m.household_id
     WHERE i.kind = 'titular'
       AND (${accountId}::uuid IS NULL OR i.used_by_account_id = ${accountId})`;
  return rows.map((row) => ({ ...row, stage: titularInviteState(row, row.now) }));
}

/** A candidata já ocupa uma vaga. Na mesma transação a Família passa a ocupá-la. */
export async function occupiedSlots(sql: postgres.Sql | postgres.TransactionSql) {
  const [count] = await sql`SELECT count(*)::int AS n FROM households WHERE status <> 'deleted'`;
  const rows = await signupFacts(sql);
  return (
    Number(count!.n) +
    rows.filter((i) => !i.member && ['open', 'awaiting_mfa', 'awaiting_household'].includes(i.stage.state))
      .length
  );
}

async function lockCandidate(tx: postgres.TransactionSql, cleanup: boolean) {
  await tx`SELECT pg_advisory_xact_lock(${VACANCY_LOCK_KEY[0]}::int4, ${VACANCY_LOCK_KEY[1]}::int4)`;
  const [account] = await tx`
    SELECT a.id
      FROM accounts a
      JOIN invites i ON i.used_by_account_id = a.id
     WHERE a.status = 'active'
       AND i.kind = 'titular'
       AND i.used_at IS NOT NULL
       AND i.signup_deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.account_id = a.id)
       AND CASE
             WHEN ${cleanup} THEN a.totp_enabled_at IS NULL AND i.used_at + interval '72 hours' <= clock_timestamp()
             ELSE a.totp_enabled_at IS NOT NULL AND cardinality(a.pending_recovery_code_hashes) = 0
           END
     ORDER BY i.used_at, a.id
     LIMIT 1
     FOR UPDATE OF a SKIP LOCKED`;
  if (!account) return;
  // Novo retrato depois da trava, inclusive para vínculo encerrado no intervalo.
  const [candidate] = await signupFacts(tx, account.id);
  if (candidate && candidate.status === 'active' && !candidate.member) return candidate;
}

export async function claimSignup(sql: postgres.Sql) {
  return sql.begin(async (tx) => {
    const candidate = await lockCandidate(tx, false);
    if (!candidate || candidate.stage.state !== 'awaiting_household') return 'idle';
    if ((await occupiedSlots(tx)) > 10) return 'full';
    const [house] = await tx`INSERT INTO households (status) VALUES ('provisioning') RETURNING id`;
    await tx`
      INSERT INTO memberships (account_id, household_id, role)
      VALUES (${candidate.usedByAccountId}, ${house!.id}, 'titular')`;
    return 'created';
  });
}

export async function cleanSignup(sql: postgres.Sql) {
  return sql.begin(async (tx) => {
    const candidate = await lockCandidate(tx, true);
    if (!candidate || candidate.stage.state !== 'awaiting_mfa' || candidate.stage.deadline > candidate.now)
      return false;
    const marked = await tx`
      UPDATE invites
         SET signup_deleted_at = now()
       WHERE used_by_account_id = ${candidate.usedByAccountId}
         AND id = ${candidate.id}
         AND signup_deleted_at IS NULL
         AND kind = 'titular'
         AND used_at + interval '72 hours' <= clock_timestamp()
       RETURNING id`;
    if (marked.length !== 1) throw new Error('Convite indisponível.');
    const removed = await tx`
      DELETE FROM accounts
       WHERE id = ${candidate.usedByAccountId}
         AND status = 'active'
         AND totp_enabled_at IS NULL
       RETURNING id`;
    if (removed.length !== 1) throw new Error('Cadastro indisponível.');
    await tx`
      INSERT INTO admin_audit (action, detail)
      VALUES ('signup_deleted', jsonb_build_object('inviteId', ${candidate.id}::uuid))`;
    return true;
  });
}
