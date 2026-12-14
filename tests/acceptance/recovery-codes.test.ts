/**
 * Formato dos códigos de recuperação (D64): códigos gerados a partir de agora ficam no formato atual (`v2:`);
 * os do formato anterior continuam valendo uma vez cada até a pessoa gerar novos, e Ajustes avisa enquanto
 * houver algum. Postgres real (PGlite). Segredos e códigos fictícios.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyCentralDB } from '@/db/central-client';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { regenerateRecoveryCodes } from '@/server/auth/account-security';
import { authenticate, beginLogin } from '@/server/auth/authenticate';
import { recoveryCodesSummary, replaceRecoveryCodes, startEnrollment } from '@/server/auth/mfa';
import { LoginRateLimiter } from '@/server/auth/rate-limit';
import { legacyRecoveryCodeHash } from '@/server/auth/recovery-codes';
import { deriveKeys, seal } from '@/server/auth/secret-box';
import { generateTotpSecret, totpCode, totpStep } from '@/server/auth/totp';
import { copyUsersToCentral, freshCentralDb, freshDb } from './helpers';

const keys = deriveKeys('auth-secret-de-teste');
const T0 = 1_800_000_000_000;
const at = (minutes: number) => T0 + minutes * 60_000;
const deps = (nowMs: number) => ({ ...keys, nowMs });
const totpAt = (secret: string, nowMs: number) => totpCode(secret, totpStep(nowMs));

/** Códigos fictícios no formato anterior (gravados direto no banco, como estariam antes da mudança). */
const OLD_CODES = ['abcd-efgh', 'mnop-qrst', 'wxyz-2345', 'zzzz-7777'];

const EDU = { email: 'eduardo@example.com', password: 'senha-do-eduardo' };
const VIVI = { email: 'viviane@example.com', password: 'senha-da-viviane' };

let pg: PGlite;
let db: AnyCentralDB;
let eduId: string;
let eduSecret: string;
let eduCodes: string[];

const login = (
  who: typeof EDU,
  code: string,
  nowMs: number,
  d = deps(nowMs),
  limiter = new LoginRateLimiter(),
) => authenticate(db, limiter, { ...who, code, ip: 'x' }, d);

const stored = async (id: string) =>
  (
    await pg.query<{ active: string[]; pending: string[] }>(
      `select recovery_code_hashes active, pending_recovery_code_hashes pending from accounts where id = $1`,
      [id],
    )
  ).rows[0]!;

const putOldCodes = (id: string) =>
  pg.query(`update accounts set recovery_code_hashes = $2 where id = $1`, [
    id,
    OLD_CODES.map(legacyRecoveryCodeHash),
  ]);

beforeEach(async () => {
  const family = await freshDb();
  ({ pg, db } = await freshCentralDb());
  await seed(
    family.db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Eduardo',
      SEED_USER1_EMAIL: EDU.email,
      SEED_USER1_PASSWORD: EDU.password,
      SEED_USER2_NAME: 'Viviane',
      SEED_USER2_EMAIL: VIVI.email,
      SEED_USER2_PASSWORD: VIVI.password,
      SEED_OPENING_BALANCE: '0,00',
      SEED_OPENING_BALANCE_DATE: '2026-10-01',
    }),
  );
  await copyUsersToCentral(family.db, db);
  eduId = (await pg.query<{ id: string }>(`select id from accounts where email = $1`, [EDU.email])).rows[0]!
    .id;
  const begin = await beginLogin(db, new LoginRateLimiter(), { ...EDU, ip: 'x' }, keys);
  if (!begin.ok || begin.step !== 'enroll') throw new Error('esperava cadastro');
  ({ secret: eduSecret, recoveryCodes: eduCodes } = begin.enrollment);
  expect((await login(EDU, totpAt(eduSecret, at(0)), at(0))).ok).toBe(true);
});

describe('formato atual', () => {
  it('o cadastro grava só o formato atual; o código entra uma vez e falha na segunda', async () => {
    const { active } = await stored(eduId);
    expect(active).toHaveLength(10);
    for (const h of active) expect(h).toMatch(/^v2:[0-9a-f]{64}$/);
    expect((await recoveryCodesSummary(db, eduId))?.legacy).toBe(false);

    expect((await login(EDU, eduCodes[0]!, at(1))).ok).toBe(true);
    expect((await login(EDU, eduCodes[0]!, at(2))).ok).toBe(false);
    expect((await stored(eduId)).active).toHaveLength(9);
  });

  it('código errado é recusado e conta no limite de tentativas', async () => {
    const limiter = new LoginRateLimiter();
    expect((await login(EDU, 'aaaa-aaaa', at(1), deps(at(1)), limiter)).ok).toBe(false);
    for (let i = 0; i < 4; i++) await login(EDU, 'aaaa-aaaa', at(1), deps(at(1)), limiter);
    const r = await login(EDU, eduCodes[1]!, at(1), deps(at(1)), limiter);
    expect(!r.ok && r.reason).toBe('rate_limited');
    expect((await stored(eduId)).active).toHaveLength(10); // o código certo não foi gasto
  });

  it('com outro AUTH_SECRET o código não entra e não é gasto', async () => {
    const other = { ...deriveKeys('outro-auth-secret'), nowMs: at(1) };
    expect((await login(EDU, eduCodes[2]!, at(1), other)).ok).toBe(false);
    expect((await stored(eduId)).active).toHaveLength(10);
    expect((await login(EDU, eduCodes[2]!, at(2))).ok).toBe(true);
  });
});

