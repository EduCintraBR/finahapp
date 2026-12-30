/**
 * Aceitação do fluxo da EDU-105 em PGlite (C1, C2, C6, C8, C15, C19, C20, C22/T3, C23/T4, C26, C27, C28, C31).
 * Usa bancos PGlite reais (central e Família) com dados fictícios.
 */
import { randomBytes } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyCentralDB } from '@/db/central-client';
import {
  accountAudit,
  accounts,
  adminUsers,
  households,
  invites,
  memberships,
  provisionRetries,
} from '@/db/central-schema';
import { getPrimaryAccount } from '@/db/queries/accounts';
import { auditLog, bankAccounts, users } from '@/db/schema';
import { acceptInvite } from '@/server/auth/accept-invite';
import { authenticate, beginLogin } from '@/server/auth/authenticate';
import { confirmEnrollment, loadMfaState, startEnrollment, verifyActiveFactor } from '@/server/auth/mfa';
import { CENTRAL_LOGIN_PASSWORD_MARKER, hashPassword } from '@/server/auth/password';
import {
  exchangeTicket,
  preparation,
  codeSetId,
  renewPendingRecoveryCodes,
  saveRecoveryCodes,
} from '@/server/auth/preparation';
import { LoginRateLimiter } from '@/server/auth/rate-limit';
import { deriveKeys } from '@/server/auth/secret-box';
import { validSession } from '@/server/auth/session-check';
import { parseTicket, signTicket, type Ticket } from '@/server/auth/signup-ticket';
import { confirmSignup, verificationData } from '@/server/auth/signup-verification';
import { totpCode, totpStep } from '@/server/auth/totp';
import { newInviteToken } from '@/server/titular-invites';
import { freshCentralDb, freshDb, TEST_HOUSEHOLD_ID } from './helpers';

type CapturedProvider = {
  id?: string;
  authorize?: (creds: Record<string, unknown>, req: Request) => Promise<unknown>;
};

const authTestState = vi.hoisted(() => ({
  centralDb: null as AnyCentralDB | null,
  cookieMap: new Map<string, string>(),
  capturedProviders: [] as CapturedProvider[],
}));

vi.mock('next-auth', () => {
  class AuthError extends Error {}
  class CredentialsSignin extends AuthError {}
  return {
    AuthError,
    CredentialsSignin,
    default: (config: { providers: CapturedProvider[] }) => {
      authTestState.capturedProviders = config.providers;
      return { handlers: {}, auth: () => null, signIn: () => null, signOut: () => null };
    },
  };
});

vi.mock('next-auth/providers/credentials', () => ({
  default: (opts: CapturedProvider) => opts,
}));

