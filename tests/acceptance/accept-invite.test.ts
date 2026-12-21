/**
 * Aceite do convite de titular e login da conta que ainda não tem Família (EDU-104, provas B1, B3, B4, B7, B8 e B9),
 * em PGlite com as migrações de verdade. As corridas (B2, B10) estão em `tests/postgres/accept-invite.test.ts`.
 */
import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyCentralDB } from '@/db/central-client';
import { accountAudit, accounts, households, invites, memberships } from '@/db/central-schema';
import { acceptInvite } from '@/server/auth/accept-invite';
import { authenticate, beginLogin } from '@/server/auth/authenticate';
import { confirmEnrollment, loadMfaState, startEnrollment } from '@/server/auth/mfa';
import { hashPassword, verifyPassword } from '@/server/auth/password';
import { LoginRateLimiter } from '@/server/auth/rate-limit';
import { deriveKeys } from '@/server/auth/secret-box';
import { validSession } from '@/server/auth/session-check';
import { totpCode, totpStep } from '@/server/auth/totp';
import { newInviteToken } from '@/server/titular-invites';
import { freshCentralDb, TEST_HOUSEHOLD_ID } from './helpers';

vi.mock('@/server/auth/password', { spy: true });

const keys = deriveKeys('auth-secret-convite-teste');
const T0 = 1_800_000_000_000;
const PASSWORD = 'quatro tijolos azuis';
const HOUR = 3_600_000;

let pg: PGlite;
let db: AnyCentralDB;
let n = 0;

beforeAll(async () => {
  ({ pg, db } = await freshCentralDb());
  await db.insert(households).values({ id: TEST_HOUSEHOLD_ID, dbName: 'finah_familia_1', status: 'active' });
});
beforeEach(() => vi.mocked(verifyPassword).mockClear());

async function invite(values: Partial<typeof invites.$inferInsert> = {}) {
  const { token, tokenHash } = newInviteToken();
  await db
    .insert(invites)
    .values({ tokenHash, kind: 'titular', expiresAt: new Date(Date.now() + HOUR), ...values });
  return { token, tokenHash };
}

const newEmail = () => `pessoa${++n}@example.com`;
const accept = (token: string, email = newEmail()) =>
  acceptInvite(
    db,
    new LoginRateLimiter(),
    {
      token,
      name: ' Pessoa Fictícia ',
      email,
      password: PASSWORD,
      passwordRepeat: PASSWORD,
      ip: '127.0.0.1',
    },
    keys.key,
  );
const countAccounts = () => db.$count(accounts);
const findInvite = async (tokenHash: string) =>
  (await db.select().from(invites).where(eq(invites.tokenHash, tokenHash)))[0]!;

/** Conta criada pelo convite, com a hora do uso recuada em `usedHoursAgo`. */
async function signup(usedHoursAgo = 0) {
  const { token, tokenHash } = await invite();
  const email = newEmail();
  const r = await accept(token, email);
  if (!r.ok) throw new Error('esperava conta criada');
  await db
    .update(invites)
    .set({ usedAt: new Date(Date.now() - usedHoursAgo * HOUR) })
    .where(eq(invites.tokenHash, tokenHash));
  return { id: r.accountId, email, tokenHash };
}

async function enableMfa(id: string) {
  const { secret } = await startEnrollment(db, { id, email: 'x@example.com' }, keys, true);
  const code = totpCode(secret, totpStep(T0));
  expect(await confirmEnrollment(db, (await loadMfaState(db, id))!, code, { ...keys, nowMs: T0 })).toBe(true);
  return secret;
}

const begin = (email: string, limiter = new LoginRateLimiter()) =>
  beginLogin(db, limiter, { email, password: PASSWORD, ip: '127.0.0.1' }, keys);
const login = (email: string, code: string, nowMs = T0 + 60_000, limiter = new LoginRateLimiter()) =>
  authenticate(db, limiter, { email, password: PASSWORD, code, ip: '127.0.0.1' }, { ...keys, nowMs });
const INVALID = { ok: false, reason: 'invalid' };

