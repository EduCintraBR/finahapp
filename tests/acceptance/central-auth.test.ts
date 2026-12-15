/**
 * Provas de aceitação da EDU-82 (login e sessão pelo banco central):
 * - B1: sem leitura de reserva em `users` (central fora do ar = recusa fechada);
 * - B2: `validSession` lê status da conta, versão, 2FA, vínculo e Família no central sem cache;
 *       `assertActiveHousehold` recusa Família fora de `active`;
 * - B3: token/sessão nunca carrega Família; `householdId` adulterado no cookie ou na URL é ignorado;
 * - B4: 2FA (TOTP) e código de recuperação atômicos em requisições paralelas;
 * - B6: mesma resposta e execução de argon2 para conta inexistente, senha errada, conta bloqueada e sem vínculo;
 * - B7 / account_audit: rollback nos dois sentidos, exclusão de conta com auditoria, `after` sem segredos,
 *       e marca `backfill_closed` gravada pela migração da EDU-82.
 */
import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { authConfig } from '@/auth.config';
import type { AnyCentralDB } from '@/db/central-client';
import { accountAudit, accounts, centralMeta, households, memberships } from '@/db/central-schema';
import { accountAuditAfterSchema, recordAccountAudit } from '@/server/auth/account-audit';
import { changePassword, logoutEverywhere, regenerateRecoveryCodes } from '@/server/auth/account-security';
import { authenticate, beginLogin } from '@/server/auth/authenticate';
import { hashPassword } from '@/server/auth/password';
import { LoginRateLimiter } from '@/server/auth/rate-limit';
import { deriveKeys } from '@/server/auth/secret-box';
import { assertActiveHousehold, validSession } from '@/server/auth/session-check';
import { totpCode, totpStep } from '@/server/auth/totp';
import { freshCentralDb, TEST_HOUSEHOLD_ID } from './helpers';

const OTHER_HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000002';
const keys = deriveKeys('auth-secret-central-teste');
const T0 = 1_800_000_000_000;
const at = (minutes: number) => T0 + minutes * 60_000;
const deps = (nowMs: number) => ({ ...keys, nowMs });
const totpAt = (secret: string, nowMs: number) => totpCode(secret, totpStep(nowMs));

let pg: PGlite;
let db: AnyCentralDB;
let accountId: string;
let secret: string;
let recoveryCodes: string[];

const EMAIL = 'titular@central.test';
const PASSWORD = 'senha-muito-segura-123';

beforeEach(async () => {
  ({ pg, db } = await freshCentralDb());
  await db.insert(households).values([
    { id: TEST_HOUSEHOLD_ID, dbName: 'finah_familia_1', status: 'active' },
    { id: OTHER_HOUSEHOLD_ID, dbName: 'finah_familia_2', status: 'active' },
  ]);
  const [acc] = await db
    .insert(accounts)
    .values({
      email: EMAIL,
      name: 'Titular Teste',
      passwordHash: await hashPassword(PASSWORD),
    })
    .returning({ id: accounts.id });
  accountId = acc!.id;
  await db.insert(memberships).values({
    accountId,
    householdId: TEST_HOUSEHOLD_ID,
    role: 'titular',
  });
  const begin = await beginLogin(
    db,
    new LoginRateLimiter(),
    { email: EMAIL, password: PASSWORD, ip: '127.0.0.1' },
    keys,
  );
  if (!begin.ok || begin.step !== 'enroll') throw new Error('esperava enroll');
  ({ secret, recoveryCodes } = begin.enrollment);
  const done = await authenticate(
    db,
    new LoginRateLimiter(),
    { email: EMAIL, password: PASSWORD, code: totpAt(secret, at(0)), ip: '127.0.0.1' },
    deps(at(0)),
  );
  expect(done.ok).toBe(true);
});