vi.mock('@/db/central-client', () => ({
  getCentralDb: () => {
    if (!authTestState.centralDb) throw new Error('centralDb não inicializado no teste');
    return authTestState.centralDb;
  },
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-real-ip': '127.0.0.1' }),
  cookies: async () => ({
    get: (name: string) => {
      const value = authTestState.cookieMap.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    set: (name: string, value: string, opts?: { maxAge?: number }) => {
      if (opts?.maxAge === 0) authTestState.cookieMap.delete(name);
      else authTestState.cookieMap.set(name, value);
    },
  }),
}));

import '@/auth';

const AUTH_SECRET = randomBytes(32).toString('hex');
const keys = deriveKeys(AUTH_SECRET);
const PASSWORD = 'tres castanhas verdes';
const T0 = 1_800_000_000_000;
const codeAt = (secret: string, nowMs: number) => totpCode(secret, totpStep(nowMs));

let pg: PGlite;
let db: AnyCentralDB;
let seq = 0;

async function createAcceptedAccount(usedAgoHours = 1) {
  const { token, tokenHash } = newInviteToken();
  await db.insert(invites).values({
    tokenHash,
    kind: 'titular',
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const email = `titular${++seq}@example.com`;
  const accepted = await acceptInvite(
    db,
    new LoginRateLimiter(),
    {
      token,
      name: 'Titular Fictício',
      email,
      password: PASSWORD,
      passwordRepeat: PASSWORD,
      ip: '127.0.0.1',
    },
    keys.key,
  );
  if (!accepted.ok) throw new Error('aceite deveria passar');
  if (usedAgoHours !== 0) {
    await db
      .update(invites)
      .set({ usedAt: sql`clock_timestamp() - (${usedAgoHours} || ' hours')::interval` })
      .where(eq(invites.usedByAccountId, accepted.accountId));
  }
  const ticket = parseTicket(
    'verify',
    signTicket('verify', { id: accepted.accountId, sessionVersion: accepted.sessionVersion }, T0),
    T0,
  )!;
  return { id: accepted.accountId, email, sessionVersion: accepted.sessionVersion, ticket };
}

async function confirmAccountMfa(account: { id: string; ticket: Ticket }, nowMs = T0) {
  const limiter = new LoginRateLimiter();
  const data = await verificationData(db, account.ticket, limiter, '127.0.0.1', keys.key, nowMs);
  if (data.situacao !== 'ok') throw new Error(`esperava ok, veio ${data.situacao}`);
  const confirmed = await confirmSignup(
    db,
    account.ticket,
    limiter,
    '127.0.0.1',
    keys,
    codeAt(data.secret, nowMs),
    nowMs,
  );
  if (confirmed.situacao !== 'ok') throw new Error(`confirmação falhou: ${confirmed.situacao}`);
  const prepareTicket = parseTicket('prepare', signTicket('prepare', confirmed.subject, nowMs), nowMs)!;
  // "Guardei" na tela dos códigos.
  if (!(await saveRecoveryCodes(db, prepareTicket, confirmed.conjunto, nowMs)))
    throw new Error('Guardei deveria gravar');
  return { secret: data.secret, confirmed, prepareTicket };
}

const saoPaulo = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Prazo esperado do "Guardei" (EDU-202), contado em JS: 72 h do 2FA ou da última troca, vale o mais recente. */
async function expectedPrazo(accountId: string) {
  const [row] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  const audits = await db.select().from(accountAudit).where(eq(accountAudit.accountId, accountId));
  const starts = audits
    .filter((a) => JSON.stringify(a.after) === '{"mfa":"recovery_codes_regenerated"}')
    .map((a) => a.createdAt.getTime());
  return saoPauloText(new Date(Math.max(row!.totpEnabledAt!.getTime(), ...starts) + 72 * 60 * MIN));
}

function saoPauloText(at: Date) {
  const p = Object.fromEntries(saoPaulo.formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} às ${p.hour}:${p.minute}`;
}

/** Relógio que devolve `before` na 1ª leitura e `after` nas seguintes (espera numa trava). */
function steppingClock(before: number, after: number) {
  let calls = 0;
  return () => (calls++ === 0 ? before : after);
}
const MIN = 60_000;

beforeEach(async () => {
  vi.stubEnv('AUTH_SECRET', AUTH_SECRET);
  vi.stubEnv('AUTH_URL', 'https://app.example');
  ({ pg, db } = await freshCentralDb());
  authTestState.centralDb = db;
  authTestState.cookieMap.clear();
});

afterEach(async () => {
  authTestState.centralDb = null;
  vi.unstubAllEnvs();
  await pg.close();
});

describe('C1, C2, C26 e C31 · confirmação do 2FA na Tela 1', () => {
  it('C1 e C26 · liga 2FA, grava 10 hashes, soma 1 na versão e devolve códigos uma vez só; código errado gasta o limitador do login', async () => {
    const acc = await createAcceptedAccount(1);
    const limiter = new LoginRateLimiter();
    const firstLoad = await verificationData(db, acc.ticket, limiter, '10.0.0.1', keys.key, T0);
    const secondLoad = await verificationData(db, acc.ticket, limiter, '10.0.0.1', keys.key, T0);
    expect(firstLoad.situacao).toBe('ok');
    if (firstLoad.situacao !== 'ok' || secondLoad.situacao !== 'ok') return;
    // Recarregar a Tela 1 mostra a mesma chave e prazo formatado em São Paulo.
    expect(secondLoad.secret).toBe(firstLoad.secret);
    expect(firstLoad.prazo).toMatch(/^\d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}$/);

    // 4 códigos errados gastam o limitador da conta (mesmo do login); na 5ª falha trava o login também.
    for (let i = 0; i < 5; i++) {
      expect(await confirmSignup(db, acc.ticket, limiter, '10.0.0.1', keys, '000000', T0)).toEqual({
        situacao: 'codigo-invalido',
      });
    }
    expect(
      await confirmSignup(db, acc.ticket, limiter, '10.0.0.1', keys, codeAt(firstLoad.secret, T0), T0),
    ).toEqual({
      situacao: 'muitas-tentativas',
    });
    expect(
      await beginLogin(db, limiter, { email: acc.email, password: PASSWORD, ip: '10.0.0.2' }, keys),
    ).toMatchObject({ ok: false, reason: 'rate_limited' });

    // Com limitador livre, confirma e soma 1 em session_version.
    const freshLimiter = new LoginRateLimiter();
    const ok = await confirmSignup(
      db,
      acc.ticket,
      freshLimiter,
      '10.0.0.1',
      keys,
      codeAt(firstLoad.secret, T0),
      T0,
    );
    expect(ok.situacao).toBe('ok');
    if (ok.situacao !== 'ok') return;
    expect(ok.recoveryCodes).toHaveLength(10);
    expect(ok.subject).toEqual({ id: acc.id, sessionVersion: 2 });

    const [row] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(row!.totpSecret).toMatch(/^v1:/);
    expect(row!.totpPendingSecret).toBeNull();
    expect(row!.totpEnabledAt).not.toBeNull();
    // Os códigos ficam pendentes até o "Guardei".
    expect(row!.pendingRecoveryCodeHashes).toHaveLength(10);
    expect(row!.recoveryCodeHashes).toEqual([]);
    expect(row!.sessionVersion).toBe(2);
    // Prazo do "Guardei" vem do banco, já no formato da tela (EDU-202).
    expect(ok.prazo).toMatch(/^\d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}$/);
    expect(ok.prazo).toBe(await expectedPrazo(acc.id));

    const audits = await db.select().from(accountAudit).where(eq(accountAudit.accountId, acc.id));
    expect(audits.map((a) => a.after)).toContainEqual({ mfa: 'enabled' });

    // Reapresentar o mesmo tíquete depois da confirmação é recusado e nunca devolve códigos.
    const replay = await confirmSignup(
      db,
      acc.ticket,
      freshLimiter,
      '10.0.0.1',
      keys,
      codeAt(firstLoad.secret, T0 + 60_000),
      T0 + 60_000,
    );
    expect(replay).toEqual({ situacao: 'etapa-expirada' });
    expect('recoveryCodes' in replay).toBe(false);
  });

  it('C2 · confirmação depois das 72 h é recusada mesmo com código certo', async () => {
    const acc = await createAcceptedAccount(73);
    const [row] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(row!.totpPendingSecret).not.toBeNull();
    const res = await confirmSignup(db, acc.ticket, new LoginRateLimiter(), '10.0.0.1', keys, '123456', T0);
    expect(res).toEqual({ situacao: 'cadastro-vencido' });
    const [after] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(after!.totpEnabledAt).toBeNull();
    expect(after!.sessionVersion).toBe(1);
  });

  it('C31 · as sete linhas da tabela 5.1 e a ordem entre elas; só ok leva dado', async () => {
    const acc = await createAcceptedAccount(1);
    const limiter = new LoginRateLimiter();

    // 1. Tíquete vencido ou de outra finalidade -> etapa-expirada (mesmo com limitador cheio).
    for (let i = 0; i < 20; i++) limiter.recordFailure('10.0.0.9', `x${i}@example.com`);
    const expiredTicket: Ticket = { ...acc.ticket, expires: T0 - 1 };
    const wrongPurpose: Ticket = { ...acc.ticket, purpose: 'prepare' };
    expect(await confirmSignup(db, expiredTicket, limiter, '10.0.0.9', keys, '000000', T0)).toEqual({
      situacao: 'etapa-expirada',
    });
    expect(await confirmSignup(db, wrongPurpose, limiter, '10.0.0.9', keys, '000000', T0)).toEqual({
      situacao: 'etapa-expirada',
    });

    // 2. Limitador cheio para IP -> muitas-tentativas (mesmo para conta apagada).
    const ghostTicket: Ticket = {
      purpose: 'verify',
      id: '00000000-0000-4000-8000-000000009999',
      sessionVersion: 1,
      expires: T0 + 1_800_000,
    };
    expect(await confirmSignup(db, ghostTicket, limiter, '10.0.0.9', keys, '000000', T0)).toEqual({
      situacao: 'muitas-tentativas',
    });

    // 3. Conta apagada pela limpeza com tíquete válido -> cadastro-vencido (sem outros dados).
    const deletedRes = await confirmSignup(
      db,
      ghostTicket,
      new LoginRateLimiter(),
      '10.0.0.2',
      keys,
      '000000',
      T0,
    );
    expect(deletedRes).toEqual({ situacao: 'cadastro-vencido' });
    expect(Object.keys(deletedRes)).toEqual(['situacao']);

    // 4. Conta bloqueada, versão diferente ou com vínculo -> etapa-expirada (mesmo após 72 h).
    const lateAcc = await createAcceptedAccount(80);
    await db.update(accounts).set({ status: 'blocked' }).where(eq(accounts.id, lateAcc.id));
    expect(
      await confirmSignup(db, lateAcc.ticket, new LoginRateLimiter(), '10.0.0.3', keys, '000000', T0),
    ).toEqual({
      situacao: 'etapa-expirada',
    });
    await db.update(accounts).set({ status: 'active', sessionVersion: 2 }).where(eq(accounts.id, lateAcc.id));
    expect(
      await confirmSignup(db, lateAcc.ticket, new LoginRateLimiter(), '10.0.0.3', keys, '000000', T0),
    ).toEqual({
      situacao: 'etapa-expirada',
    });
    await db.update(accounts).set({ sessionVersion: 1 }).where(eq(accounts.id, lateAcc.id));
    const [h] = await db
      .insert(households)
      .values({ status: 'provisioning' })
      .returning({ id: households.id });
    await db.insert(memberships).values({ accountId: lateAcc.id, householdId: h!.id, role: 'titular' });
    expect(
      await confirmSignup(db, lateAcc.ticket, new LoginRateLimiter(), '10.0.0.3', keys, '000000', T0),
    ).toEqual({
      situacao: 'etapa-expirada',
    });

    // 5. Prazo vencido antes da limpeza -> cadastro-vencido.
    const lateOnly = await createAcceptedAccount(73);
    const res5 = await confirmSignup(
      db,
      lateOnly.ticket,
      new LoginRateLimiter(),
      '10.0.0.4',
      keys,
      '000000',
      T0,
    );
    expect(res5).toEqual({ situacao: 'cadastro-vencido' });

    // 6. Código inválido -> codigo-invalido.
    const res6 = await confirmSignup(db, acc.ticket, new LoginRateLimiter(), '10.0.0.5', keys, '000000', T0);
    expect(res6).toEqual({ situacao: 'codigo-invalido' });

    // 7. Código certo -> ok com 10 códigos.
    const loaded = await verificationData(db, acc.ticket, new LoginRateLimiter(), '10.0.0.5', keys.key, T0);
    if (loaded.situacao !== 'ok') throw new Error('esperava ok');
    const res7 = await confirmSignup(
      db,
      acc.ticket,
      new LoginRateLimiter(),
      '10.0.0.5',
      keys,
      codeAt(loaded.secret, T0),
      T0,
    );
    expect(res7.situacao).toBe('ok');
    if (res7.situacao === 'ok') expect(res7.recoveryCodes).toHaveLength(10);
  });
});

describe('C8, C19, C20, C22 (T3), C23 (T4) e C27 · preparo e troca por sessão', () => {
  it('C27 · as sete linhas da tabela 4.4, ordem, limites de 2 min, 10 min, 3/dia e pedido do painel', async () => {
    const acc = await createAcceptedAccount(1);
    const { prepareTicket } = await confirmAccountMfa(acc, T0);

    // Sem linha em households ainda (ex.: teto cheio): cai nas ordens 3 e 4.
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'preparando' });
    await db
      .update(accounts)
      .set({ totpEnabledAt: sql`clock_timestamp() - interval '3 minutes'` })
      .where(eq(accounts.id, acc.id));
    // O relógio conta desde o "Guardei" (recente): ainda preparando.
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'preparando' });
    await db
      .update(accountAudit)
      .set({ createdAt: sql`clock_timestamp() - interval '3 minutes'` })
      .where(eq(accountAudit.accountId, acc.id));
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'demorando' });

    // Cria Família em provisioning com falha gravada.
    const [h] = await db
      .insert(households)
      .values({ status: 'provisioning', provisionFailedAt: sql`clock_timestamp() - interval '15 minutes'` })
      .returning({ id: households.id });
    await db.insert(memberships).values({ accountId: acc.id, householdId: h!.id, role: 'titular' });

    // Ordem 7: falha gravada, sem pedido recente -> falhou.
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'falhou' });

    // Pedido do painel não gasta o limite da pessoa e reinicia a contagem de 2 min.
    const [admin] = await db
      .insert(adminUsers)
      .values({ email: 'painel@example.com', passwordHash: 'x' })
      .returning({ id: adminUsers.id });
    await db
      .insert(provisionRetries)
      .values({ householdId: h!.id, requestedByAdminId: admin!.id, createdAt: sql`clock_timestamp()` });
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'preparando' });

    // Nova falha depois do pedido do painel -> volta para falhou (não bloqueado por 10 min do painel).
    await db
      .update(households)
      .set({ provisionFailedAt: sql`clock_timestamp() + interval '1 second'` })
      .where(eq(households.id, h!.id));
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'falhou' });

    // Ordem 6: pedido da pessoa -> vira preparando; se falhar de novo em < 10 min -> aguarde (1..10).
    expect(await preparation(db, prepareTicket, true, T0)).toEqual({ situacao: 'preparando' });
    await db
      .update(households)
      .set({ provisionFailedAt: sql`clock_timestamp() + interval '2 seconds'` })
      .where(eq(households.id, h!.id));
    const wait = await preparation(db, prepareTicket, false, T0);
    expect(wait).toMatchObject({ situacao: 'aguarde' });
    if (wait && wait.situacao === 'aguarde') {
      expect(wait.minutos).toBeGreaterThanOrEqual(1);
      expect(wait.minutos).toBeLessThanOrEqual(10);
    }

    // Ordem 5: 3 pedidos da pessoa no dia de São Paulo -> limite-do-dia (tem precedência sobre aguarde).
    // Os dois extras ficam no início do dia de São Paulo: o teste não depende da hora em que roda.
    await db.insert(provisionRetries).values(
      [0, 1].map((s) => ({
        householdId: h!.id,
        requestedByAccountId: acc.id,
        createdAt: sql`least(clock_timestamp(), date_trunc('day', clock_timestamp() at time zone 'America/Sao_Paulo')
          at time zone 'America/Sao_Paulo' + (${s} || ' seconds')::interval)`,
      })),
    );
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'limite-do-dia' });
    // Tentar de novo com limite atingido não grava linha extra.
    expect(await preparation(db, prepareTicket, true, T0)).toEqual({ situacao: 'limite-do-dia' });
    const retries = await db.select().from(provisionRetries).where(eq(provisionRetries.householdId, h!.id));
    expect(retries.filter((r) => r.requestedByAdminId === null)).toHaveLength(3);

    // Ordem 2: Família ativa -> pronta.
    await db.update(households).set({ status: 'active' }).where(eq(households.id, h!.id));
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'pronta' });

    // Ordem 1: status fora de active/provisioning, vínculo encerrado, conta bloqueada ou sem 2FA -> null (401).
    for (const badStatus of ['blocked', 'deleting', 'deleted'] as const) {
      await db.update(households).set({ status: badStatus }).where(eq(households.id, h!.id));
      expect(await preparation(db, prepareTicket, false, T0), badStatus).toBeNull();
    }
    await db.update(households).set({ status: 'active' }).where(eq(households.id, h!.id));
    await db.update(memberships).set({ leftAt: new Date() }).where(eq(memberships.accountId, acc.id));
    expect(await preparation(db, prepareTicket, false, T0)).toBeNull();
  });

  it('C8, C19, C20, C22 e C23 (T4) · troca por sessão exige Família active, 2FA ligado, conta active e mesma versão', async () => {
    const acc = await createAcceptedAccount(1);
    const { secret, prepareTicket } = await confirmAccountMfa(acc, T0);
    const [h] = await db
      .insert(households)
      .values({ status: 'provisioning' })
      .returning({ id: households.id });
    await db.insert(memberships).values({ accountId: acc.id, householdId: h!.id, role: 'titular' });

    // C8: authenticate não cria sessão enquanto provisioning.
    const authProv = await authenticate(
      db,
      new LoginRateLimiter(),
      { email: acc.email, password: PASSWORD, code: codeAt(secret, T0 + 60_000), ip: '127.0.0.1' },
      { ...keys, nowMs: T0 + 60_000 },
    );
    expect(authProv).toEqual({
      ok: false,
      reason: 'no_session',
      next: 'preparing',
      subject: { id: acc.id, sessionVersion: 2 },
    });

    // C20: tíquete de finalidade trocada é recusado.
    expect(await preparation(db, { ...prepareTicket, purpose: 'verify' }, false, T0)).toBeNull();
    expect(await exchangeTicket(db, { ...prepareTicket, purpose: 'verify' }, T0)).toBeNull();

    // C22: Família provisioning não abre sessão e não gasta a versão do tíquete.
    expect(await exchangeTicket(db, prepareTicket, T0)).toBeNull();
    const [stillV2] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(stillV2!.sessionVersion).toBe(2);

    // Família active + C23/T4: conta bloqueada ou 2FA desligado -> recusado em ler, tentar e entrar.
    await db.update(households).set({ status: 'active' }).where(eq(households.id, h!.id));
    await db.update(accounts).set({ status: 'blocked' }).where(eq(accounts.id, acc.id));
    expect(await preparation(db, prepareTicket, false, T0)).toBeNull();
    expect(await exchangeTicket(db, prepareTicket, T0)).toBeNull();
    await db.update(accounts).set({ status: 'active', totpEnabledAt: null }).where(eq(accounts.id, acc.id));
    expect(await preparation(db, prepareTicket, false, T0)).toBeNull();
    expect(await preparation(db, prepareTicket, true, T0)).toBeNull();
    expect(await exchangeTicket(db, prepareTicket, T0)).toBeNull();

    // Restaura 2FA e troca o tíquete por sessão: soma 1 na versão e grava account_audit.
    await db
      .update(accounts)
      .set({ totpEnabledAt: new Date(T0) })
      .where(eq(accounts.id, acc.id));
    // C8: com Família active, authenticate também aceita.
    const authActive = await authenticate(
      db,
      new LoginRateLimiter(),
      { email: acc.email, password: PASSWORD, code: codeAt(secret, T0 + 120_000), ip: '127.0.0.1' },
      { ...keys, nowMs: T0 + 120_000 },
    );
    expect(authActive.ok).toBe(true);

    const user = await exchangeTicket(db, prepareTicket, T0);
    expect(user).toMatchObject({ id: acc.id, email: acc.email, sessionVersion: 3 });
    expect(await validSession(db, user!.id, user!.sessionVersion)).toMatchObject({
      id: acc.id,
      householdId: h!.id,
      householdStatus: 'active',
    });
    // C19: tíquete antigo não vale mais depois da troca (nem como sessão).
    expect(await exchangeTicket(db, prepareTicket, T0)).toBeNull();
    expect(await validSession(db, acc.id, prepareTicket.sessionVersion)).toBeNull();
    const audits = await db.select().from(accountAudit).where(eq(accountAudit.accountId, acc.id));
    expect(audits.map((a) => a.after)).toContainEqual({ signup: 'session_started' });
  });

  it('C22 / T3 · chamar direto a rota do provider preparo no Auth.js sem tíquete, com verify ou com provisioning nunca abre sessão', async () => {
    const acc = await createAcceptedAccount(1);
    const { confirmed } = await confirmAccountMfa(acc, T0);
    const [h] = await db
      .insert(households)
      .values({ status: 'provisioning' })
      .returning({ id: households.id });
    await db.insert(memberships).values({ accountId: acc.id, householdId: h!.id, role: 'titular' });

    const preparo = authTestState.capturedProviders.find((p) => p.id === 'preparo');
    expect(preparo?.authorize).toBeTypeOf('function');

    async function callProviderDirect(cookieValue?: string) {
      authTestState.cookieMap.clear();
      if (cookieValue !== undefined) authTestState.cookieMap.set('finah-prepare', cookieValue);
      const user = await preparo!.authorize!(
        {},
        new Request('https://app.example/api/auth/callback/preparo', { method: 'POST' }),
      );
      return user !== null;
    }

    // Sem tíquete
    expect(await callProviderDirect()).toBe(false);
    // Com tíquete da Tela 1
    expect(await callProviderDirect(signTicket('verify', confirmed.subject))).toBe(false);
    // Com tíquete certo mas Família ainda em provisioning
    expect(await callProviderDirect(signTicket('prepare', confirmed.subject))).toBe(false);
    // Quando a Família fica active, abre sessão exatamente uma vez
    await db.update(households).set({ status: 'active' }).where(eq(households.id, h!.id));
    const ticket = signTicket('prepare', confirmed.subject);
    expect(await callProviderDirect(ticket)).toBe(true);
    expect(await callProviderDirect(ticket)).toBe(false);
  });
});

describe('C28 · conta que já tem Família não sofre soma extra em session_version ao ligar ou trocar 2FA', () => {
  it('liga 2FA pelo /login e entra com sessão válida; trocar autenticador em Ajustes mantém a sessão', async () => {
    await db.insert(households).values({ id: TEST_HOUSEHOLD_ID, dbName: 'hh_existente01', status: 'active' });
    const [acc] = await db
      .insert(accounts)
      .values({
        email: 'familia@example.com',
        name: 'Pessoa Existente',
        passwordHash: await hashPassword(PASSWORD),
      })
      .returning({ id: accounts.id });
    await db
      .insert(memberships)
      .values({ accountId: acc!.id, householdId: TEST_HOUSEHOLD_ID, role: 'titular' });

    const begin = await beginLogin(
      db,
      new LoginRateLimiter(),
      { email: 'familia@example.com', password: PASSWORD, ip: '127.0.0.1' },
      keys,
    );
    expect(begin.ok && begin.step === 'enroll').toBe(true);
    if (!begin.ok || begin.step !== 'enroll') return;

    const logged = await authenticate(
      db,
      new LoginRateLimiter(),
      {
        email: 'familia@example.com',
        password: PASSWORD,
        code: codeAt(begin.enrollment.secret, T0),
        ip: '127.0.0.1',
      },
      { ...keys, nowMs: T0 },
    );
    expect(logged.ok).toBe(true);
    if (!logged.ok) return;
    expect(logged.user.sessionVersion).toBe(1);
    expect(await validSession(db, logged.user.id, logged.user.sessionVersion)).not.toBeNull();

    // Troca do autenticador em Ajustes mantém session_version e a sessão aberta.
    const nextEnroll = await startEnrollment(db, { id: acc!.id, email: 'familia@example.com' }, keys, false);
    const mfaState = await loadMfaState(db, acc!.id);
    expect(
      await confirmEnrollment(db, mfaState!, codeAt(nextEnroll.secret, T0 + 60_000), {
        ...keys,
        nowMs: T0 + 60_000,
      }),
    ).toBe(true);
    expect(await validSession(db, logged.user.id, logged.user.sessionVersion)).not.toBeNull();
  });
});

describe('C6 e C15 · semente da Família nova prepara a conta principal com CREATE, sem UPDATE', () => {
  it('getPrimaryAccount encontra a conta principal e audit_log só tem CREATE (sem balanceConfirmed)', async () => {
    const family = await freshDb();
    try {
      const userId = '00000000-0000-4000-8000-0000000000cc';
      await family.pg.exec(`
        WITH person AS (
          INSERT INTO users (id, name, email, password_hash)
          VALUES ('${userId}', 'Titular Novo', 'novo@example.com', '${CENTRAL_LOGIN_PASSWORD_MARKER}')
          ON CONFLICT (id) DO NOTHING RETURNING id
        )
        INSERT INTO audit_log (user_id, entity, entity_id, action)
        SELECT id, 'users', id, 'CREATE' FROM person;

        WITH bank AS (
          INSERT INTO bank_accounts (name, is_primary, opening_balance_cents, opening_balance_date)
          VALUES ('Conta principal', true, 0, (now() AT TIME ZONE 'America/Sao_Paulo')::date)
          ON CONFLICT DO NOTHING RETURNING id
        )
        INSERT INTO audit_log (user_id, entity, entity_id, action)
        SELECT '${userId}', 'bank_accounts', id, 'CREATE' FROM bank;
      `);

      const primary = await getPrimaryAccount(family.db);
      expect(primary).toMatchObject({ name: 'Conta principal', openingBalanceCents: 0 });
      const people = await family.db.select().from(users);
      expect(people).toHaveLength(1);
      expect(people[0]!.passwordHash).toBe(CENTRAL_LOGIN_PASSWORD_MARKER);
      expect(people[0]!.totpSecret).toBeNull();
      expect(people[0]!.recoveryCodeHashes).toEqual([]);

      const logs = await family.db.select().from(auditLog);
      expect(logs.map((l) => `${l.entity}:${l.action}`).sort()).toEqual([
        'bank_accounts:CREATE',
        'users:CREATE',
      ]);
      expect(logs.some((l) => l.action === 'UPDATE')).toBe(false);
      const bankRows = await family.db.select().from(bankAccounts);
      expect(bankRows).toHaveLength(1);
      expect(bankRows[0]!.isPrimary).toBe(true);
    } finally {
      await family.pg.close();
    }
  });
});

describe('ajustes locais · versão, hora depois da trava, Guardei e virada do dia', () => {
  it('P1 · retomar com senha troca a chave e invalida o tíquete anterior na leitura e na confirmação', async () => {
    const acc = await createAcceptedAccount(1);
    const limiter = new LoginRateLimiter();
    const old = await verificationData(db, acc.ticket, limiter, '10.0.0.1', keys.key, T0);
    expect(old.situacao).toBe('ok');

    const resumed = await beginLogin(
      db,
      limiter,
      { email: acc.email, password: PASSWORD, ip: '10.0.0.1' },
      keys,
    );
    expect(resumed).toMatchObject({ ok: true, step: 'verify', replaced: true });
    if (!resumed.ok || resumed.step !== 'verify') return;
    expect(resumed.subject).toEqual({ id: acc.id, sessionVersion: acc.sessionVersion + 1 });
    const fresh = parseTicket('verify', signTicket('verify', resumed.subject, T0), T0)!;
    const now = await verificationData(db, fresh, limiter, '10.0.0.1', keys.key, T0);
    expect(now.situacao).toBe('ok');
    if (now.situacao !== 'ok' || old.situacao !== 'ok') return;
    expect(now.secret).not.toBe(old.secret);

    // O tíquete anterior não lê a chave nova nem confirma com o código certo dela.
    expect(await verificationData(db, acc.ticket, limiter, '10.0.0.1', keys.key, T0)).toEqual({
      situacao: 'etapa-expirada',
    });
    expect(
      await confirmSignup(db, acc.ticket, limiter, '10.0.0.1', keys, codeAt(now.secret, T0), T0),
    ).toEqual({
      situacao: 'etapa-expirada',
    });
    const [still] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(still!.totpEnabledAt).toBeNull();

    // O tíquete novo confirma.
    const ok = await confirmSignup(db, fresh, limiter, '10.0.0.1', keys, codeAt(now.secret, T0), T0);
    expect(ok.situacao).toBe('ok');
  });

  it('B1 · confirmação do 2FA: tíquete que vence durante a espera da trava não grava', async () => {
    const acc = await createAcceptedAccount(1);
    const data = await verificationData(db, acc.ticket, new LoginRateLimiter(), '10.0.0.1', keys.key, T0);
    if (data.situacao !== 'ok') throw new Error('esperava ok');
    const late = T0 + 31 * MIN;
    const res = await confirmSignup(
      db,
      acc.ticket,
      new LoginRateLimiter(),
      '10.0.0.1',
      keys,
      codeAt(data.secret, late),
      steppingClock(T0, late),
    );
    expect(res).toEqual({ situacao: 'etapa-expirada' });
    const [row] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect([row!.totpEnabledAt, row!.sessionVersion]).toEqual([null, acc.sessionVersion]);
  });

  it('B1 · nova tentativa e troca por sessão: tíquete que vence durante a espera não grava nada', async () => {
    const acc = await createAcceptedAccount(1);
    const { prepareTicket } = await confirmAccountMfa(acc, T0);
    const [h] = await db
      .insert(households)
      .values({ status: 'provisioning', provisionFailedAt: sql`clock_timestamp() - interval '15 minutes'` })
      .returning({ id: households.id });
    await db.insert(memberships).values({ accountId: acc.id, householdId: h!.id, role: 'titular' });
    expect(await preparation(db, prepareTicket, false, T0)).toEqual({ situacao: 'falhou' });

    const late = T0 + 31 * MIN;
    expect(await preparation(db, prepareTicket, true, steppingClock(T0, late))).toBeNull();
    expect(await db.select().from(provisionRetries).where(eq(provisionRetries.householdId, h!.id))).toEqual(
      [],
    );

    await db.update(households).set({ status: 'active' }).where(eq(households.id, h!.id));
    const [before] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(await exchangeTicket(db, prepareTicket, steppingClock(T0, late))).toBeNull();
    const [after] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(after!.sessionVersion).toBe(before!.sessionVersion);

    // Com hora válida depois da trava, a mesma troca passa (o corte é a hora, não outra regra).
    expect(await exchangeTicket(db, prepareTicket, steppingClock(T0, T0 + MIN))).not.toBeNull();
  });

  it('Guardei · códigos pendentes até a marca; novos códigos só antes dela; repetir não muda nada', async () => {
    const acc = await createAcceptedAccount(1);
    const limiter = new LoginRateLimiter();
    const data = await verificationData(db, acc.ticket, limiter, '10.0.0.1', keys.key, T0);
    if (data.situacao !== 'ok') throw new Error('esperava ok');
    const confirmed = await confirmSignup(
      db,
      acc.ticket,
      limiter,
      '10.0.0.1',
      keys,
      codeAt(data.secret, T0),
      T0,
    );
    if (confirmed.situacao !== 'ok') throw new Error('esperava ok');
    const ticket = parseTicket('prepare', signTicket('prepare', confirmed.subject, T0), T0)!;

    expect(await preparation(db, ticket, false, T0)).toEqual({
      situacao: 'codigos-pendentes',
      conjunto: confirmed.conjunto,
      prazo: confirmed.prazo,
    });
    const [first] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(confirmed.conjunto).toBe(codeSetId(first!.pendingRecoveryCodeHashes));

    // Resposta perdida (ou outra aba): novos códigos trocam os pendentes.
    const renewed = await renewPendingRecoveryCodes(db, ticket, keys.recoveryKey, T0);
    expect(renewed!.codigos).toHaveLength(10);
    expect(renewed!.conjunto).not.toBe(confirmed.conjunto);
    expect(await preparation(db, ticket, false, T0)).toEqual({
      situacao: 'codigos-pendentes',
      conjunto: renewed!.conjunto,
      prazo: await expectedPrazo(acc.id),
    });
    const [second] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(second!.pendingRecoveryCodeHashes).toHaveLength(10);
    expect(second!.pendingRecoveryCodeHashes).not.toEqual(first!.pendingRecoveryCodeHashes);
    expect(second!.recoveryCodeHashes).toEqual([]);

    // Tíquete vencido durante a trava não grava a marca.
    expect(await saveRecoveryCodes(db, ticket, renewed!.conjunto, steppingClock(T0, T0 + 31 * MIN))).toBe(
      false,
    );

    // Antes do "Guardei", o login não aceita código de recuperação pendente.
    const pendingState = await loadMfaState(db, acc.id);
    expect(await verifyActiveFactor(db, pendingState!, renewed!.codigos[0]!, { ...keys, nowMs: T0 })).toBe(
      false,
    );

    // A aba velha guarda o conjunto que não vale mais: nada muda.
    expect(await saveRecoveryCodes(db, ticket, confirmed.conjunto, T0)).toBe(false);
    const [stale] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(stale!.recoveryCodeHashes).toEqual([]);

    expect(await saveRecoveryCodes(db, ticket, renewed!.conjunto, T0)).toBe(true);
    const [saved] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    expect(saved!.recoveryCodeHashes).toEqual(second!.pendingRecoveryCodeHashes);
    expect(saved!.pendingRecoveryCodeHashes).toEqual([]);
    const audits = await db.select().from(accountAudit).where(eq(accountAudit.accountId, acc.id));
    expect(audits.map((a) => a.after)).toContainEqual({ mfa: 'recovery_codes_saved' });
    // Depois dele, o mesmo código vale (uma vez) e os da aba velha não.
    const savedState = await loadMfaState(db, acc.id);
    expect(
      await verifyActiveFactor(db, savedState!, confirmed.recoveryCodes[0]!, { ...keys, nowMs: T0 }),
    ).toBe(false);
    expect(await verifyActiveFactor(db, savedState!, renewed!.codigos[0]!, { ...keys, nowMs: T0 })).toBe(
      true,
    );

    expect(await saveRecoveryCodes(db, ticket, renewed!.conjunto, T0)).toBe(false);
    expect(await renewPendingRecoveryCodes(db, ticket, keys.recoveryKey, T0)).toBeNull();
    const [same] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    // Só saiu o código usado no login acima.
    expect(same!.recoveryCodeHashes).toHaveLength(9);
    expect(saved!.recoveryCodeHashes).toEqual(expect.arrayContaining(same!.recoveryCodeHashes));
    expect(await preparation(db, ticket, false, T0)).toEqual({ situacao: 'preparando' });
  });

  it('B5 · pedidos de ontem em São Paulo não contam no limite de hoje', async () => {
    const acc = await createAcceptedAccount(1);
    const { prepareTicket } = await confirmAccountMfa(acc, T0);
    const [h] = await db
      .insert(households)
      .values({ status: 'provisioning', provisionFailedAt: sql`clock_timestamp() - interval '2 days'` })
      .returning({ id: households.id });
    await db.insert(memberships).values({ accountId: acc.id, householdId: h!.id, role: 'titular' });
    const startOfToday = sql`date_trunc('day', clock_timestamp() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'`;
    await db.insert(provisionRetries).values(
      [1, 2, 3].map((s) => ({
        householdId: h!.id,
        requestedByAccountId: acc.id,
        // Mais de 10 min antes da meia-noite: nem a espera de 10 min entra em jogo.
        createdAt: sql`${startOfToday} - interval '11 minutes' - (${s} || ' seconds')::interval`,
      })),
    );
    await db
      .update(households)
      .set({ provisionFailedAt: sql`clock_timestamp() + interval '1 second'` })
      .where(eq(households.id, h!.id));
    // 3 pedidos ontem: hoje ainda pode pedir.
    expect(await preparation(db, prepareTicket, false, T0)).not.toEqual({ situacao: 'limite-do-dia' });
    expect(await preparation(db, prepareTicket, true, T0)).toEqual({ situacao: 'preparando' });
  });
});

describe('EDU-202 · "Guardei" vencido: 72 h do 2FA ou da última troca dos códigos pendentes', () => {
  /** Conta com 2FA ligado e códigos pendentes. `enabledAgoHours` move a hora do 2FA no relógio do banco. */
  async function pendingAccount(enabledAgoHours: number) {
    const acc = await createAcceptedAccount(1);
    const limiter = new LoginRateLimiter();
    const data = await verificationData(db, acc.ticket, limiter, '10.0.0.2', keys.key, T0);
    if (data.situacao !== 'ok') throw new Error('esperava ok');
    const confirmed = await confirmSignup(
      db,
      acc.ticket,
      limiter,
      '10.0.0.2',
      keys,
      codeAt(data.secret, T0),
      T0,
    );
    if (confirmed.situacao !== 'ok') throw new Error('esperava ok');
    await db
      .update(accounts)
      .set({ totpEnabledAt: sql`clock_timestamp() - (${enabledAgoHours} || ' hours')::interval` })
      .where(eq(accounts.id, acc.id));
    const ticket = parseTicket('prepare', signTicket('prepare', confirmed.subject, T0), T0)!;
    return { id: acc.id, ticket, conjunto: confirmed.conjunto };
  }

  async function auditAgo(accountId: string, after: Record<string, string>, hours: number) {
    await db.insert(accountAudit).values({
      accountId,
      action: 'UPDATE',
      after,
      createdAt: sql`clock_timestamp() - (${hours} || ' hours')::interval`,
    });
  }

  const pendingHashes = async (id: string) =>
    (await db.select().from(accounts).where(eq(accounts.id, id)))[0]!.pendingRecoveryCodeHashes;

  it('hora 71 ainda mostra os códigos; hora 73 mostra vencido e recusa "Guardei" e códigos novos', async () => {
    const inTime = await pendingAccount(71);
    expect(await preparation(db, inTime.ticket, false, T0)).toEqual({
      situacao: 'codigos-pendentes',
      conjunto: inTime.conjunto,
      prazo: await expectedPrazo(inTime.id),
    });

    const late = await pendingAccount(73);
    const before = await pendingHashes(late.id);
    const auditsBefore = await db.select().from(accountAudit).where(eq(accountAudit.accountId, late.id));
    expect(await preparation(db, late.ticket, false, T0)).toEqual({ situacao: 'cadastro-vencido' });
    expect(await saveRecoveryCodes(db, late.ticket, late.conjunto, T0)).toBe(false);
    expect(await renewPendingRecoveryCodes(db, late.ticket, keys.recoveryKey, T0)).toBeNull();
    // Nada mudou: a conta segue pendente, sem marca nova, à espera da limpeza.
    expect(await pendingHashes(late.id)).toEqual(before);
    const auditsAfter = await db.select().from(accountAudit).where(eq(accountAudit.accountId, late.id));
    expect(auditsAfter).toHaveLength(auditsBefore.length);
    expect(await preparation(db, late.ticket, false, T0)).toEqual({ situacao: 'cadastro-vencido' });

    // Dentro do prazo, o "Guardei" grava normalmente.
    expect(await saveRecoveryCodes(db, inTime.ticket, inTime.conjunto, T0)).toBe(true);
    expect(await preparation(db, inTime.ticket, false, T0)).toEqual({ situacao: 'preparando' });
  });

  it('troca dos códigos na hora 71 reabre o prazo; troca na hora 73, outra marca ou outra conta não', async () => {
    const renewedLate = await pendingAccount(80);
    await auditAgo(renewedLate.id, { mfa: 'recovery_codes_regenerated' }, 71);
    expect(await preparation(db, renewedLate.ticket, false, T0)).toEqual({
      situacao: 'codigos-pendentes',
      conjunto: renewedLate.conjunto,
      prazo: await expectedPrazo(renewedLate.id),
    });
    expect(await saveRecoveryCodes(db, renewedLate.ticket, renewedLate.conjunto, T0)).toBe(true);

    const renewedTooLate = await pendingAccount(80);
    await auditAgo(renewedTooLate.id, { mfa: 'recovery_codes_regenerated' }, 73);
    expect(await preparation(db, renewedTooLate.ticket, false, T0)).toEqual({ situacao: 'cadastro-vencido' });

    // Outra marca recente da mesma conta não conta como troca.
    const otherMark = await pendingAccount(80);
    await auditAgo(otherMark.id, { mfa: 'enabled' }, 1);
    await auditAgo(otherMark.id, { mfa: 'recovery_codes_saved' }, 1);
    expect(await preparation(db, otherMark.ticket, false, T0)).toEqual({ situacao: 'cadastro-vencido' });

    // Troca recente de outra conta não reabre o prazo desta.
    const neighbour = await pendingAccount(80);
    await auditAgo(otherMark.id, { mfa: 'recovery_codes_regenerated' }, 1);
    expect(await preparation(db, neighbour.ticket, false, T0)).toEqual({ situacao: 'cadastro-vencido' });
  });

  it('a troca de códigos pelo preparo reabre o prazo de verdade', async () => {
    const acc = await pendingAccount(71);
    const renewed = await renewPendingRecoveryCodes(db, acc.ticket, keys.recoveryKey, T0);
    expect(renewed).not.toBeNull();
    // 2FA já passou das 72 h, mas a troca acabou de acontecer.
    await db
      .update(accounts)
      .set({ totpEnabledAt: sql`clock_timestamp() - interval '90 hours'` })
      .where(eq(accounts.id, acc.id));
    const state = await preparation(db, acc.ticket, false, T0);
    expect(state).toEqual({
      situacao: 'codigos-pendentes',
      conjunto: renewed!.conjunto,
      prazo: await expectedPrazo(acc.id),
    });
    // A data mostrada é a da troca, não a do 2FA (que já passou).
    const [row] = await db.select().from(accounts).where(eq(accounts.id, acc.id));
    const fromMfa = new Date(row!.totpEnabledAt!.getTime() + 72 * 60 * MIN);
    expect(state).not.toMatchObject({ prazo: saoPauloText(fromMfa) });
  });
});
