/**
 * Aceite do convite de titular (EDU-104): cria a conta e usa o convite na mesma transação do central. A conta nasce sem
 * 2FA e sem Família. Todo convite que não serve, e o e-mail já cadastrado, dão a mesma recusa.
 */
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, invites } from '@/db/central-schema';
import { hashInviteToken, lockVacancies, parseInviteToken } from '../titular-invites';
import { recordAccountAudit } from './account-audit';
import { MIN_PASSWORD_LENGTH } from './account-security';
import { isCommonPassword } from './common-passwords';
import { seal } from './secret-box';
import { generateTotpSecret } from './totp';
import { hashPassword } from './password';
import type { LoginRateLimiter } from './rate-limit';

export const acceptInviteSchema = z
  .object({
    token: z.string().trim().min(1),
    name: z.string().trim().min(1).max(80),
    email: z.string().trim().toLowerCase().max(160).pipe(z.email()),
    password: z
      .string()
      .min(MIN_PASSWORD_LENGTH, {
        error: `A senha precisa de pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`,
      })
      .max(200, { error: 'Senha longa demais.' })
      .refine((v) => !isCommonPassword(v), {
        error: 'Essa senha é muito comum. Escolha outra, como uma frase longa.',
      }),
    passwordRepeat: z.string(),
  })
  .refine((v) => v.password === v.passwordRepeat, {
    error: 'As duas senhas não são iguais.',
    path: ['passwordRepeat'],
    // Compara mesmo com outro campo errado: a pessoa vê tudo de uma vez.
    when: ({ value }) => {
      const v = value as Record<string, unknown>;
      return typeof v.password === 'string' && typeof v.passwordRepeat === 'string';
    },
  });

export type AcceptInviteField = 'token' | 'name' | 'email' | 'password' | 'passwordRepeat';

/** Campos com uma mensagem só, qualquer que seja o motivo. */
const FIELD_MESSAGES: Partial<Record<AcceptInviteField, string>> = {
  token: 'Cole o link ou o código do convite.',
  name: 'Informe o seu nome.',
  email: 'Informe um e-mail válido.',
};

export type AcceptInviteResult =
  | { ok: true; accountId: string; sessionVersion: number }
  | { ok: false; reason: 'rate_limited' | 'refused' }
  | { ok: false; reason: 'fields'; fields: Partial<Record<AcceptInviteField, string>> };

class InviteUnavailable extends Error {}

const openTitularInvite = (tokenHash: string) =>
  and(
    eq(invites.tokenHash, tokenHash),
    eq(invites.kind, 'titular'),
    isNull(invites.usedAt),
    isNull(invites.revokedAt),
    // `now()` é o começo da transação: o convite pode vencer enquanto ela espera a trava das vagas.
    gt(invites.expiresAt, sql`clock_timestamp()`),
  );

function fieldErrors(error: z.ZodError): Partial<Record<AcceptInviteField, string>> {
  const fields: Partial<Record<AcceptInviteField, string>> = {};
  for (const issue of error.issues) {
    const field = issue.path[0] as AcceptInviteField;
    fields[field] ??= FIELD_MESSAGES[field] ?? issue.message;
  }
  return fields;
}

function isEmailTaken(err: unknown): boolean {
  const cause = (err as { cause?: { code?: unknown; constraint_name?: unknown; constraint?: unknown } })
    ?.cause;
  // `constraint_name` no postgres.js (produção), `constraint` no PGlite (testes).
  return cause?.code === '23505' && (cause.constraint_name ?? cause.constraint) === 'accounts_email_unique';
}

/** Ordem: limite de tentativas, validação, banco. Erro inesperado sobe para quem chama registrar sem dado pessoal. */
export async function acceptInvite(
  db: AnyCentralDB,
  limiter: LoginRateLimiter,
  input: Record<AcceptInviteField, unknown> & { ip: string },
  key: Buffer,
): Promise<AcceptInviteResult> {
  const token = typeof input.token === 'string' ? parseInviteToken(input.token) : null;
  const tokenHash = token && hashInviteToken(token);
  const limitKey = tokenHash ?? input.ip;
  if (!limiter.check(input.ip, limitKey).allowed) return { ok: false, reason: 'rate_limited' };

  const parsed = acceptInviteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'fields', fields: fieldErrors(parsed.error) };
  const { name, email, password } = parsed.data;

  const refuse = () => {
    limiter.recordFailure(input.ip, limitKey);
    return { ok: false, reason: 'refused' } as const;
  };
  if (!tokenHash) return refuse();

  // Antes do argon2 e da trava: token errado não gasta processador nem segura a fila de ninguém.
  const [open] = await db.select({ id: invites.id }).from(invites).where(openTitularInvite(tokenHash));
  if (!open) return refuse();
  const passwordHash = await hashPassword(password);

  try {
    const created = await db.transaction(async (tx) => {
      await lockVacancies(tx);
      const [account] = await tx
        .insert(accounts)
        .values({ name, email, passwordHash, totpPendingSecret: seal(generateTotpSecret(), key) })
        .returning({ id: accounts.id, sessionVersion: accounts.sessionVersion });
      const used = await tx
        .update(invites)
        .set({ usedAt: sql`now()`, usedByAccountId: account!.id })
        .where(openTitularInvite(tokenHash))
        .returning({ id: invites.id });
      if (used.length !== 1) throw new InviteUnavailable();
      await recordAccountAudit(tx, {
        accountId: account!.id,
        action: 'INSERT',
        after: { signup: 'invite_accepted' },
      });
      return account!;
    });
    limiter.recordSuccess(limitKey);
    return { ok: true, accountId: created.id, sessionVersion: created.sessionVersion };
  } catch (err) {
    if (err instanceof InviteUnavailable || isEmailTaken(err)) return refuse();
    throw err;
  }
}
