import { and, eq, isNull } from 'drizzle-orm';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, households, householdStatus, memberships } from '@/db/central-schema';
import { UserError } from '../context';

export type HouseholdStatus = (typeof householdStatus.enumValues)[number];

export type ValidSession = {
  id: string;
  name: string;
  email: string;
  householdId: string;
  dbName: string;
  householdStatus: HouseholdStatus;
  schemaVersion: string | null;
};

/**
 * Helper único para ações no central ligadas à Família (convite, vínculo, dados da Família — acordo B2):
 * recusa qualquer Família fora de `active`. Com Família `blocked`, só valem sair, tela de aviso, senha/2FA e LGPD.
 */
export function assertActiveHousehold(session: ValidSession): void {
  if (session.householdStatus !== 'active') {
    throw new UserError('Família indisponível.');
  }
}

/**
 * A sessão ainda vale (D64)? Conta, versão, 2FA e vínculo são lidos do central a cada requisição, sem cache (B2).
 * A Família vem só do vínculo ativo, nunca do cookie ou da URL (B3). O status da Família é recusado pelo resolvedor
 * (EDU-83) e por `assertActiveHousehold`.
 */
export async function validSession(
  db: AnyCentralDB,
  userId: string | undefined,
  sessionVersion: number | null | undefined,
): Promise<ValidSession | null> {
  if (!userId || typeof sessionVersion !== 'number') return null;
  const [row] = await db
    .select({
      sv: accounts.sessionVersion,
      mfa: accounts.totpEnabledAt,
      name: accounts.name,
      email: accounts.email,
      status: accounts.status,
      householdId: households.id,
      dbName: households.dbName,
      householdStatus: households.status,
      schemaVersion: households.schemaVersion,
    })
    .from(accounts)
    .innerJoin(memberships, eq(memberships.accountId, accounts.id))
    .innerJoin(households, eq(households.id, memberships.householdId))
    .where(and(eq(accounts.id, userId), isNull(memberships.leftAt)));
  if (!row || row.status !== 'active' || row.sv !== sessionVersion || !row.mfa) return null;
  return {
    id: userId,
    name: row.name,
    email: row.email,
    householdId: row.householdId,
    dbName: row.dbName,
    householdStatus: row.householdStatus,
    schemaVersion: row.schemaVersion,
  };
}
