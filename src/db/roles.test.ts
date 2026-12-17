import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import {
  applyRoles,
  buildScramSha256Verifier,
  rolesConfigFromEnv,
  sanitizeErrorMessage,
  verifyScramSha256Verifier,
} from './roles';

describe('rolesConfigFromEnv', () => {
  const superPass = randomBytes(12).toString('hex');
  const appPass = randomBytes(12).toString('hex');
  const provPass = randomBytes(12).toString('hex');
  const validEnv = {
    DATABASE_URL: `postgres://finah:${superPass}@localhost:5432/finah`,
    FINAH_APP_DB_PASSWORD: appPass,
    FINAH_PROVISIONER_DB_PASSWORD: provPass,
  };

  it('lê as variáveis obrigatórias do ambiente', () => {
    expect(rolesConfigFromEnv(validEnv)).toEqual({
      databaseUrl: validEnv.DATABASE_URL,
      appPassword: validEnv.FINAH_APP_DB_PASSWORD,
      provisionerPassword: validEnv.FINAH_PROVISIONER_DB_PASSWORD,
    });
  });

  it.each(['DATABASE_URL', 'FINAH_APP_DB_PASSWORD', 'FINAH_PROVISIONER_DB_PASSWORD'] as const)(
    'falha quando %s falta ou está vazia, sem vazar valores',
    (key) => {
      for (const badValue of [undefined, '', '   ']) {
        const env = { ...validEnv, [key]: badValue };
        let error: unknown;
        try {
          rolesConfigFromEnv(env);
        } catch (err) {
          error = err;
        }
        expect(error).toBeInstanceOf(Error);
        const msg = (error as Error).message;
        expect(msg).toContain(key);
        expect(msg).not.toContain(validEnv.FINAH_APP_DB_PASSWORD);
        expect(msg).not.toContain(validEnv.FINAH_PROVISIONER_DB_PASSWORD);
        expect(msg).not.toContain(superPass);
      }
    },
  );

  it('limpa a DATABASE_URL: tira parâmetro desconhecido e mantém sslmode (EDU-139)', () => {
    const DATABASE_URL = `${validEnv.DATABASE_URL}?sslmode=require&foo=bar#x`;
    expect(rolesConfigFromEnv({ ...validEnv, DATABASE_URL }).databaseUrl).toBe(
      `${validEnv.DATABASE_URL}?sslmode=require`,
    );
  });

  it.each(['dbname', 'user', 'password', 'options'])(
    'recusa o parâmetro %s na DATABASE_URL, sem vazar a senha (EDU-139)',
    (param) => {
      const DATABASE_URL = `${validEnv.DATABASE_URL}?${param}=${randomBytes(6).toString('hex')}`;
      // Mensagem exata: não traz a URL nem a senha.
      expect(() => rolesConfigFromEnv({ ...validEnv, DATABASE_URL })).toThrow(
        /^Parâmetro de conexão não permitido na URL do banco\.$/,
      );
    },
  );

  it('recusa caractere NUL em senha', () => {
    expect(() => rolesConfigFromEnv({ ...validEnv, FINAH_APP_DB_PASSWORD: 'abc\0def' })).toThrow(
      /FINAH_APP_DB_PASSWORD/,
    );
  });
});

describe('SCRAM-SHA-256 verifier', () => {
  it('bate com o vetor de teste da RFC 7677', () => {
    // RFC 7677 §3: password="pencil", salt=base64("W22ZaJ0SNY7soEsUEjb6gQ=="), i=4096
    const salt = Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64');
    const verifier = buildScramSha256Verifier('pencil', salt, 4096);
    expect(verifier).toMatch(
      /^SCRAM-SHA-256\$4096:W22ZaJ0SNY7soEsUEjb6gQ==\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/,
    );
    expect(verifier).not.toContain('pencil');
    expect(verifyScramSha256Verifier('pencil', verifier)).toBe(true);
    expect(verifyScramSha256Verifier('wrong', verifier)).toBe(false);
  });

  it('usa salt aleatório diferente a cada chamada e nunca inclui a senha em claro', () => {
    const pass = randomBytes(12).toString('hex');
    const a = buildScramSha256Verifier(pass);
    const b = buildScramSha256Verifier(pass);
    expect(a).not.toBe(b);
    expect(a).not.toContain(pass);
    expect(b).not.toContain(pass);
    expect(verifyScramSha256Verifier(pass, a)).toBe(true);
    expect(verifyScramSha256Verifier(pass, b)).toBe(true);
  });

  it('retorna false para verificador nulo, md5 ou malformado', () => {
    expect(verifyScramSha256Verifier('abc', null)).toBe(false);
    expect(verifyScramSha256Verifier('abc', undefined)).toBe(false);
    expect(verifyScramSha256Verifier('abc', 'md5d41d8cd98f00b204e9800998ecf8427e')).toBe(false);
    expect(verifyScramSha256Verifier('abc', 'SCRAM-SHA-256$0:aa$bb:cc')).toBe(false);
  });
});

