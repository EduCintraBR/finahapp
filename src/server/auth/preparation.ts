import { createHash } from 'node:crypto';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AnyCentralDB, CentralTx } from '@/db/central-client';
import { accounts, households, invites, memberships, provisionRetries } from '@/db/central-schema';
import { unsavedCodesDeadline, unsavedCodesPrazo } from '../titular-invites';
import { recordAccountAudit } from './account-audit';
import { generateRecoveryCodes } from './recovery-codes';
import { clockOf, type Clock, type Ticket } from './signup-ticket';

export type Preparation =
  | { situacao: 'pronta' | 'preparando' | 'demorando' | 'limite-do-dia' | 'falhou' | 'cadastro-vencido' }
  | { situacao: 'codigos-pendentes'; conjunto: string; prazo: string }
  | { situacao: 'aguarde'; minutos: number };

async function lockAccount(tx: CentralTx, id: string) {
  await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, id)).for('update');
}

const codesDeadline = sql.raw(unsavedCodesDeadline('accounts'));

const enabledAccount = (ticket: Ticket) =>
  and(eq(accounts.id, ticket.id), eq(accounts.status, 'active'), isNotNull(accounts.totpEnabledAt));

/** A conta serializa os pedidos da pessoa. A hora e a virada do dia vêm do banco. */
export async function preparation(
  db: AnyCentralDB,
  ticket: Ticket,
  retry = false,
  clock: Clock = Date.now,
): Promise<Preparation | null> {
  const now = clockOf(clock);
  if (ticket.purpose !== 'prepare' || ticket.expires <= now()) return null;
  return db.transaction(async (tx) => {
    if (retry) await lockAccount(tx, ticket.id);
    // Hora lida de novo depois da trava: o tíquete pode ter vencido durante a espera.
    if (ticket.expires <= now()) return null;
    const [row] = await tx
      .select({
        id: households.id,
        status: households.status,
        left: memberships.leftAt,
        role: memberships.role,
        used: invites.usedAt,
        pendingCodes: accounts.pendingRecoveryCodeHashes,
        // Hora do banco, como na limpeza (EDU-202).
        overdue: sql<boolean>`${codesDeadline} <= clock_timestamp()`,
        // Fim do prazo já no texto da tela: depois de "Gerar novos códigos", vem o novo.
        prazo: sql<string>`${sql.raw(unsavedCodesPrazo('accounts'))}`,
        failed: sql<boolean>`households.provision_failed_at is not null and not exists (
        select 1 from provision_retries r where r.household_id=households.id and r.created_at>households.provision_failed_at)`,
        // O relógio começa no "Guardei" (ou no 2FA, em conta confirmada antes da marca) ou no último pedido.
        slow: sql<boolean>`greatest(accounts.totp_enabled_at,
        (select max(created_at) from account_audit where account_id=accounts.id and after='{"mfa":"recovery_codes_saved"}'::jsonb),
        (select max(created_at) from provision_retries where household_id=households.id))
        < statement_timestamp()-interval '2 minutes'`,
        today: sql<number>`(select count(*)::int from provision_retries where household_id=households.id and requested_by_admin_id is null
        and (created_at at time zone 'America/Sao_Paulo')::date=(statement_timestamp() at time zone 'America/Sao_Paulo')::date)`,
        minutes: sql<
          number | null
        >`(select ceil(extract(epoch from (max(created_at)+interval '10 minutes'-statement_timestamp()))/60)::int
        from provision_retries where household_id=households.id and requested_by_admin_id is null)`,
      })
      .from(accounts)
      .leftJoin(memberships, eq(memberships.accountId, accounts.id))
      .leftJoin(households, eq(memberships.householdId, households.id))
      .leftJoin(invites, and(eq(invites.usedByAccountId, accounts.id), eq(invites.kind, 'titular')))
      .where(and(enabledAccount(ticket), eq(accounts.sessionVersion, ticket.sessionVersion)));
    if (!row || row.left || (!row.id && !row.used)) return null;
    if (!row.id && row.pendingCodes.length > 0)
      // Vencido: a conta vai ser limpa, então a tela não oferece códigos.
      return row.overdue
        ? { situacao: 'cadastro-vencido' }
        : { situacao: 'codigos-pendentes', conjunto: codeSetId(row.pendingCodes), prazo: row.prazo };
    if (row.status === 'active') return { situacao: 'pronta' };
    if (row.id && (row.status !== 'provisioning' || row.role !== 'titular')) return null;
    if (!row.id || !row.failed) return { situacao: row.slow ? 'demorando' : 'preparando' };
    if (row.today >= 3) return { situacao: 'limite-do-dia' };
    if (row.minutes && row.minutes > 0) return { situacao: 'aguarde', minutos: Math.min(row.minutes, 10) };
    if (!retry) return { situacao: 'falhou' };
    // O app só pode inserir estas duas colunas. O banco define o horário.
    await tx.execute(
      sql`insert into ${provisionRetries} (household_id,requested_by_account_id) values (${row.id},${ticket.id})`,
    );
    return { situacao: 'preparando' };
  });
}

