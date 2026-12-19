import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AnyCentralDB, CentralTx } from '@/db/central-client';
import { accounts, households, invites, memberships, provisionRetries } from '@/db/central-schema';
import { recordAccountAudit } from './account-audit';
import type { Ticket } from './signup-ticket';

export type Preparation =
  | { situacao: 'pronta' | 'preparando' | 'demorando' | 'limite-do-dia' | 'falhou' }
  | { situacao: 'aguarde'; minutos: number };

async function lockAccount(tx: CentralTx, id: string) {
  await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, id)).for('update');
}

const enabledAccount = (ticket: Ticket) =>
  and(eq(accounts.id, ticket.id), eq(accounts.status, 'active'), isNotNull(accounts.totpEnabledAt));

/** A conta serializa os pedidos da pessoa. A hora e a virada do dia vêm do banco. */
export async function preparation(
  db: AnyCentralDB,
  ticket: Ticket,
  retry = false,
  nowMs: number = Date.now(),
): Promise<Preparation | null> {
  if (ticket.purpose !== 'prepare' || ticket.expires <= nowMs) return null;
  return db.transaction(async (tx) => {
    if (retry) await lockAccount(tx, ticket.id);
    if (ticket.expires <= nowMs) return null;
    const [row] = await tx
      .select({
        id: households.id,
        status: households.status,
        left: memberships.leftAt,
        role: memberships.role,
        used: invites.usedAt,
        failed: sql<boolean>`households.provision_failed_at is not null and not exists (
        select 1 from provision_retries r where r.household_id=households.id and r.created_at>households.provision_failed_at)`,
        slow: sql<boolean>`greatest(accounts.totp_enabled_at,(select max(created_at) from provision_retries where household_id=households.id))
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

/** O provider repete a conferência. Só o UPDATE que consumiu a versão pode gerar sessão. */
export async function exchangeTicket(db: AnyCentralDB, ticket: Ticket, nowMs: number = Date.now()) {
  if (ticket.purpose !== 'prepare' || ticket.expires <= nowMs) return null;
  return db.transaction(async (tx) => {
    await lockAccount(tx, ticket.id);
    if (ticket.expires <= nowMs) return null;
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