describe('sanitizeErrorMessage', () => {
  it('remove senhas explícitas e senha de URL postgres', () => {
    const urlSecret = randomBytes(10).toString('hex');
    const appSecret = randomBytes(10).toString('hex');
    const provSecret = randomBytes(10).toString('hex');
    const msg = sanitizeErrorMessage(
      new Error(
        `connect postgres://finah:${urlSecret}@db:5432/finah failed with ${appSecret} and ${provSecret}`,
      ),
      [appSecret, provSecret],
    );
    expect(msg).not.toContain(urlSecret);
    expect(msg).not.toContain(appSecret);
    expect(msg).not.toContain(provSecret);
    expect(msg).toContain('postgres://finah:[REDACTED]@db:5432/finah');
  });
});

describe('applyRoles (ordem e proteção de log sem senha em claro)', () => {
  it('desliga log_statement e fixa scram-sha-256 antes de CREATE ROLE e nunca envia senha em claro no SQL', async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const fakeTx = {
      async unsafe(query: string, params: unknown[] = []) {
        queries.push({ sql: query, params });
        if (query.includes('is_superuser')) return [{ is_superuser: true, db_name: 'finah' }];
        if (query.includes('FROM pg_authid')) return [];
        if (query.includes("to_regclass('public.audit_log')")) return [{ exists: true }];
        return [];
      },
    };
    const fakeSql = {
      async begin(cb: (tx: typeof fakeTx) => Promise<void>) {
        await cb(fakeTx);
      },
    } as unknown as postgres.Sql;

    const appPass = randomBytes(12).toString('hex');
    const provPass = randomBytes(12).toString('hex');
    await applyRoles(fakeSql, { appPassword: appPass, provisionerPassword: provPass });

    const sqlTexts = queries.map((q) => q.sql);
    const logIdx = sqlTexts.findIndex((s) => s === "SET LOCAL log_statement = 'none'");
    const encIdx = sqlTexts.findIndex((s) => s === "SET LOCAL password_encryption = 'scram-sha-256'");
    const firstRoleDdlIdx = sqlTexts.findIndex((s) => /^(CREATE|ALTER) ROLE\b/.test(s));

    expect(logIdx).toBeGreaterThan(-1);
    expect(encIdx).toBeGreaterThan(-1);
    expect(firstRoleDdlIdx).toBeGreaterThan(logIdx);
    expect(firstRoleDdlIdx).toBeGreaterThan(encIdx);

    for (const q of queries) {
      expect(q.sql).not.toContain(appPass);
      expect(q.sql).not.toContain(provPass);
      for (const p of q.params) {
        expect(String(p)).not.toContain(appPass);
        expect(String(p)).not.toContain(provPass);
      }
    }

    const roleDdls = sqlTexts.filter((s) => /^CREATE ROLE\b/.test(s));
    expect(roleDdls).toHaveLength(3);
    expect(roleDdls.find((s) => s.includes('"finah_app"'))).toMatch(/PASSWORD 'SCRAM-SHA-256\$\d+:/);
    expect(roleDdls.find((s) => s.includes('"finah_provisioner"'))).toMatch(/PASSWORD 'SCRAM-SHA-256\$\d+:/);
    expect(roleDdls.find((s) => s.includes('"finah_admin"'))).toMatch(/NOLOGIN.*PASSWORD NULL/);
  });
});
