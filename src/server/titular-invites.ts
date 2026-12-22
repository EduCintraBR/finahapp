/**
 * Convite de titular (EDU-104): formato do token, situação do convite e trava das vagas. Regra única para o aceite,
 * o login e, depois, o painel e a criação da Família.
 */
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { CentralTx } from '@/db/central-client';
import type { HouseholdStatus } from './auth/session-check';

/** Prazo para ligar o 2FA depois de aceitar o convite. */
export const SIGNUP_MFA_DEADLINE_MS = 72 * 60 * 60 * 1000;

/**
 * Fim do prazo do "Guardei" (EDU-202) da conta `alias`: 72 h desde que o 2FA foi ligado ou desde a última troca dos
 * códigos pendentes, vale o mais recente. Texto SQL fixo, sem entrada de fora: a tela e a limpeza usam o mesmo.
 */
export const unsavedCodesDeadline = (alias: 'a' | 'accounts') =>
  `(greatest(${alias}.totp_enabled_at, (SELECT max(r.created_at) FROM account_audit r WHERE r.account_id = ${alias}.id` +
  ` AND r.after = '{"mfa":"recovery_codes_regenerated"}'::jsonb)) + interval '72 hours')`;

/** O mesmo prazo pronto para a tela, no formato da Tela 1 (`signup-verification.ts`), em America/Sao_Paulo. */
export const unsavedCodesPrazo = (alias: 'a' | 'accounts') =>
  `to_char(${unsavedCodesDeadline(alias)} at time zone 'America/Sao_Paulo', 'DD/MM/YYYY "às" HH24:MI')`;

/**
 * Par de int32 fixo ("fina", "vaga") da trava das vagas no central. Quem usa, cria ou libera vaga pega a trava antes de
 * qualquer trava de linha. Diferente de `HOUSEHOLD_MIGRATE_LOCK_KEY`.
 */
export const VACANCY_LOCK_KEY = [0x66696e61, 0x76616761] as const;

export async function lockVacancies(tx: CentralTx): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(${VACANCY_LOCK_KEY[0]}::int4, ${VACANCY_LOCK_KEY[1]}::int4)`,
  );
}

/** O banco só guarda o hash; o token existe só no link entregue à pessoa. */
export const hashInviteToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function newInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashInviteToken(token) };
}

/** Aceita o código puro ou o link colado (`…/convite#<token>`). Token fora do `#` não vale. */
export function parseInviteToken(pasted: string): string | null {
  const token = pasted.trim().split('#').at(-1)!.trim();
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export type TitularInviteFacts = {
  usedAt: Date | null;
  usedByAccountId: string | null;
  revokedAt: Date | null;
  expiresAt: Date;
  signupDeletedAt: Date | null;
  /** Conta criada pelo convite. */
  mfaEnabled: boolean;
  /** Situação da Família do vínculo da conta, mesmo encerrado; `null` = nenhuma linha em `memberships`. */
  householdStatus: HouseholdStatus | null;
};

export type TitularInviteState =
  | { state: 'open' | 'expired' | 'revoked' }
  /** Conta criada, falta o 2FA. Continua assim depois do prazo, até a limpeza. */
  | { state: 'awaiting_mfa'; deadline: Date }
  | { state: 'awaiting_household' | 'with_household' }
  /** Histórico: a conta ou a Família não existe mais. */
  | { state: 'used' | 'signup_deleted' };

/** Vale a primeira regra que servir. `now` é o relógio do banco. */
export function titularInviteState(invite: TitularInviteFacts, now: Date): TitularInviteState {
  if (invite.signupDeletedAt) return { state: 'signup_deleted' };
  if (invite.usedAt) {
    if (!invite.usedByAccountId) return { state: 'used' };
    if (invite.householdStatus === null) {
      return invite.mfaEnabled
        ? { state: 'awaiting_household' }
        : { state: 'awaiting_mfa', deadline: new Date(invite.usedAt.getTime() + SIGNUP_MFA_DEADLINE_MS) };
    }
    if (invite.householdStatus === 'provisioning') return { state: 'awaiting_household' };
    if (
      invite.householdStatus === 'active' ||
      invite.householdStatus === 'blocked' ||
      invite.householdStatus === 'deleting'
    ) {
      return { state: 'with_household' };
    }
    return { state: 'used' };
  }
  if (invite.revokedAt) return { state: 'revoked' };
  return { state: invite.expiresAt <= now ? 'expired' : 'open' };
}