describe('EDU-82 · login e sessão pelo banco central', () => {
  it('migração 0003 grava backfill_closed em central_meta', async () => {
    const rows = await db.select({ key: centralMeta.key }).from(centralMeta);
    expect(rows).toEqual([{ key: 'backfill_closed' }]);
  });

  it('B1 · central inacessível falha fechado em login e sessão (sem volta para users)', async () => {
    const authFiles = [
      'src/auth.ts',
      'src/proxy.ts',
      'src/app/login/actions.ts',
      'src/app/(app)/ajustes/security-actions.ts',
      'src/server/auth/authenticate.ts',
      'src/server/auth/mfa.ts',
      'src/server/auth/account-security.ts',
      'src/server/auth/session-check.ts',
    ];
    for (const file of authFiles) {
      const src = readFileSync(file, 'utf8');
      expect(src, `${file} não deve importar @/db/client`).not.toMatch(/from\s+['"]@\/db\/client['"]/);
      expect(src, `${file} não deve importar @/db/schema`).not.toMatch(/from\s+['"]@\/db\/schema['"]/);
    }

    await pg.close();
    await expect(validSession(db, accountId, 1)).rejects.toThrow();
    await expect(
      beginLogin(db, new LoginRateLimiter(), { email: EMAIL, password: PASSWORD, ip: '127.0.0.1' }, keys),
    ).rejects.toThrow();
    await expect(
      authenticate(
        db,
        new LoginRateLimiter(),
        { email: EMAIL, password: PASSWORD, code: totpAt(secret, at(1)), ip: '127.0.0.1' },
        deps(at(1)),
      ),
    ).rejects.toThrow();
  });

  it('B2 · validSession confere conta, versão, 2FA e vínculo no central sem cache; assertActiveHousehold recusa Família fora de active', async () => {
    const ok = await validSession(db, accountId, 1);
    expect(ok).toEqual({
      id: accountId,
      name: 'Titular Teste',
      email: EMAIL,
      householdId: TEST_HOUSEHOLD_ID,
      dbName: 'finah_familia_1',
      householdStatus: 'active',
      schemaVersion: null,
    });
    expect(() => assertActiveHousehold(ok!)).not.toThrow();

    // Conta bloqueada ou em saída (leaving): derruba imediatamente na requisição seguinte.
    for (const status of ['blocked', 'leaving'] as const) {
      await db.update(accounts).set({ status }).where(eq(accounts.id, accountId));
      expect(await validSession(db, accountId, 1), `conta ${status}`).toBeNull();
    }
    await db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, accountId));
    expect(await validSession(db, accountId, 1)).not.toBeNull();

    // Vínculo encerrado (left_at) ou removido: derruba imediatamente na requisição seguinte.
    await db.update(memberships).set({ leftAt: new Date() }).where(eq(memberships.accountId, accountId));
    expect(await validSession(db, accountId, 1)).toBeNull();
    await db.update(memberships).set({ leftAt: null }).where(eq(memberships.accountId, accountId));
    expect(await validSession(db, accountId, 1)).not.toBeNull();

    // Família fora de active: validSession devolve o status atual sem cache (acordo B2) e assertActiveHousehold recusa.
    for (const status of ['provisioning', 'blocked', 'deleting', 'deleted'] as const) {
      await db.update(households).set({ status }).where(eq(households.id, TEST_HOUSEHOLD_ID));
      const s = await validSession(db, accountId, 1);
      expect(s?.householdStatus).toBe(status);
      expect(() => assertActiveHousehold(s!)).toThrow('Família indisponível');
    }
  });

  it('B3 · JWT e sessão não carregam Família; householdId adulterado em token/cookie é ignorado', async () => {
    const token = await authConfig.callbacks.jwt({
      token: { householdId: OTHER_HOUSEHOLD_ID } as Record<string, unknown>,
      user: {
        id: accountId,
        name: 'Titular Teste',
        email: EMAIL,
        sessionVersion: 1,
        householdId: OTHER_HOUSEHOLD_ID,
      } as never,
      account: null,
      trigger: 'signIn',
    });
    expect(token.sub).toBe(accountId);
    expect(token.sv).toBe(1);

    const session = await authConfig.callbacks.session({
      session: { user: { id: '' }, expires: '' } as never,
      token: { sub: accountId, sv: 1, householdId: OTHER_HOUSEHOLD_ID, dbName: 'finah_familia_2' } as never,
      user: {} as never,
      newSession: undefined,
      trigger: 'update',
    });
    expect(session.user.id).toBe(accountId);
    expect(session.sessionVersion).toBe(1);
    expect('householdId' in session).toBe(false);
    expect('householdId' in session.user).toBe(false);

    // Mesmo com outro householdId no token, validSession resolve sempre pelo vínculo real no central.
    const resolved = await validSession(db, session.user.id, session.sessionVersion);
    expect(resolved?.householdId).toBe(TEST_HOUSEHOLD_ID);
    expect(resolved?.dbName).toBe('finah_familia_1');
  });

  it('B4 · duas requisições paralelas com o mesmo TOTP ou mesmo código de recuperação: só uma entra', async () => {
    const t = at(2);
    const code = totpAt(secret, t);
    const totpRuns = await Promise.all([
      authenticate(
        db,
        new LoginRateLimiter(),
        { email: EMAIL, password: PASSWORD, code, ip: '1.1.1.1' },
        deps(t),
      ),
      authenticate(
        db,
        new LoginRateLimiter(),
        { email: EMAIL, password: PASSWORD, code, ip: '1.1.1.2' },
        deps(t),
      ),
    ]);
    expect(totpRuns.filter((r) => r.ok)).toHaveLength(1);

    const rec = recoveryCodes[0]!;
    const recRuns = await Promise.all([
      authenticate(
        db,
        new LoginRateLimiter(),
        { email: EMAIL, password: PASSWORD, code: rec, ip: '1.1.1.1' },
        deps(at(3)),
      ),
      authenticate(
        db,
        new LoginRateLimiter(),
        { email: EMAIL, password: PASSWORD, code: rec, ip: '1.1.1.2' },
        deps(at(3)),
      ),
    ]);
    expect(recRuns.filter((r) => r.ok)).toHaveLength(1);
  });

  it('B6 · mesma resposta para conta inexistente, senha errada, conta bloqueada, leaving e sem vínculo', async () => {
    const invalid = { ok: false, reason: 'invalid' };
    expect(
      await beginLogin(
        db,
        new LoginRateLimiter(),
        { email: 'nao-existe@central.test', password: PASSWORD, ip: 'x' },
        keys,
      ),
    ).toEqual(invalid);
    expect(
      await beginLogin(
        db,
        new LoginRateLimiter(),
        { email: EMAIL, password: 'senha-errada-123', ip: 'x' },
        keys,
      ),
    ).toEqual(invalid);

    for (const status of ['blocked', 'leaving'] as const) {
      await db.update(accounts).set({ status }).where(eq(accounts.id, accountId));
      expect(
        await beginLogin(db, new LoginRateLimiter(), { email: EMAIL, password: PASSWORD, ip: 'x' }, keys),
      ).toEqual(invalid);
      expect(
        await authenticate(
          db,
          new LoginRateLimiter(),
          { email: EMAIL, password: PASSWORD, code: totpAt(secret, at(4)), ip: 'x' },
          deps(at(4)),
        ),
      ).toEqual(invalid);
    }
    await db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, accountId));

    // Sem vínculo ativo: mesma resposta genérica.
    await db.update(memberships).set({ leftAt: new Date() }).where(eq(memberships.accountId, accountId));
    expect(
      await beginLogin(db, new LoginRateLimiter(), { email: EMAIL, password: PASSWORD, ip: 'x' }, keys),
    ).toEqual(invalid);
  });

  it('account_audit · rollback nos dois sentidos, exclusão de conta sem travar e after sem segredos', async () => {
    // 1. Falha no INSERT de account_audit desfaz a mudança em accounts (mesma transação central).
    await pg.exec(`
      CREATE OR REPLACE FUNCTION public._fail_account_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'falha forçada de auditoria';
      END $$;
      CREATE TRIGGER _fail_audit BEFORE INSERT ON account_audit FOR EACH ROW EXECUTE FUNCTION public._fail_account_audit();
    `);
    try {
      const err1 = await logoutEverywhere(db, accountId).catch((e: unknown) => e);
      expect(String((err1 as { cause?: unknown })?.cause ?? err1)).toContain('falha forçada de auditoria');
      // session_version NÃO subiu (rollback completo).
      expect(await validSession(db, accountId, 1)).not.toBeNull();

      const err2 = await changePassword(db, accountId, {
        current: PASSWORD,
        next: 'outra-senha-longa-456',
        confirm: 'outra-senha-longa-456',
      }).catch((e: unknown) => e);
      expect(String((err2 as { cause?: unknown })?.cause ?? err2)).toContain('falha forçada de auditoria');
      expect(await validSession(db, accountId, 1)).not.toBeNull();
    } finally {
      await pg.exec(`DROP TRIGGER _fail_audit ON account_audit; DROP FUNCTION public._fail_account_audit();`);
    }

    // 2. Falha na mudança em accounts (conta bloqueada) não grava auditoria.
    const countBefore = (await db.select().from(accountAudit)).length;
    await db.update(accounts).set({ status: 'blocked' }).where(eq(accounts.id, accountId));
    await expect(logoutEverywhere(db, accountId)).rejects.toThrow();
    expect((await db.select().from(accountAudit)).length).toBe(countBefore);
    await db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, accountId));

    // 3. Lista fechada em recordAccountAudit recusa campos extras (ex.: senha, e-mail, segredo).
    await expect(
      db.transaction((tx) =>
        recordAccountAudit(tx, {
          accountId,
          action: 'UPDATE',
          after: { security: 'logout_everywhere', email: EMAIL } as never,
        }),
      ),
    ).rejects.toThrow();

    // 4. Fluxo real grava account_audit sem nenhum segredo nem e-mail.
    const fresh = await regenerateRecoveryCodes(db, accountId, totpAt(secret, at(5)), deps(at(5)));
    await changePassword(db, accountId, {
      current: PASSWORD,
      next: 'nova-senha-muito-longa',
      confirm: 'nova-senha-muito-longa',
    });
    const rows = await db.select().from(accountAudit);
    const dumped = JSON.stringify(rows);
    for (const forbidden of [EMAIL, PASSWORD, 'nova-senha-muito-longa', secret, ...recoveryCodes, ...fresh]) {
      expect(dumped).not.toContain(forbidden);
    }

    // 5. Excluir a conta com auditoria existente funciona (account_id sem FK) e preserva o registro.
    await db.delete(accounts).where(eq(accounts.id, accountId));
    const afterDelete = await db.select().from(accountAudit);
    expect(afterDelete.length).toBe(rows.length);
  });

  it('GUIA · o comando manual que zera o 2FA derruba a sessão, pede cadastro novo e grava a auditoria', async () => {
    const line = readFileSync('docs/GUIA.md', 'utf8')
      .split('\n')
      .find((l) => l.includes('psql -d finah_central -c "with u as (update accounts'));
    // O que o shell entrega ao psql: o texto entre as aspas duplas, com \" virando ".
    const command = /-c "(.*)"`$/.exec(line ?? '')?.[1]?.replaceAll('\\"', '"');
    expect(command).toBeDefined();
    const run = (email: string) => pg.query(command!.replace('email@da.pessoa', email));

    const before = await db.select().from(accountAudit);
    await run('ninguem@central.test');
    expect(await db.select().from(accountAudit)).toHaveLength(before.length);
    expect(await validSession(db, accountId, 1)).not.toBeNull();

    await run(EMAIL);
    expect(await validSession(db, accountId, 1)).toBeNull();
    const begin = await beginLogin(
      db,
      new LoginRateLimiter(),
      { email: EMAIL, password: PASSWORD, ip: '127.0.0.1' },
      keys,
    );
    expect(begin).toMatchObject({ ok: true, step: 'enroll' });
    const added = (await db.select().from(accountAudit)).filter((r) => !before.some((b) => b.id === r.id));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ accountId, action: 'UPDATE' });
    expect(accountAuditAfterSchema.parse(added[0]!.after)).toEqual({ mfa: 'reset_by_operator' });
  });
});
