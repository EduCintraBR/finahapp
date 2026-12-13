/**
 * Migrate em N bancos em Postgres real (EDU-86, Famílias F1-7): central e Famílias preparados como no deploy, e o
 * migrate das Famílias rodando como `finah_provisioner`. Bancos temporários próprios, apagados ao terminar.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyCentralGrants, createRestrictedDatabase } from '@/db/central';
import { runCentralStep } from '@/db/central-setup';
import { migrateAllHouseholds } from '@/db/household-migrate';
import { applyRoles, ROLES } from '@/db/roles';
import { EXPECTED_SCHEMA_VERSION, householdNeedsMaintenance } from '@/db/schema-version';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_hhm_central_test';
const OK_A = 'hh_hhmtest0000a';
const BROKEN = 'hh_hhmtest0000b';
const BLOCKED = 'hh_hhmtest0000c';
// Sem banco: se o migrate tentasse, viraria falha.
const PROVISIONING = 'hh_hhmtest0000d';
const DELETING = 'hh_hhmtest0000e';
const FAMILIES = [OK_A, BROKEN, BLOCKED];
const TEST_DBS = [CENTRAL, ...FAMILIES];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const MIGRATIONS = readdirSync('drizzle').filter((f) => f.endsWith('.sql')).length;

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

async function withDb<T>(dbName: string, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(urlFor(dbName), { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

const appliedCount = (dbName: string) =>
  withDb(dbName, async (sql) => {
    const [r] = await sql<{ n: number }[]>`
      SELECT CASE WHEN to_regclass('drizzle.__drizzle_migrations') IS NULL THEN 0
                  ELSE (SELECT count(*)::int FROM drizzle.__drizzle_migrations) END AS n`;
    return r!.n;
  });

const versions = () =>
  withDb(CENTRAL, async (sql) =>
    Object.fromEntries(
      (
        await sql<{ db_name: string; schema_version: string | null }[]>`
          SELECT db_name, schema_version FROM households ORDER BY db_name`
      ).map((r) => [r.db_name, r.schema_version]),
    ),
  );

describe('migrate em N bancos, Postgres real (EDU-86)', () => {
  let admin: postgres.Sql;
  const provisionerUrl = () => urlFor('postgres', ROLES.provisioner, PROV_PASS);

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of TEST_DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);

    // Famílias como o provisioner as cria (template0, sem CONNECT de PUBLIC), com os papéis aplicados.
    for (const db of FAMILIES) {
      await createRestrictedDatabase(admin, db);
      await withDb(db, (sql) => applyRoles(sql, { appPassword: APP_PASS, provisionerPassword: PROV_PASS }));
    }
    // A Família quebrada já tem um tipo que a 1ª migração cria: a migração dela falha.
    await withDb(BROKEN, (sql) => sql.unsafe(`CREATE TYPE "public"."bank_account_kind" AS ENUM ('X')`));

    // Central como no deploy: 1ª passada de privilégios, migrações como provisioner, 2ª passada.
    await createRestrictedDatabase(admin, CENTRAL);
    await withDb(CENTRAL, (sql) => applyCentralGrants(sql));
    await runCentralStep('migrate', urlFor('postgres', ROLES.provisioner, PROV_PASS), { dbName: CENTRAL });
    await runCentralStep('grants', urlFor('postgres'), { dbName: CENTRAL });

    await withDb(CENTRAL, (sql) =>
      sql.unsafe(
        `INSERT INTO households (db_name, status, created_at) VALUES
           ($1, 'active', now() - interval '4 day'),
           ($2, 'active', now() - interval '3 day'),
           ($3, 'blocked', now() - interval '2 day'),
           ($4, 'provisioning', now() - interval '1 day'),
           ($5, 'deleting', now() - interval '1 hour')`,
        [OK_A, BROKEN, BLOCKED, PROVISIONING, DELETING],
      ),
    );
  });

  afterAll(async () => {
    for (const db of TEST_DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.end();
  });

  it('a Família que falha fica em manutenção, as outras migram, e a próxima rodada a recupera', async () => {
    const lines: string[] = [];
    const first = await migrateAllHouseholds(provisionerUrl(), {
      centralDb: CENTRAL,
      log: (l) => lines.push(l),
    });

    expect(first.version).toBe(EXPECTED_SCHEMA_VERSION);
    // Ordem de created_at; provisioning e deleting ficam de fora; a quebrada no meio não para a de depois.
    expect(first.migrated).toEqual([OK_A, BLOCKED]);
    expect(first.failed.map((f) => f.dbName)).toEqual([BROKEN]);
    expect(lines.join('\n')).not.toContain(PROV_PASS);

    expect(await versions()).toEqual({
      [OK_A]: EXPECTED_SCHEMA_VERSION,
      [BROKEN]: null,
      [BLOCKED]: EXPECTED_SCHEMA_VERSION,
      [PROVISIONING]: null,
      [DELETING]: null,
    });
    expect(householdNeedsMaintenance({ schemaVersion: (await versions())[BROKEN] ?? null })).toBe(true);

    expect(await appliedCount(OK_A)).toBe(MIGRATIONS);
    expect(await appliedCount(BLOCKED)).toBe(MIGRATIONS);
    // Nada pela metade: o 1º comando da migração (antes do que falhou) também foi desfeito.
    expect(await appliedCount(BROKEN)).toBe(0);
    expect(
      await withDb(
        BROKEN,
        async (sql) => (await sql`SELECT to_regtype('anticipation_settlement') AS t`)[0]!.t,
      ),
    ).toBeNull();

    // O que o provisioner criou na Família continua com o dono certo (o app não vira dono de nada).
    const owners = await withDb(
      OK_A,
      (sql) =>
        sql<{ owner: string }[]>`
        SELECT DISTINCT pg_get_userbyid(c.relowner) AS owner FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'`,
    );
    expect(owners.map((r) => r.owner)).toEqual([ROLES.provisioner]);

    await withDb(BROKEN, (sql) => sql.unsafe(`DROP TYPE "public"."bank_account_kind"`));
    const second = await migrateAllHouseholds(provisionerUrl(), { centralDb: CENTRAL });
    expect(second.failed).toEqual([]);
    expect(second.migrated).toEqual([OK_A, BROKEN, BLOCKED]);
    expect(await appliedCount(BROKEN)).toBe(MIGRATIONS);
    expect(await appliedCount(OK_A)).toBe(MIGRATIONS);
    expect((await versions())[BROKEN]).toBe(EXPECTED_SCHEMA_VERSION);
  });

  it('o app (finah_app) não grava a versão no central', async () => {
    const app = postgres(urlFor(CENTRAL, ROLES.app, APP_PASS), { max: 1, onnotice: () => {} });
    try {
      await expect(app.unsafe(`UPDATE households SET schema_version = 'x'`)).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await app.end();
    }
  });
});