describe('aceite do convite de titular', () => {
  it('B1 · cria uma conta sem 2FA e sem Família, usa o convite e registra sem dado pessoal', async () => {
    const { token, tokenHash } = await invite();
    const before = await countAccounts();
    const r = await accept(`https://app.example/convite#${token}`, '  Nova.Pessoa@Example.com ');
    if (!r.ok) throw new Error('esperava conta criada');

    expect(await countAccounts()).toBe(before + 1);
    const [account] = await db.select().from(accounts).where(eq(accounts.id, r.accountId));
    expect(account).toMatchObject({
      name: 'Pessoa Fictícia',
      email: 'nova.pessoa@example.com',
      status: 'active',
      sessionVersion: 1,
      totpSecret: null,
      totpPendingSecret: expect.stringMatching(/^v1:/),
      totpEnabledAt: null,
    });
    expect(await verifyPassword(account!.passwordHash, PASSWORD)).toBe(true);
    expect(await db.$count(memberships, eq(memberships.accountId, r.accountId))).toBe(0);

    const used = await findInvite(tokenHash);
    expect(used.usedByAccountId).toBe(r.accountId);
    expect(used.usedAt).toEqual(account!.createdAt); // mesma transação
    const audit = await db.select().from(accountAudit).where(eq(accountAudit.accountId, r.accountId));
    expect(audit.map(({ action, after }) => ({ action, after }))).toEqual([
      { action: 'INSERT', after: { signup: 'invite_accepted' } },
    ]);
  });

  it('B3 · convite que não serve e e-mail já cadastrado: mesma resposta e nenhuma conta', async () => {
    const taken = await signup();
    const free = await invite();
    const past = new Date(Date.now() - 1000);
    const cases: Record<string, [string, string?]> = {
      vencido: [(await invite({ expiresAt: past })).token],
      revogado: [(await invite({ revokedAt: past })).token],
      usado: [(await invite({ usedAt: past })).token],
      'de cônjuge': [(await invite({ kind: 'conjuge', householdId: TEST_HOUSEHOLD_ID })).token],
      'token errado': [newInviteToken().token],
      'formato errado': ['abc'],
      'e-mail já cadastrado': [free.token, taken.email.toUpperCase()],
    };
    const before = await countAccounts();
    for (const [name, [token, email]] of Object.entries(cases)) {
      expect(await accept(token, email), name).toEqual({ ok: false, reason: 'refused' });
    }
    expect(await countAccounts()).toBe(before);
    expect((await findInvite(free.tokenHash)).usedAt, 'e-mail repetido não gasta o convite').toBeNull();
    expect(await accept(free.token)).toMatchObject({ ok: true });
  });

  it('B4 · falha ou recusa no uso do convite desfaz a conta', async () => {
    const before = await countAccounts();
    const { token, tokenHash } = await invite();
    const withTrigger = async (table: string, when: string, body: string) => {
      await pg.exec(`CREATE FUNCTION teste_b4() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} RETURN NEW; END $$;
        CREATE TRIGGER teste_b4 ${when} ON ${table} FOR EACH ROW EXECUTE FUNCTION teste_b4();`);
      try {
        return await accept(token).catch((err: unknown) => err);
      } finally {
        await pg.exec('DROP FUNCTION teste_b4() CASCADE');
      }
    };

    const failed = await withTrigger('invites', 'BEFORE UPDATE', `RAISE EXCEPTION 'falha de teste';`);
    expect(failed).toBeInstanceOf(Error);
    expect(await countAccounts()).toBe(before);

    // Revogado depois da primeira conferência: o UPDATE não acha a linha.
    const refused = await withTrigger(
      'accounts',
      'AFTER INSERT',
      `UPDATE invites SET revoked_at = now() WHERE token_hash = '${tokenHash}';`,
    );
    expect(refused).toEqual({ ok: false, reason: 'refused' });
    expect(await countAccounts()).toBe(before);

    expect(await accept(token)).toMatchObject({ ok: true });
  });
});

