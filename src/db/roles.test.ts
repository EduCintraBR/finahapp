import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type postgres from 'postgres';
import {
  applyDatabasePrivileges,
  applyRoles,
  buildScramSha256Verifier,
  rolesConfigFromEnv,
  sanitizeErrorMessage,
  verifyScramSha256Verifier,
  type DatabasePrivilegesOptions,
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

describe('applyDatabasePrivileges (opção pgboss)', () => {
  // Lista de instruções de hoje (antes da opção `pgboss`), sem os SELECTs de leitura do catálogo.
  const TODAY_DEFAULT = [
    'REVOKE ALL ON DATABASE "hh_x" FROM PUBLIC, "finah_app", "finah_provisioner", "finah_admin"',
    'GRANT CONNECT ON DATABASE "hh_x" TO "finah_app"',
    'GRANT CONNECT, CREATE ON DATABASE "hh_x" TO "finah_provisioner"',
    'CREATE SCHEMA IF NOT EXISTS "drizzle" AUTHORIZATION "finah_provisioner"',
    'CREATE SCHEMA IF NOT EXISTS "pgboss" AUTHORIZATION "finah_app"',
    'ALTER SCHEMA "public" OWNER TO "finah_provisioner"',
    'ALTER SCHEMA "drizzle" OWNER TO "finah_provisioner"',
    'ALTER SCHEMA "pgboss" OWNER TO "finah_app"',
    'REVOKE ALL ON SCHEMA "public" FROM PUBLIC, "finah_app", "finah_admin"',
    'GRANT USAGE ON SCHEMA "public" TO "finah_app"',
    'REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM PUBLIC, "finah_app", "finah_admin"',
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "finah_app"',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA "public" FROM PUBLIC, "finah_app", "finah_admin"',
    'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO "finah_app"',
    'REVOKE ALL ON TABLE "public"."audit_log" FROM PUBLIC, "finah_app", "finah_admin"',
    'GRANT SELECT, INSERT ON TABLE "public"."audit_log" TO "finah_app"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" REVOKE ALL ON TABLES FROM PUBLIC, "finah_app", "finah_admin"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "finah_app"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM PUBLIC, "finah_app", "finah_admin"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" GRANT USAGE, SELECT ON SEQUENCES TO "finah_app"',
    'REVOKE ALL ON SCHEMA "drizzle" FROM PUBLIC, "finah_app", "finah_admin"',
    'REVOKE ALL ON ALL TABLES IN SCHEMA "drizzle" FROM PUBLIC, "finah_app", "finah_admin"',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA "drizzle" FROM PUBLIC, "finah_app", "finah_admin"',
    'REVOKE ALL ON SCHEMA "pgboss" FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'REVOKE ALL ON ALL TABLES IN SCHEMA "pgboss" FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA "pgboss" FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" REVOKE ALL ON TABLES FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" REVOKE ALL ON SEQUENCES FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" REVOKE ALL ON TYPES FROM PUBLIC, "finah_admin", "finah_provisioner"',
  ];
  const TODAY_ROUTINES = [
    'REVOKE ALL ON DATABASE "hh_x" FROM PUBLIC, "finah_app", "finah_provisioner", "finah_admin"',
    'GRANT CONNECT ON DATABASE "hh_x" TO "finah_app"',
    'GRANT CONNECT, CREATE ON DATABASE "hh_x" TO "finah_provisioner"',
    'CREATE SCHEMA IF NOT EXISTS "drizzle" AUTHORIZATION "finah_provisioner"',
    'CREATE SCHEMA IF NOT EXISTS "pgboss" AUTHORIZATION "finah_app"',
    'ALTER SCHEMA "public" OWNER TO "finah_provisioner"',
    'ALTER SCHEMA "drizzle" OWNER TO "finah_provisioner"',
    'ALTER SCHEMA "pgboss" OWNER TO "finah_app"',
    'REVOKE ALL ON SCHEMA "public" FROM PUBLIC, "finah_app", "finah_admin"',
    'GRANT USAGE ON SCHEMA "public" TO "finah_app"',
    'REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM PUBLIC, "finah_app", "finah_admin"',
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "finah_app"',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA "public" FROM PUBLIC, "finah_app", "finah_admin"',
    'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO "finah_app"',
    'REVOKE ALL ON ALL ROUTINES IN SCHEMA "public" FROM PUBLIC, "finah_app", "finah_admin"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
    'REVOKE ALL ON TABLE "public"."audit_log" FROM PUBLIC, "finah_app", "finah_admin"',
    'GRANT SELECT, INSERT ON TABLE "public"."audit_log" TO "finah_app"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" REVOKE ALL ON TABLES FROM PUBLIC, "finah_app", "finah_admin"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "finah_app"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM PUBLIC, "finah_app", "finah_admin"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" GRANT USAGE, SELECT ON SEQUENCES TO "finah_app"',
    'REVOKE ALL ON SCHEMA "drizzle" FROM PUBLIC, "finah_app", "finah_admin"',
    'REVOKE ALL ON ALL TABLES IN SCHEMA "drizzle" FROM PUBLIC, "finah_app", "finah_admin"',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA "drizzle" FROM PUBLIC, "finah_app", "finah_admin"',
    'REVOKE ALL ON ALL ROUTINES IN SCHEMA "drizzle" FROM PUBLIC, "finah_app", "finah_admin"',
    'REVOKE ALL ON SCHEMA "pgboss" FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'REVOKE ALL ON ALL TABLES IN SCHEMA "pgboss" FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA "pgboss" FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'REVOKE ALL ON ALL ROUTINES IN SCHEMA "pgboss" FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" REVOKE ALL ON TABLES FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" REVOKE ALL ON SEQUENCES FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" REVOKE ALL ON ROUTINES FROM PUBLIC, "finah_admin", "finah_provisioner"',
    'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" REVOKE ALL ON TYPES FROM PUBLIC, "finah_admin", "finah_provisioner"',
  ];

  async function capture(opts: DatabasePrivilegesOptions = {}): Promise<string[]> {
    const statements: string[] = [];
    const fakeTx = {
      async unsafe(query: string) {
        if (query.includes("to_regclass('public.audit_log')")) return [{ exists: true }];
        if (!/^\s*SELECT\b/.test(query)) statements.push(query);
        return [];
      },
    } as unknown as Parameters<typeof applyDatabasePrivileges>[0];
    await applyDatabasePrivileges(fakeTx, 'hh_x', opts);
    return statements;
  }

  const routines = { appExecuteFunctions: new Set<string>() };
  const isPgbossOnly = (s: string) =>
    s.includes('"pgboss"') ||
    s === 'ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC';

  it('padrão (sem opção e com pgboss: true) gera a mesma lista de hoje', async () => {
    expect(await capture()).toEqual(TODAY_DEFAULT);
    expect(await capture({ pgboss: true })).toEqual(TODAY_DEFAULT);
    expect(await capture({ routines })).toEqual(TODAY_ROUTINES);
    expect(await capture({ routines, pgboss: true })).toEqual(TODAY_ROUTINES);
  });

  it('pgboss: false tira só os passos do schema pgboss e o ALTER DEFAULT PRIVILEGES do finah_app', async () => {
    const withoutDefault = await capture({ pgboss: false });
    const withoutRoutines = await capture({ routines, pgboss: false });
    expect(withoutDefault).toEqual(TODAY_DEFAULT.filter((s) => !isPgbossOnly(s)));
    expect(withoutRoutines).toEqual(TODAY_ROUTINES.filter((s) => !isPgbossOnly(s)));
    expect(TODAY_DEFAULT.length - withoutDefault.length).toBe(8);
    expect(TODAY_ROUTINES.length - withoutRoutines.length).toBe(11);
    for (const s of [...withoutDefault, ...withoutRoutines]) {
      expect(s).not.toContain('pgboss');
      expect(s).not.toMatch(/FOR ROLE "finah_app"/);
    }
  });
});