/**
 * Marca do conjunto de códigos exibido (hash dos hashes guardados; não revela código). O "Guardei" só vale para o
 * conjunto que a tela mostrou: com duas abas, a outra pode ter gerado códigos novos.
 */
export const codeSetId = (hashes: readonly string[]) =>
  createHash('sha256').update(hashes.join('\n')).digest('base64url').slice(0, 22);

const withoutHousehold = sql`not exists (select 1 from memberships where account_id = accounts.id)`;
// Depois do prazo, nem "Guardei" nem códigos novos: a conta espera a limpeza (EDU-202).
const unsavedCodes = sql`cardinality(accounts.pending_recovery_code_hashes) > 0 and ${codesDeadline} > clock_timestamp()`;

/** Trava a conta, relê a hora e roda `write` só com tíquete válido, conta pronta, sem Família e no prazo. */
async function onPendingCodes<T>(
  db: AnyCentralDB,
  ticket: Ticket,
  clock: Clock,
  write: (tx: CentralTx, where: ReturnType<typeof and>) => Promise<T | null>,
): Promise<T | null> {
  const now = clockOf(clock);
  if (ticket.purpose !== 'prepare' || ticket.expires <= now()) return null;
  return db.transaction(async (tx) => {
    await lockAccount(tx, ticket.id);
    if (ticket.expires <= now()) return null;
    return write(
      tx,
      and(
        enabledAccount(ticket),
        eq(accounts.sessionVersion, ticket.sessionVersion),
        withoutHousehold,
        unsavedCodes,
      ),
    );
  });
}

/**
 * "Guardei": os códigos pendentes passam a valer e a conta entra na fila de criação da Família.
 * Repetir não muda nada. Devolve se gravou agora.
 */
export async function saveRecoveryCodes(
  db: AnyCentralDB,
  ticket: Ticket,
  conjunto: string,
  clock: Clock = Date.now,
) {
  const saved = await onPendingCodes(db, ticket, clock, async (tx, where) => {
    const [current] = await tx
      .select({ hashes: accounts.pendingRecoveryCodeHashes })
      .from(accounts)
      .where(where);
    if (!current || codeSetId(current.hashes) !== conjunto) return null;
    const rows = await tx
      .update(accounts)
      .set({ recoveryCodeHashes: sql`pending_recovery_code_hashes`, pendingRecoveryCodeHashes: [] })
      .where(where)
      .returning({ id: accounts.id });
    if (rows.length !== 1) return null;
    await recordAccountAudit(tx, {
      accountId: ticket.id,
      action: 'UPDATE',
      after: { mfa: 'recovery_codes_saved' },
    });
    return true;
  });
  return saved === true;
}

/** Resposta com os códigos perdida antes do "Guardei": troca os pendentes por códigos novos. */
export async function renewPendingRecoveryCodes(
  db: AnyCentralDB,
  ticket: Ticket,
  recoveryKey: Buffer,
  clock: Clock = Date.now,
): Promise<{ codigos: string[]; conjunto: string } | null> {
  return onPendingCodes(db, ticket, clock, async (tx, where) => {
    const recovery = generateRecoveryCodes(recoveryKey);
    const rows = await tx
      .update(accounts)
      .set({ pendingRecoveryCodeHashes: recovery.hashes })
      .where(where)
      .returning({ id: accounts.id });
    if (rows.length !== 1) return null;
    await recordAccountAudit(tx, {
      accountId: ticket.id,
      action: 'UPDATE',
      after: { mfa: 'recovery_codes_regenerated' },
    });
    return { codigos: recovery.codes, conjunto: codeSetId(recovery.hashes) };
  });
}

/** O provider repete a conferência. Só o UPDATE que consumiu a versão pode gerar sessão. */
export async function exchangeTicket(db: AnyCentralDB, ticket: Ticket, clock: Clock = Date.now) {
  const now = clockOf(clock);
  if (ticket.purpose !== 'prepare' || ticket.expires <= now()) return null;
  return db.transaction(async (tx) => {
    await lockAccount(tx, ticket.id);
    if (ticket.expires <= now()) return null;
    const active = tx
      .select({ id: memberships.accountId })
      .from(memberships)
      .innerJoin(households, eq(households.id, memberships.householdId))
      .where(
        and(
          eq(memberships.accountId, ticket.id),
          isNull(memberships.leftAt),
          eq(households.status, 'active'),
        ),
      );
    const [user] = await tx
      .update(accounts)
      .set({ sessionVersion: sql`session_version+1` })
      .where(
        and(
          enabledAccount(ticket),
          eq(accounts.sessionVersion, ticket.sessionVersion),
          sql`exists (${active})`,
        ),
      )
      .returning({
        id: accounts.id,
        email: accounts.email,
        name: accounts.name,
        sessionVersion: accounts.sessionVersion,
      });
    if (!user) return null;
    await recordAccountAudit(tx, {
      accountId: user.id,
      action: 'UPDATE',
      after: { signup: 'session_started' },
    });
    return user;
  });
}
