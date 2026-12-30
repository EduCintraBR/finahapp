import { auth } from '@/auth';
import { getCentralDb } from '@/db/central-client';
import { getHouseholdDb } from '@/db/household-db';
import { today } from '@/domain/dates';
import type { People } from '@/domain/people';
import { validSession, type ValidSession } from './auth/session-check';
import { type ServiceCtx, UserError } from './context';
import { loadPeople } from './people';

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
  const db = await getHouseholdDb(user);
  let people: Promise<People> | undefined;
  return {
    db,
    userId: user.id,
    householdId: user.householdId,
    today: today(),
    // EDU-107: a Família vem do vínculo da sessão (acima), nunca da URL nem do formulário
    people: (tx) => (people ??= loadPeople(getCentralDb(), tx ?? db, user.householdId)),
  };
}

/** Pessoas da Família da requisição (páginas). Erro ao ler vira erro de tela: nunca assumir 1 pessoa. */
export function getPeople(ctx: ServiceCtx): Promise<People> {
  if (!ctx.people) throw new Error('Contexto sem pessoas da Família.');
  return ctx.people();
}
