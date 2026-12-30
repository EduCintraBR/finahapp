import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, households, invites, memberships } from '@/db/central-schema';
import { type TitularInviteFacts, titularInviteState } from '../titular-invites';
import {
  confirmEnrollment,
  type Enrollment,
  mfaColumns,
  type MfaDeps,
  type MfaKeys,
  startEnrollment,
  verifyActiveFactor,
} from './mfa';
import type { Subject } from './signup-ticket';
import { seal } from './secret-box';
import { generateTotpSecret } from './totp';
import { getDummyHash, verifyPassword } from './password';
import type { LoginRateLimiter } from './rate-limit';

export const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().min(1).max(160),
  password: z.string().min(1).max(200),
});

const codeSchema = z.string().trim().min(6).max(20);

export type AuthenticatedUser = { id: string; name: string; email: string; sessionVersion: number };

type Denied = { ok: false; reason: 'invalid' } | { ok: false; reason: 'rate_limited'; retryAfterMs: number };

/**
 * Conta que ainda não pode entrar (EDU-104), só com a senha certa: `verify` = falta ligar o 2FA; `preparing` = 2FA
 * conferido e Família ainda não pronta.
 */
export type AuthenticateResult =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; reason: 'no_session'; next: 'verify' }
  | { ok: false; reason: 'no_session'; next: 'preparing'; subject: Subject }
  | Denied;

/**
 * Resultado da 1ª etapa (senha): pedir o código, cadastrar o autenticador (1º login com 2FA) ou, na conta criada por
 * convite e ainda sem Família, ligar o 2FA (`verify`).
 */
export type BeginLoginResult =
  | { ok: true; step: 'code' }
  | { ok: true; step: 'verify'; subject: Subject; replaced: boolean }
  | { ok: true; step: 'enroll'; enrollment: Enrollment }
  | Denied;

type LoginInput = { email: unknown; password: unknown; ip: string };

type LoginRow = {
  status: (typeof accounts.$inferSelect)['status'];
  totpEnabledAt: Date | null;
  leftAt: Date | null;
  householdStatus: (typeof households.$inferSelect)['status'] | null;
  invite: Omit<TitularInviteFacts, 'mfaEnabled' | 'householdStatus'> | null;
  now: Date;
};

/** Até onde a conta pode ir com os dois fatores certos. `null` = recusada como senha errada. */
function loginTarget(user: LoginRow): 'session' | 'verify' | 'preparing' | null {
  if (user.status !== 'active' || user.leftAt) return null;
  if (user.householdStatus) return user.householdStatus === 'provisioning' ? 'preparing' : 'session';
  if (!user.invite) return null;
  const invite = titularInviteState(
    { ...user.invite, mfaEnabled: user.totpEnabledAt !== null, householdStatus: null },
    user.now,
  );
  if (invite.state === 'awaiting_household') return 'preparing';
  return invite.state === 'awaiting_mfa' && user.now < invite.deadline ? 'verify' : null;
}

async function checkPassword(db: AnyCentralDB, limiter: LoginRateLimiter, input: LoginInput) {
  const parsed = credentialsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid' } as const;
  const { email, password } = parsed.data;

  const gate = limiter.check(input.ip, email);
  if (!gate.allowed) return { ok: false, reason: 'rate_limited', retryAfterMs: gate.retryAfterMs } as const;

  const [user] = await db
    .select({
      ...mfaColumns,
      name: accounts.name,
      passwordHash: accounts.passwordHash,
      sessionVersion: accounts.sessionVersion,
      status: accounts.status,
      leftAt: memberships.leftAt,
      householdStatus: households.status,
      invite: {
        usedAt: invites.usedAt,
        usedByAccountId: invites.usedByAccountId,
        revokedAt: invites.revokedAt,
        expiresAt: invites.expiresAt,
        signupDeletedAt: invites.signupDeletedAt,
      },
      now: sql`clock_timestamp()`.mapWith(accounts.createdAt),
    })
    .from(accounts)
    // Sem filtro de `left_at`: quem já saiu de uma Família não é conta nova.
    .leftJoin(memberships, eq(memberships.accountId, accounts.id))
    .leftJoin(households, eq(households.id, memberships.householdId))
    .leftJoin(invites, and(eq(invites.usedByAccountId, accounts.id), eq(invites.kind, 'titular')))
    .where(eq(accounts.email, email));

  // Sempre roda o argon2, mesmo sem usuário ou conta bloqueada, para dar mesma resposta e mesmo tempo (B6).
  const valid = await verifyPassword(user?.passwordHash ?? (await getDummyHash()), password);
  const target = user ? loginTarget(user) : null;
  if (!user || !valid || !target) {
    limiter.recordFailure(input.ip, email);
    return { ok: false, reason: 'invalid' } as const;
  }
  return { ok: true, user, email, target } as const;
}

