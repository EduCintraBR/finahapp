import { auth } from '@/auth';
import { getCentralDb } from '@/db/central-client';
import { getDb } from '@/db/client';
import { today } from '@/domain/dates';
import { assertActiveHousehold, validSession, type ValidSession } from './auth/session-check';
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

/** Contexto de serviço da requisição atual: usuário da sessão, Família ativa, banco e hoje (America/Sao_Paulo). */
export async function getServiceCtx(): Promise<ServiceCtx> {
  const user = await requireCurrentUser();
  assertActiveHousehold(user);
  return { db: getDb(), userId: user.id, householdId: user.householdId, today: today() };
}