describe('formato anterior', () => {
  it('código antigo entra uma vez e falha na segunda; os outros continuam valendo', async () => {
    await putOldCodes(eduId);
    expect((await login(EDU, OLD_CODES[0]!.toUpperCase(), at(1))).ok).toBe(true);
    expect((await login(EDU, OLD_CODES[0]!, at(2))).ok).toBe(false);
    expect((await stored(eduId)).active).toEqual(OLD_CODES.slice(1).map(legacyRecoveryCodeHash));
    expect((await login(EDU, OLD_CODES[1]!, at(3))).ok).toBe(true);
  });

  it('cadastro começado no formato anterior e terminado agora: o código antigo entra uma vez', async () => {
    const viviId = (await pg.query<{ id: string }>(`select id from accounts where email = $1`, [VIVI.email]))
      .rows[0]!.id;
    const secret = generateTotpSecret();
    await pg.query(
      `update accounts set totp_pending_secret = $2, pending_recovery_code_hashes = $3 where id = $1`,
      [viviId, seal(secret, keys.key), OLD_CODES.map(legacyRecoveryCodeHash)],
    );
    expect((await login(VIVI, totpAt(secret, at(1)), at(1))).ok).toBe(true); // confirma o autenticador
    expect(await stored(viviId)).toEqual({ active: OLD_CODES.map(legacyRecoveryCodeHash), pending: [] });
    expect((await recoveryCodesSummary(db, viviId))?.legacy).toBe(true);
    expect((await login(VIVI, OLD_CODES[2]!, at(2))).ok).toBe(true);
    expect((await login(VIVI, OLD_CODES[2]!, at(3))).ok).toBe(false);
  });
});

describe('uso simultâneo', () => {
  it.each([
    ['atual', () => eduCodes[3]!],
    ['anterior', () => OLD_CODES[3]!],
  ])('dois logins ao mesmo tempo com o mesmo código (%s): só um entra', async (format, pick) => {
    if (format === 'anterior') await putOldCodes(eduId);
    const c = pick();
    const results = await Promise.all([login(EDU, c, at(1)), login(EDU, c, at(1))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const used = await pg.query(
      `select 1 from account_audit where action = 'UPDATE' and after->>'mfa' = 'recovery_code_used'`,
    );
    expect(used.rows).toHaveLength(1);
  });
});

describe('gerar novos códigos', () => {
  it('invalida todos os anteriores (dos dois formatos) e o aviso de Ajustes some', async () => {
    await pg.query(
      `update accounts set recovery_code_hashes = recovery_code_hashes || $2::text[] where id = $1`,
      [eduId, OLD_CODES.map(legacyRecoveryCodeHash)],
    );
    expect(await recoveryCodesSummary(db, eduId)).toEqual({
      enabledAt: expect.any(Date),
      count: 14,
      legacy: true,
    });

    const fresh = await regenerateRecoveryCodes(db, eduId, totpAt(eduSecret, at(1)), deps(at(1)));
    expect(fresh).toHaveLength(10);
    expect(await recoveryCodesSummary(db, eduId)).toEqual({
      enabledAt: expect.any(Date),
      count: 10,
      legacy: false,
    });
    expect((await login(EDU, OLD_CODES[0]!, at(2))).ok).toBe(false);
    expect((await login(EDU, eduCodes[4]!, at(3))).ok).toBe(false);
    expect((await login(EDU, fresh[0]!, at(4))).ok).toBe(true);
  });

  it('sem a chave (AUTH_SECRET ausente): erro e nada gravado', async () => {
    const before = await stored(eduId);
    const noKey = Buffer.alloc(0);
    await expect(replaceRecoveryCodes(db, eduId, noKey)).rejects.toThrow('inválida');
    await expect(
      startEnrollment(db, { id: eduId, email: EDU.email }, { key: keys.key, recoveryKey: noKey }, true),
    ).rejects.toThrow('inválida');
    expect(await stored(eduId)).toEqual(before);
    const pending = await pg.query(`select totp_pending_secret from accounts where id = $1`, [eduId]);
    expect(pending.rows).toEqual([{ totp_pending_secret: null }]);
  });
});

it('nenhum código nem valor guardado aparece na auditoria', async () => {
  await putOldCodes(eduId);
  await login(EDU, OLD_CODES[0]!, at(1));
  const fresh = await regenerateRecoveryCodes(db, eduId, totpAt(eduSecret, at(2)), deps(at(2)));
  await login(EDU, fresh[0]!, at(3));
  const values = (await stored(eduId)).active;
  const audit = (await pg.query<{ t: string }>(`select coalesce(after::text, '') t from account_audit`)).rows
    .map((r) => r.t)
    .join('\n');
  const secrets = [...OLD_CODES, ...fresh, ...eduCodes, ...values, ...OLD_CODES.map(legacyRecoveryCodeHash)];
  for (const s of secrets) {
    expect(audit).not.toContain(s);
    expect(audit).not.toContain(s.replace('-', ''));
  }
});
