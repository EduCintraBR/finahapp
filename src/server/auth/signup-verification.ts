import { and, eq, sql } from 'drizzle-orm';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, invites, memberships } from '@/db/central-schema';
import { recordAccountAudit } from './account-audit';
import { codeSetId } from './preparation';
import type { MfaKeys } from './mfa';
import type { LoginRateLimiter } from './rate-limit';
import { generateRecoveryCodes } from './recovery-codes';
import { unsavedCodesPrazo } from '../titular-invites';
import { open } from './secret-box';
import { clockOf, type Clock, type Ticket } from './signup-ticket';
import { otpauthUri, verifyTotp } from './totp';

const expired = { situacao: 'etapa-expirada' } as const;
const overdue = { situacao: 'cadastro-vencido' } as const;
const limited = { situacao: 'muitas-tentativas' } as const;

async function pending(
  db: AnyCentralDB,
  ticket: Ticket,
  limiter: LoginRateLimiter,
  ip: string,
  key: Buffer,
  nowMs: number,
) {
  if (ticket.purpose !== 'verify' || ticket.expires <= nowMs) return expired;
  const [row] = await db
    .select({
      email: accounts.email,
      status: accounts.status,
      version: accounts.sessionVersion,
      enabled: accounts.totpEnabledAt,
      pending: accounts.totpPendingSecret,
      last: accounts.totpLastStep,
      member: memberships.accountId,
      used: invites.usedAt,
      deleted: invites.signupDeletedAt,
      valid: sql<boolean>`invites.used_at + interval '72 hours' > clock_timestamp()`,
      prazo: sql<string>`to_char((invites.used_at + interval '72 hours') at time zone 'America/Sao_Paulo', 'DD/MM/YYYY "às" HH24:MI')`,
    })
    .from(accounts)
    .leftJoin(memberships, eq(accounts.id, memberships.accountId))
    .leftJoin(invites, and(eq(accounts.id, invites.usedByAccountId), eq(invites.kind, 'titular')))
    .where(eq(accounts.id, ticket.id));
  if (!limiter.check(ip, row?.email ?? '').allowed) return limited;
  if (!row) return overdue;
  if (
    row.status !== 'active' ||
    row.version !== ticket.sessionVersion ||
    row.enabled ||
    row.member ||
    !row.used ||
    row.deleted
  )
    return expired;
  if (!row.valid) return overdue;
  const secret = row.pending && open(row.pending, key);
  if (!secret) return expired;
  return { situacao: 'ok', secret, email: row.email, prazo: row.prazo, last: row.last } as const;
}

export async function verificationData(
  db: AnyCentralDB,
  ticket: Ticket,
  limiter: LoginRateLimiter,
  ip: string,
  key: Buffer,
  nowMs: number = Date.now(),
) {
  const result = await pending(db, ticket, limiter, ip, key, nowMs);
  if (result.situacao !== 'ok') return result;
  const { secret, email, prazo } = result;
  return { situacao: 'ok', secret, prazo, uri: otpauthUri(secret, email) } as const;
}

export async function confirmSignup(
  db: AnyCentralDB,
  ticket: Ticket,
  limiter: LoginRateLimiter,
  ip: string,
  keys: MfaKeys,
  code: string,
  clock: Clock = Date.now,
) {
  const now = clockOf(clock);
  if (ticket.purpose !== 'verify' || ticket.expires <= now()) return expired;
  if (!limiter.check(ip, '').allowed) return limited;
  return db.transaction(async (tx) => {
    await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, ticket.id)).for('update');
    // Outra instrução e hora lida de novo: prazo, versão ou vínculo podem ter mudado enquanto esperávamos.
    const nowMs = now();
    const result = await pending(tx, ticket, limiter, ip, keys.key, nowMs);
    if (result.situacao !== 'ok') return result;
    const step = verifyTotp(result.secret, code, nowMs, result.last);
    if (step === null) {
      limiter.recordFailure(ip, result.email);
      return { situacao: 'codigo-invalido' } as const;
    }
    const recovery = generateRecoveryCodes(keys.recoveryKey);
    const updated = await tx
      .update(accounts)
      .set({
        totpSecret: sql`totp_pending_secret`,
        totpPendingSecret: null,
        totpEnabledAt: sql`clock_timestamp()`,
        totpLastStep: step,
        // Pendentes até o "Guardei" (saveRecoveryCodes): o processo de criação só escolhe conta sem pendentes.
        recoveryCodeHashes: [],
        pendingRecoveryCodeHashes: recovery.hashes,
        sessionVersion: sql`session_version + 1`,
      })
      .where(and(eq(accounts.id, ticket.id), eq(accounts.sessionVersion, ticket.sessionVersion)))
      // Prazo do "Guardei" lido no banco, com o 2FA já ligado (EDU-202).
      .returning({
        id: accounts.id,
        sessionVersion: accounts.sessionVersion,
        prazo: sql<string>`${sql.raw(unsavedCodesPrazo('accounts'))}`,
      });
    if (updated.length !== 1) throw new Error('Confirmação indisponível.');
    await recordAccountAudit(tx, { accountId: ticket.id, action: 'UPDATE', after: { mfa: 'enabled' } });
    limiter.recordSuccess(result.email);
    const { prazo, ...subject } = updated[0]!;
    return {
      situacao: 'ok',
      subject,
      prazo,
      recoveryCodes: recovery.codes,
      conjunto: codeSetId(recovery.hashes),
    } as const;
  });
}
