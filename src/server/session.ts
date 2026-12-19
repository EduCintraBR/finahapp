import { auth } from '@/auth';
import { getCentralDb } from '@/db/central-client';
import { getHouseholdDb } from '@/db/household-db';
import { today } from '@/domain/dates';
import { validSession, type ValidSession } from './auth/session-check';
import { type ServiceCtx, UserError } from './context';

export type SessionUser = ValidSession;

/** Usuário da sessão, só se a sessão ainda vale no central (ver validSession). */
export async function currentUser(): Promise<SessionUser | null> {
  const session = await auth();
  return validSession(getCentralDb(), session?.user?.id, session?.sessionVersion);
}

/** Exige sessão válida no central (sem exigir Família ativa: vale para segurança da própria conta e LGPD). */
export async function requireCurrentUser(): Promise<SessionUser> {
  const user = await currentUser();
  if (!user) throw new UserError('Sua sessão expirou. Entre de novo.');
  return user;
}

/**
 * Contexto de serviço da requisição atual: usuário da sessão, banco da Família e hoje (America/Sao_Paulo).
 * Família fora de `active` é recusada pelo resolvedor (`HouseholdUnavailableError`).
 */
export async function getServiceCtx(): Promise<ServiceCtx> {
  const user = await requireCurrentUser();
  return { db: await getHouseholdDb(user), userId: user.id, householdId: user.householdId, today: today() };
}