/** 1ª etapa do login: confere a senha e diz o que vem depois. Não cria sessão. */
export async function beginLogin(
  db: AnyCentralDB,
  limiter: LoginRateLimiter,
  input: LoginInput,
  keys: MfaKeys,
): Promise<BeginLoginResult> {
  const r = await checkPassword(db, limiter, input);
  if (!r.ok) return r;
  if (r.target === 'verify') {
    const { id, sessionVersion, totpPendingSecret } = r.user;
    const [subject] = await db
      .update(accounts)
      // A versão sobe junto: tíquete de verificação anterior não lê nem confirma a chave nova.
      .set({
        totpPendingSecret: seal(generateTotpSecret(), keys.key),
        sessionVersion: sql`session_version + 1`,
      })
      .where(
        and(
          eq(accounts.id, id),
          eq(accounts.status, 'active'),
          eq(accounts.sessionVersion, sessionVersion),
          sql`totp_enabled_at is null and not exists(select 1 from memberships where account_id=${id})
        and exists(select 1 from invites where used_by_account_id=${id} and kind='titular'
          and used_at + interval '72 hours' > clock_timestamp())`,
        ),
      )
      .returning({ id: accounts.id, sessionVersion: accounts.sessionVersion });
    if (!subject) return { ok: false, reason: 'invalid' };
    return { ok: true, step: 'verify', subject, replaced: !!totpPendingSecret };
  }
  if (r.target === 'preparing' && !r.user.totpEnabledAt) return { ok: false, reason: 'invalid' };
  if (r.user.totpEnabledAt) return { ok: true, step: 'code' };
  return { ok: true, step: 'enroll', enrollment: await startEnrollment(db, r.user, keys, true) };
}

/**
 * Login completo (o `authorize` do Auth.js): senha + 2º fator. Sem autenticador ativo, o código confirma o
 * autenticador pendente (cadastro). Erro de código conta como tentativa falha no limite de login.
 * Conta sem Família pronta nunca recebe usuário aqui, e a que falta ligar o 2FA não o liga por este caminho.
 */
export async function authenticate(
  db: AnyCentralDB,
  limiter: LoginRateLimiter,
  input: LoginInput & { code: unknown },
  deps: MfaDeps,
): Promise<AuthenticateResult> {
  const r = await checkPassword(db, limiter, input);
  if (!r.ok) return r;
  if (r.target === 'verify') return { ok: false, reason: 'no_session', next: 'verify' };
  if (r.target === 'preparing' && !r.user.totpEnabledAt) return { ok: false, reason: 'invalid' };
  const code = codeSchema.safeParse(input.code);
  const passed =
    code.success &&
    (r.user.totpEnabledAt
      ? await verifyActiveFactor(db, r.user, code.data, deps)
      : await confirmEnrollment(db, r.user, code.data, deps));
  if (!passed) {
    limiter.recordFailure(input.ip, r.email);
    return { ok: false, reason: 'invalid' };
  }
  limiter.recordSuccess(r.email);
  if (r.target === 'preparing')
    return {
      ok: false,
      reason: 'no_session',
      next: 'preparing',
      subject: { id: r.user.id, sessionVersion: r.user.sessionVersion },
    };
  const { id, name, email, sessionVersion } = r.user;
  return { ok: true, user: { id, name, email, sessionVersion } };
}

/**
 * IP do cliente. Atrás do nginx, X-Real-IP é o $remote_addr (o cliente não consegue forjar); sem proxy, o
 * último item do X-Forwarded-For (o primeiro é o que o cliente mandou e serve para burlar o limite).
 */
export function clientIp(headers: Headers): string {
  const real = headers.get('x-real-ip')?.trim();
  if (real) return real;
  const forwarded = headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
  return forwarded || 'unknown';
}