describe('login da conta que ainda não tem Família', () => {
  it('B7 · primeira etapa por situação, sempre com argon2', async () => {
    const inTime = await signup(71);
    const late = await signup(73);
    const withMfa = await signup(100);
    await enableMfa(withMfa.id);
    const blocked = await signup();
    await db.update(accounts).set({ status: 'blocked' }).where(eq(accounts.id, blocked.id));

    const cases: [string, string, object][] = [
      [
        'sem 2FA, no prazo',
        inTime.email,
        // Trocar a chave pendente sobe a versão: o tíquete de verificação anterior deixa de valer.
        { ok: true, step: 'verify', subject: { id: inTime.id, sessionVersion: 2 }, replaced: true },
      ],
      ['sem 2FA, depois das 72 h', late.email, INVALID],
      ['com 2FA, sem prazo', withMfa.email, { ok: true, step: 'code' }],
      ['bloqueada', blocked.email, INVALID],
    ];
    for (const [name, email, expected] of cases) {
      vi.mocked(verifyPassword).mockClear();
      expect(await begin(email), name).toEqual(expected);
      expect(verifyPassword, name).toHaveBeenCalledTimes(1);
    }
    const [row] = await db.select().from(accounts).where(eq(accounts.id, inTime.id));
    expect(row!.totpPendingSecret).toMatch(/^v1:/);
    expect(row!.sessionVersion).toBe(2);
  });

  it('B8 · sem 2FA: código certo mandado direto não liga o 2FA nem abre sessão', async () => {
    const { id, email } = await signup();
    const { secret } = await startEnrollment(db, { id, email }, keys, true);
    const code = totpCode(secret, totpStep(T0));
    expect(await login(email, code, T0)).toEqual({ ok: false, reason: 'no_session', next: 'verify' });
    const [row] = await db.select().from(accounts).where(eq(accounts.id, id));
    expect(row!.totpEnabledAt).toBeNull();
    expect(await validSession(db, id, 1)).toBeNull();
  });

  it('B8 · com 2FA: só o código certo passa da etapa, e nem ele abre sessão antes da Família pronta', async () => {
    const { id, email } = await signup();
    const secret = await enableMfa(id);
    const at = (minutes: number) => T0 + minutes * 60_000;
    const code = (minutes: number) => totpCode(secret, totpStep(at(minutes)));
    const preparing = {
      ok: false,
      reason: 'no_session',
      next: 'preparing',
      subject: { id, sessionVersion: 1 },
    };

    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 5; i++) expect(await login(email, '000000', at(1), limiter)).toEqual(INVALID);
    expect(await login(email, code(1), at(1), limiter)).toMatchObject({ reason: 'rate_limited' });

    expect(await login(email, code(2), at(2))).toEqual(preparing);
    expect(await validSession(db, id, 1)).toBeNull();

    const [family] = await db
      .insert(households)
      .values({ status: 'provisioning' })
      .returning({ id: households.id });
    await db.insert(memberships).values({ accountId: id, householdId: family!.id, role: 'titular' });
    expect(await begin(email)).toEqual({ ok: true, step: 'code' });
    expect(await login(email, code(4), at(4))).toEqual(preparing);

    await db.update(households).set({ status: 'active' }).where(eq(households.id, family!.id));
    expect(await login(email, code(6), at(6))).toMatchObject({ ok: true, user: { id } });
  });

  it('B9 · conta sem convite ligado e conta que saiu da Família continuam recusadas', async () => {
    const old = newEmail();
    await db
      .insert(accounts)
      .values({ email: old, name: 'Conta Antiga', passwordHash: await hashPassword(PASSWORD) });

    const left = await signup();
    const leftSecret = await enableMfa(left.id);
    await db.insert(memberships).values({
      accountId: left.id,
      householdId: TEST_HOUSEHOLD_ID,
      role: 'titular',
      leftAt: new Date(),
    });

    for (const email of [old, left.email]) expect(await begin(email)).toEqual(INVALID);
    expect(await login(left.email, totpCode(leftSecret, totpStep(T0 + 60_000)))).toEqual(INVALID);
  });

  it('conta recusada gasta tentativa como senha errada', async () => {
    const late = await signup(73);
    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 5; i++) expect(await begin(late.email, limiter)).toEqual(INVALID);
    expect(await begin(late.email, limiter)).toMatchObject({ reason: 'rate_limited' });
  });
});
