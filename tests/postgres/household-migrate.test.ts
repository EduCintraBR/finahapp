/**
 * Migrate em N bancos em Postgres real (EDU-86a, Famílias F1-7a): cobre E1–E5 contra Postgres 16 real.
 * Central e Famílias preparados como no deploy; `migrate` como `finah_provisioner` e `grants` como superusuário.
 * Bancos temporários próprios, apagados ao terminar.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate as drizzleMigrate } from 'drizzle-orm/postgres-js/migrator';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PgBoss } from 'pg-boss';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyDatabaseCatalog } from '@/db/catalog-audit';
import { applyCentralGrants, createRestrictedDatabase } from '@/db/central';
import { runCentralStep } from '@/db/central-setup';
import {
  applyAllHouseholdGrants,
  applyHouseholdDatabasePrivileges,
  applyHouseholdMigrations,
  buildHouseholdCatalogSpec,
  HOUSEHOLD_MIGRATE_LOCK_KEY,
  HOUSEHOLD_SCHEMA_TABLES,
  HouseholdMigrationLockError,
  migrateAllHouseholds,
  prepareAllHouseholds,
  runHouseholdsCli,
} from '@/db/household-migrate';
import { runMigrate } from '@/db/migrate';
import { withOptionalCentralLock } from '@/db/migrate-lock';
import { applyRoles, ROLES } from '@/db/roles';
import { EXPECTED_SCHEMA_VERSION, householdNeedsMaintenance, readSchemaVersion } from '@/db/schema-version';
import { forbiddenPrivilegeCommands, UNICODE_IDENTIFIER } from '../../scripts/migration-guard';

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
// Famílias restauradas de um dump anterior (EDU-136): com os donos do dump e com `--no-owner`.
const RESTORED_OWNER = 'hh_hhmtest0000f';
const RESTORED_NO_OWNER = 'hh_hhmtest0000g';
const RESTORED = [RESTORED_OWNER, RESTORED_NO_OWNER];
const TEST_DBS = [CENTRAL, ...FAMILIES, ...RESTORED];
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

/** `when` da migração extra criada por `makeTempMigrationsWithExtra` (último `when` de `drizzle/` + 10 s). */
function extraMigrationWhen(dir: string): number {
  const journal = JSON.parse(readFileSync(join(dir, 'meta', '_journal.json'), 'utf8')) as {
    entries: { when: number }[];
  };
  return journal.entries.at(-1)!.when;
}

/** Tira das Famílias o registro de uma migração extra de teste, para os testes seguintes verem `drizzle/` puro. */
async function forgetExtraMigration(when: number): Promise<void> {
  for (const db of FAMILIES) {
    await withDb(db, (sql) => sql`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${when}`);
  }
}

/** Cria uma cópia das migrações em `/tmp` com uma migração adicional no fim do journal. */
function makeTempMigrationsWithExtra(tag: string, sqlBody: string, source = 'drizzle'): string {
  const dir = mkdtempSync(join(tmpdir(), 'finah-hhm-'));
  cpSync(source, dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  const last = journal.entries.at(-1)!;
  journal.entries.push({
    idx: last.idx + 1,
    version: last.version,
    when: last.when + 10_000,
    tag,
    breakpoints: true,
  });
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  writeFileSync(join(dir, `${tag}.sql`), sqlBody);
  return dir;
}

describe('migrate em N bancos, Postgres real (EDU-86a · E1–E5)', () => {
  let admin: postgres.Sql;
  const provisionerUrl = () => urlFor('postgres', ROLES.provisioner, PROV_PASS);
  const adminUrl = () => urlFor('postgres');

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
    await withDb(CENTRAL, (sql) => applyCentralGrants(sql, { verifyCatalog: false }));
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

  it('E2: passo migrate recusa rodar como superusuário', async () => {
    await expect(migrateAllHouseholds(adminUrl(), { centralDb: CENTRAL })).rejects.toThrow(
      'não pode rodar como superusuário',
    );
  });

  it('E3/E5: Família que falha fica em manutenção, as outras migram, e a próxima rodada a recupera', async () => {
    const lines: string[] = [];
    const first = await migrateAllHouseholds(provisionerUrl(), {
      centralDb: CENTRAL,
      log: (l) => lines.push(l),
    });

    expect(first.version).toBe(EXPECTED_SCHEMA_VERSION);
    expect(first.migrated.map((m) => m.dbName)).toEqual([OK_A, BLOCKED]);
    expect(first.failed).toHaveLength(1);
    expect(first.failed[0]!.dbName).toBe(BROKEN);
    expect(first.failed[0]!.migration).toBe('0000_init');
    expect(first.failed[0]!.code).toBe('42710');

    const logText = lines.join('\n');
    expect(logText).toContain(`household=${first.failed[0]!.householdId}`);
    expect(logText).toContain('migration=0000_init');
    expect(logText).toContain('code=42710');
    expect(logText).not.toContain(PROV_PASS);
    expect(logText).not.toContain('postgres://');
    expect(logText).not.toContain(BROKEN);

    // C2: `schema_version` ainda não avança no passo `migrate`; só depois que `grants` e a conferência passam.
    expect(await versions()).toEqual({
      [OK_A]: null,
      [BROKEN]: null,
      [BLOCKED]: null,
      [PROVISIONING]: null,
      [DELETING]: null,
    });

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

    // Antes do passo grants, `audit_log` recém-criada por `ALTER DEFAULT PRIVILEGES` teria UPDATE para `finah_app`.
    // O passo grants em cada Família aperta `audit_log` (append-only) e garante todos os privilégios (E2).
    const preGrantsAuditUpdate = await withDb(
      OK_A,
      async (sql) =>
        (
          await sql<
            { ok: boolean }[]
          >`SELECT has_table_privilege('finah_app', 'public.audit_log', 'UPDATE') AS ok`
        )[0]!.ok,
    );
    expect(preGrantsAuditUpdate).toBe(true);

    const grantsFirst = await applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL });
    expect(grantsFirst.failed).toEqual([]);
    expect(grantsFirst.applied.map((a) => a.dbName)).toEqual([OK_A, BROKEN, BLOCKED]);

    // Agora sim `schema_version` avançou apenas nas Famílias que migraram e passaram na conferência.
    expect(await versions()).toEqual({
      [OK_A]: EXPECTED_SCHEMA_VERSION,
      [BROKEN]: null,
      [BLOCKED]: EXPECTED_SCHEMA_VERSION,
      [PROVISIONING]: null,
      [DELETING]: null,
    });
    expect(householdNeedsMaintenance({ schemaVersion: (await versions())[BROKEN] ?? null })).toBe(true);

    for (const db of [OK_A, BLOCKED]) {
      const [auditPriv] = await withDb(
        db,
        (sql) =>
          sql<{ sel: boolean; ins: boolean; upd: boolean; del: boolean; adm: boolean }[]>`
          SELECT has_table_privilege('finah_app', 'public.audit_log', 'SELECT') AS sel,
                 has_table_privilege('finah_app', 'public.audit_log', 'INSERT') AS ins,
                 has_table_privilege('finah_app', 'public.audit_log', 'UPDATE') AS upd,
                 has_table_privilege('finah_app', 'public.audit_log', 'DELETE') AS del,
                 has_database_privilege('finah_admin', current_database(), 'CONNECT') AS adm`,
      );
      expect(auditPriv).toEqual({ sel: true, ins: true, upd: false, del: false, adm: false });
    }

    // Compatibilidade 100% com drizzle-orm migrator: rodar migrate() do Drizzle não reaplica nada.
    const drizzleConn = postgres(urlFor(OK_A, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    try {
      await drizzleMigrate(drizzle(drizzleConn), { migrationsFolder: 'drizzle' });
    } finally {
      await drizzleConn.end();
    }
    expect(await appliedCount(OK_A)).toBe(MIGRATIONS);

    // Recupera a Família quebrada.
    await withDb(BROKEN, (sql) => sql.unsafe(`DROP TYPE "public"."bank_account_kind"`));
    const second = await migrateAllHouseholds(provisionerUrl(), { centralDb: CENTRAL });
    expect(second.failed).toEqual([]);
    expect(second.migrated.map((m) => m.dbName)).toEqual([OK_A, BROKEN, BLOCKED]);
    expect(await appliedCount(BROKEN)).toBe(MIGRATIONS);
    expect((await versions())[BROKEN]).toBeNull();

    const grantsSecond = await applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL });
    expect(grantsSecond.failed).toEqual([]);
    expect(grantsSecond.applied.map((a) => a.dbName)).toEqual([OK_A, BROKEN, BLOCKED]);
    expect((await versions())[BROKEN]).toBe(EXPECTED_SCHEMA_VERSION);
  });

  it('E1: linha em households com db_name=finah_central ou postgres é pulada sem conectar nem migrar', async () => {
    await withDb(CENTRAL, (sql) =>
      sql.unsafe(
        `INSERT INTO households (db_name, status) VALUES ('finah_central', 'active'), ('postgres', 'active')`,
      ),
    );
    try {
      const report = await migrateAllHouseholds(provisionerUrl(), { centralDb: CENTRAL });
      expect(report.failed.map((f) => f.dbName).sort()).toEqual(['finah_central', 'postgres']);
      expect(report.failed.every((f) => f.error === 'Nome de banco inválido.')).toBe(true);
      // As Famílias legítimas continuam migradas normalmente.
      expect(report.migrated.map((m) => m.dbName)).toEqual([OK_A, BROKEN, BLOCKED]);
    } finally {
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`DELETE FROM households WHERE db_name IN ('finah_central', 'postgres')`),
      );
    }
  });

  it('E2: migração com tabela nova recebe GRANTs certos em todas as Famílias e falha fechado se tabela faltar', async () => {
    // Tira ALTER DEFAULT PRIVILEGES de BLOCKED para provar que sem o passo grants a tabela nova ficaria sem DML.
    await withDb(BLOCKED, (sql) =>
      sql.unsafe(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "finah_app"`,
      ),
    );

    const tempDir = makeTempMigrationsWithExtra(
      '0099_nova_tabela_e2',
      `CREATE TABLE "public"."e2_extra_probe" ("id" uuid PRIMARY KEY);`,
    );
    try {
      const migReport = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(migReport.failed).toEqual([]);

      // Antes de `applyAllHouseholdGrants`, `BLOCKED` (sem default privileges) não tem SELECT para `finah_app`.
      const beforeGrants = await withDb(
        BLOCKED,
        async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT has_table_privilege('finah_app', 'public.e2_extra_probe', 'SELECT') AS ok`
          )[0]!.ok,
      );
      expect(beforeGrants).toBe(false);

      // Passo `grants` aplica e confere fechado em todas as Famílias.
      const grantsReport = await applyAllHouseholdGrants(adminUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(grantsReport.failed).toEqual([]);

      for (const db of FAMILIES) {
        const [p] = await withDb(
          db,
          (sql) =>
            sql<{ sel: boolean; ins: boolean; upd: boolean; del: boolean; adm: boolean; pub: boolean }[]>`
            SELECT has_table_privilege('finah_app', 'public.e2_extra_probe', 'SELECT') AS sel,
                   has_table_privilege('finah_app', 'public.e2_extra_probe', 'INSERT') AS ins,
                   has_table_privilege('finah_app', 'public.e2_extra_probe', 'UPDATE') AS upd,
                   has_table_privilege('finah_app', 'public.e2_extra_probe', 'DELETE') AS del,
                   has_database_privilege('finah_admin', current_database(), 'CONNECT') AS adm,
                   has_database_privilege('public', current_database(), 'CONNECT') AS pub`,
        );
        expect(p).toEqual({ sel: true, ins: true, upd: true, del: true, adm: false, pub: false });
      }

      // Falha fechado quando uma tabela esperada está ausente.
      await expect(
        withDb(OK_A, (sql) =>
          applyHouseholdDatabasePrivileges(sql, {
            requireAllTables: true,
            expectedTables: ['users', 'tabela_que_nao_existe'],
          }),
        ),
      ).rejects.toThrow('Tabelas da Família ausentes: tabela_que_nao_existe.');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      // Limpa a tabela e o registro da migração extra para manter os bancos coerentes com `drizzle/`.
      for (const db of FAMILIES) {
        await withDb(db, async (sql) => {
          await sql.unsafe(`DROP TABLE IF EXISTS "public"."e2_extra_probe"`);
          await sql.unsafe(
            `DELETE FROM "drizzle"."__drizzle_migrations" WHERE id NOT IN (
               SELECT id FROM "drizzle"."__drizzle_migrations" ORDER BY created_at ASC LIMIT $1
             )`,
            [MIGRATIONS],
          );
        });
      }
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`UPDATE households SET schema_version = $1 WHERE db_name = ANY($2)`, [
          EXPECTED_SCHEMA_VERSION,
          FAMILIES,
        ]),
      );
    }
  });

  it('E2: funções de public ficam sem EXECUTE de PUBLIC e SECURITY DEFINER fora da lista revisada falha fechado', async () => {
    const asProvisioner = async (query: string) => {
      const conn = postgres(urlFor(OK_A, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
      try {
        await conn.unsafe(query);
      } finally {
        await conn.end();
      }
    };
    const canExecute = (role: string, fn: string) =>
      withDb(
        OK_A,
        async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT has_function_privilege(${role}, ${`public.${fn}()`}, 'EXECUTE') AS ok`
          )[0]!.ok,
      );

    try {
      // Volta o padrão do Postgres (EXECUTE para PUBLIC) para provar que o passo grants o tira.
      await withDb(OK_A, (sql) =>
        sql.unsafe(
          `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" GRANT EXECUTE ON FUNCTIONS TO PUBLIC`,
        ),
      );
      await asProvisioner(`CREATE FUNCTION "public"."e2_fn_old"() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
      await asProvisioner(`CREATE FUNCTION "public"."e2_fn_app"() RETURNS int LANGUAGE sql AS 'SELECT 2'`);
      await asProvisioner(`GRANT EXECUTE ON FUNCTION "public"."e2_fn_app"() TO "finah_app"`);
      expect(await canExecute('public', 'e2_fn_old')).toBe(true);

      await withDb(OK_A, (sql) => applyHouseholdDatabasePrivileges(sql));
      expect(await canExecute('public', 'e2_fn_old')).toBe(false);
      expect(await canExecute('finah_app', 'e2_fn_old')).toBe(false);
      expect(await canExecute('finah_admin', 'e2_fn_old')).toBe(false);
      // Fora da lista fechada, EXECUTE de finah_app é zerado; na lista, é mantido.
      expect(await canExecute('finah_app', 'e2_fn_app')).toBe(false);
      await withDb(OK_A, (sql) =>
        applyHouseholdDatabasePrivileges(sql, { appExecuteFunctions: new Set(['public.e2_fn_app()']) }),
      );
      expect(await canExecute('finah_app', 'e2_fn_app')).toBe(true);
      await withDb(OK_A, (sql) => applyHouseholdDatabasePrivileges(sql));
      expect(await canExecute('finah_app', 'e2_fn_app')).toBe(false);

      // Função criada depois do passo grants já nasce sem EXECUTE para PUBLIC.
      await asProvisioner(`CREATE FUNCTION "public"."e2_fn_new"() RETURNS int LANGUAGE sql AS 'SELECT 3'`);
      expect(await canExecute('public', 'e2_fn_new')).toBe(false);

      await asProvisioner(
        `CREATE FUNCTION "public"."e2_definer_probe"() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 4'`,
      );
      await expect(withDb(OK_A, (sql) => applyHouseholdDatabasePrivileges(sql))).rejects.toThrow(
        'Funções SECURITY DEFINER fora da lista revisada: public.e2_definer_probe().',
      );
      // Mesmo na lista revisada, sem search_path fixo reprova (A5).
      await expect(
        withDb(OK_A, (sql) =>
          applyHouseholdDatabasePrivileges(sql, {
            securityDefinerFunctions: new Set(['public.e2_definer_probe()']),
          }),
        ),
      ).rejects.toThrow('Funções SECURITY DEFINER sem search_path fixo: public.e2_definer_probe().');

      // Com search_path fixo e na lista revisada, passa e fica sem EXECUTE para PUBLIC.
      await asProvisioner(
        `ALTER FUNCTION "public"."e2_definer_probe"() SET search_path = pg_catalog, pg_temp`,
      );
      await withDb(OK_A, (sql) =>
        applyHouseholdDatabasePrivileges(sql, {
          securityDefinerFunctions: new Set(['public.e2_definer_probe()']),
        }),
      );
      expect(await canExecute('public', 'e2_definer_probe')).toBe(false);

      // A revisão de uma assinatura não libera uma sobrecarga com o mesmo nome.
      await asProvisioner(
        `CREATE FUNCTION "public"."e2_definer_probe"(int) RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS 'SELECT 5'`,
      );
      await expect(
        withDb(OK_A, (sql) =>
          applyHouseholdDatabasePrivileges(sql, {
            securityDefinerFunctions: new Set(['public.e2_definer_probe()']),
          }),
        ),
      ).rejects.toThrow('Funções SECURITY DEFINER fora da lista revisada: public.e2_definer_probe(integer).');
      await withDb(OK_A, (sql) =>
        applyHouseholdDatabasePrivileges(sql, {
          securityDefinerFunctions: new Set([
            'public.e2_definer_probe()',
            'public.e2_definer_probe(integer)',
          ]),
        }),
      );
      const overloadPublicExecute = await withDb(
        OK_A,
        async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT has_function_privilege('public', 'public.e2_definer_probe(integer)', 'EXECUTE') AS ok`
          )[0]!.ok,
      );
      expect(overloadPublicExecute).toBe(false);
    } finally {
      await withDb(OK_A, (sql) =>
        sql.unsafe(
          `DROP FUNCTION IF EXISTS "public"."e2_fn_old"(), "public"."e2_fn_app"(), "public"."e2_fn_new"(),
                                   "public"."e2_definer_probe"(), "public"."e2_definer_probe"(int)`,
        ),
      );
      await withDb(OK_A, (sql) => applyHouseholdDatabasePrivileges(sql));
    }
  });

  it('E6: identificador Unicode exige revisão e tem o privilégio efetivo conferido no Postgres', async () => {
    const commands = [
      'GRANT SELECT ON TABLE "public"."e6_unicode_probe" TO U&"\\0070ublic";',
      'GRANT SELECT ON TABLE "public"."e6_unicode_probe" TO U&"!0070ublic" UESCAPE \'!\';',
    ];
    for (const command of commands) {
      expect(forbiddenPrivilegeCommands(command)).toEqual([UNICODE_IDENTIFIER]);
    }

    const provisioner = postgres(urlFor(OK_A, ROLES.provisioner, PROV_PASS), {
      max: 1,
      onnotice: () => {},
    });
    const publicCanSelect = () =>
      withDb(
        OK_A,
        async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT has_table_privilege('public', 'public.e6_unicode_probe', 'SELECT') AS ok`
          )[0]!.ok,
      );

    try {
      await withDb(OK_A, (sql) => sql.unsafe(`DROP TABLE IF EXISTS "public"."e6_unicode_probe"`));
      await provisioner.unsafe(`CREATE TABLE "public"."e6_unicode_probe" ("id" int PRIMARY KEY)`);

      for (const command of commands) {
        await provisioner.unsafe(`REVOKE ALL ON TABLE "public"."e6_unicode_probe" FROM PUBLIC`);
        expect(await publicCanSelect()).toBe(false);

        // Prova do comportamento do banco em banco descartável; a guarda acima impede isso numa migração.
        await provisioner.unsafe(command);
        expect(await publicCanSelect()).toBe(true);
      }
    } finally {
      await provisioner.end();
      await withDb(OK_A, (sql) => sql.unsafe(`DROP TABLE IF EXISTS "public"."e6_unicode_probe"`));
    }
  });

  it('E2: outro papel não superusuário (finah_app) é recusado no passo migrate', async () => {
    await expect(
      migrateAllHouseholds(urlFor('postgres', ROLES.app, APP_PASS), { centralDb: CENTRAL }),
    ).rejects.toThrow(`Passo migrate das Famílias precisa rodar como ${ROLES.provisioner}.`);
  });

  it('prepare e grants recusam papel não superusuário, cada um com o próprio rótulo', async () => {
    await expect(prepareAllHouseholds(provisionerUrl(), { centralDb: CENTRAL })).rejects.toThrow(
      'Passo prepare das Famílias precisa rodar como superusuário.',
    );
    await expect(applyAllHouseholdGrants(provisionerUrl(), { centralDb: CENTRAL })).rejects.toThrow(
      'Passo grants das Famílias precisa rodar como superusuário.',
    );
  });

  it('prepare e grants dizem na linha de falha qual dos dois falhou', async () => {
    // Família ativa sem banco: o passo falha só nela.
    const semBanco = 'hh_hhmtest0000h';
    await withDb(CENTRAL, (sql) =>
      sql.unsafe(`INSERT INTO households (db_name, status) VALUES ($1, 'active')`, [semBanco]),
    );
    try {
      for (const [stepName, run] of [
        ['prepare', prepareAllHouseholds],
        ['grants', applyAllHouseholdGrants],
      ] as const) {
        const lines: string[] = [];
        const report = await run(adminUrl(), { centralDb: CENTRAL, log: (l) => lines.push(l) });
        expect(report.failed.map((f) => f.dbName)).toEqual([semBanco]);
        const [falha] = report.failed;
        expect(lines.filter((l) => l.includes(`household=${falha!.householdId} `))).toEqual([
          expect.stringMatching(
            new RegExp(`^\\[households\\] ${stepName} falhou household=\\S+ code=3D000 `),
          ),
        ]);
      }
    } finally {
      await withDb(CENTRAL, (sql) => sql.unsafe(`DELETE FROM households WHERE db_name = $1`, [semBanco]));
    }
  });

  it('E2: grants exige todas as tabelas só na Família com todas as migrações da imagem', async () => {
    const expectedTables = ['users', 'tabela_que_nao_existe'];
    // Vale o registro de migrações do próprio banco, não a versão gravada no central.
    const [last] = await withDb(
      BROKEN,
      (sql) => sql<{ hash: string; created_at: string }[]>`
        DELETE FROM drizzle.__drizzle_migrations
         WHERE created_at = (SELECT max(created_at) FROM drizzle.__drizzle_migrations)
        RETURNING hash, created_at`,
    );
    try {
      const report = await applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL, expectedTables });
      // Migrações em dia: falta tabela, falha fechado.
      expect(report.failed.map((f) => f.dbName)).toEqual([OK_A, BLOCKED]);
      expect(
        report.failed.every((f) => f.error === 'Tabelas da Família ausentes: tabela_que_nao_existe.'),
      ).toBe(true);
      // Família ainda não migrada nesta versão: não exige as tabelas.
      expect(report.applied.map((a) => a.dbName)).toEqual([BROKEN]);
    } finally {
      await withDb(
        BROKEN,
        (sql) => sql`
          INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${last!.hash}, ${last!.created_at})`,
      );
    }
  });

  it('prepare não confere o catálogo nem grava a versão: gatilho da versão anterior passa por prepare → migrate → grants', async () => {
    const tempDir = makeTempMigrationsWithExtra(
      '0099_tira_gatilho_antigo',
      `DROP TRIGGER IF EXISTS "gatilho_antigo" ON "public"."users";--> statement-breakpoint
DROP FUNCTION IF EXISTS "public"."gatilho_antigo"();`,
    );
    const imageVersion = readSchemaVersion(tempDir);
    const options = { centralDb: CENTRAL, migrationsFolder: tempDir };
    const asProvisioner = postgres(urlFor(OK_A, ROLES.provisioner, PROV_PASS), {
      max: 1,
      onnotice: () => {},
    });
    try {
      await asProvisioner.unsafe(
        `CREATE FUNCTION "public"."gatilho_antigo"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`,
      );
      await asProvisioner.unsafe(
        `CREATE TRIGGER "gatilho_antigo" BEFORE UPDATE ON "public"."users" FOR EACH ROW EXECUTE FUNCTION "public"."gatilho_antigo"()`,
      );
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`UPDATE households SET schema_version = NULL WHERE db_name = $1`, [OK_A]),
      );
      // A conferência reprova o gatilho; o prepare passa porque o migrate seguinte ainda vai tirá-lo.
      const reprovado = await applyAllHouseholdGrants(adminUrl(), options);
      expect(reprovado.failed.map((f) => f.dbName)).toEqual([OK_A]);

      expect((await prepareAllHouseholds(adminUrl(), options)).failed).toEqual([]);
      expect((await migrateAllHouseholds(provisionerUrl(), options)).failed).toEqual([]);
      // Com todas as migrações aplicadas, o prepare continua sem gravar a versão: só o grants grava.
      expect((await prepareAllHouseholds(adminUrl(), options)).failed).toEqual([]);
      expect((await versions())[OK_A]).toBeNull();
      expect((await applyAllHouseholdGrants(adminUrl(), options)).failed).toEqual([]);
      expect((await versions())[OK_A]).toBe(imageVersion);
    } finally {
      await asProvisioner.unsafe(`DROP TRIGGER IF EXISTS "gatilho_antigo" ON "public"."users"`);
      await asProvisioner.unsafe(`DROP FUNCTION IF EXISTS "public"."gatilho_antigo"()`);
      await asProvisioner.end();
      await forgetExtraMigration(extraMigrationWhen(tempDir));
      rmSync(tempDir, { recursive: true, force: true });
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`UPDATE households SET schema_version = $1 WHERE db_name = ANY($2)`, [
          EXPECTED_SCHEMA_VERSION,
          FAMILIES,
        ]),
      );
    }
  });

  it('E4: duas execuções paralelas — a 2ª é recusada pela trava no central', async () => {
    const locker = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    const reserved = await locker.reserve();
    try {
      const [row] = await reserved.unsafe<{ locked: boolean }[]>(
        `SELECT pg_try_advisory_lock($1::int4, $2::int4) AS locked`,
        [HOUSEHOLD_MIGRATE_LOCK_KEY[0], HOUSEHOLD_MIGRATE_LOCK_KEY[1]],
      );
      expect(row?.locked).toBe(true);

      await expect(migrateAllHouseholds(provisionerUrl(), { centralDb: CENTRAL })).rejects.toBeInstanceOf(
        HouseholdMigrationLockError,
      );
      await expect(applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL })).rejects.toBeInstanceOf(
        HouseholdMigrationLockError,
      );
    } finally {
      await reserved
        .unsafe(`SELECT pg_advisory_unlock($1::int4, $2::int4)`, [
          HOUSEHOLD_MIGRATE_LOCK_KEY[0],
          HOUSEHOLD_MIGRATE_LOCK_KEY[1],
        ])
        .catch(() => {});
      reserved.release();
      await locker.end();
    }

    // Depois que a trava é liberada, volta a rodar normalmente.
    const ok = await migrateAllHouseholds(provisionerUrl(), { centralDb: CENTRAL });
    expect(ok.failed).toEqual([]);
  });

  it('E4: o passo antigo (migrate.mjs) pega a mesma trava do central e, sem central, roda sem ela', async () => {
    const familyUrl = urlFor(OK_A, ROLES.provisioner, PROV_PASS);
    const locker = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    const reserved = await locker.reserve();
    try {
      await reserved.unsafe(`SELECT pg_advisory_lock($1::int4, $2::int4)`, [
        HOUSEHOLD_MIGRATE_LOCK_KEY[0],
        HOUSEHOLD_MIGRATE_LOCK_KEY[1],
      ]);
      await expect(runMigrate(familyUrl, { centralDb: CENTRAL })).rejects.toBeInstanceOf(
        HouseholdMigrationLockError,
      );
    } finally {
      await reserved
        .unsafe(`SELECT pg_advisory_unlock($1::int4, $2::int4)`, [
          HOUSEHOLD_MIGRATE_LOCK_KEY[0],
          HOUSEHOLD_MIGRATE_LOCK_KEY[1],
        ])
        .catch(() => {});
      reserved.release();
      await locker.end();
    }

    await runMigrate(familyUrl, { centralDb: CENTRAL });
    const lines: string[] = [];
    await runMigrate(familyUrl, { centralDb: 'finah_hhm_sem_central', log: (l) => lines.push(l) });
    expect(lines).toEqual(['[migrate] banco central ausente: seguindo sem a trava das Famílias.']);
    expect(await appliedCount(OK_A)).toBe(MIGRATIONS);
  });

  it('lock_timeout: no banco principal, tabela presa faz o migrate falhar em 5 s (55P03) sem aplicar nada', async () => {
    const tempDir = makeTempMigrationsWithExtra(
      '0099_trava_principal',
      `LOCK TABLE "public"."users" IN SHARE MODE;`,
    );
    const when = extraMigrationWhen(tempDir);
    const holder = postgres(urlFor(OK_A), { max: 1, onnotice: () => {} });
    const reserved = await holder.reserve();
    // Sem o limite, o migrate esperaria para sempre: solta a tabela e o teste falha em vez de travar.
    const solta = setTimeout(() => void reserved.unsafe('ROLLBACK').catch(() => {}), 12_000);
    try {
      await reserved.unsafe('BEGIN');
      await reserved.unsafe(`LOCK TABLE "public"."users" IN ACCESS EXCLUSIVE MODE`);
      const started = Date.now();
      const err = await runMigrate(urlFor(OK_A, ROLES.provisioner, PROV_PASS), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      }).catch((e: unknown) => e);
      expect(Date.now() - started).toBeLessThan(9_000);
      const { code, cause } = (err ?? {}) as { code?: string; cause?: { code?: string } };
      expect(code ?? cause?.code).toBe('55P03');
      expect(await appliedCount(OK_A)).toBe(MIGRATIONS);
    } finally {
      clearTimeout(solta);
      await reserved.unsafe('ROLLBACK').catch(() => {});
      reserved.release();
      await holder.end();
      rmSync(tempDir, { recursive: true, force: true });
      await forgetExtraMigration(when);
    }
  });

  it('E4: o passo antigo só segue sem a trava se o central não existe; outro erro do central para tudo', async () => {
    const semConnect = 'finah_hhm_sem_connect_test';
    const senha = randomBytes(16).toString('hex');
    await admin.unsafe(`DROP ROLE IF EXISTS ${semConnect}`);
    await admin.unsafe(`CREATE ROLE ${semConnect} LOGIN PASSWORD '${senha}'`);
    try {
      const casos = [
        { code: '42501', url: urlFor(CENTRAL, semConnect, senha) },
        { code: '28P01', url: urlFor(CENTRAL, ROLES.provisioner, `${PROV_PASS}x`) },
      ];
      for (const { code, url } of casos) {
        const fn = vi.fn(async () => {});
        const lines: string[] = [];
        await expect(withOptionalCentralLock(url, fn, (l) => lines.push(l))).rejects.toMatchObject({ code });
        expect(fn).not.toHaveBeenCalled();
        expect(lines).toEqual([]);
      }
    } finally {
      await admin.unsafe(`DROP ROLE IF EXISTS ${semConnect}`);
    }
  });

  it('E4: duas rodadas no mesmo banco ao mesmo tempo aplicam a migração de dados uma vez só', async () => {
    await withDb(OK_A, (sql) =>
      sql.unsafe(
        `CREATE TABLE "public"."lw_probe" (x int);
         ALTER TABLE "public"."lw_probe" OWNER TO ${ROLES.provisioner};`,
      ),
    );
    const tempDir = makeTempMigrationsWithExtra(
      '0099_dados_uma_vez',
      `SELECT pg_sleep(0.5);\n--> statement-breakpoint\nINSERT INTO "public"."lw_probe" VALUES (1);`,
    );
    const when = extraMigrationWhen(tempDir);
    const a = postgres(urlFor(OK_A, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    const b = postgres(urlFor(OK_A, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    try {
      await Promise.all([applyHouseholdMigrations(a, tempDir), applyHouseholdMigrations(b, tempDir)]);
      const [row] = await withDb(
        OK_A,
        (sql) => sql<{ rows: number; regs: number }[]>`
          SELECT (SELECT count(*)::int FROM public.lw_probe) AS rows,
                 (SELECT count(*)::int FROM drizzle.__drizzle_migrations WHERE created_at = ${when}) AS regs`,
      );
      expect(row).toEqual({ rows: 1, regs: 1 });
    } finally {
      await a.end();
      await b.end();
      rmSync(tempDir, { recursive: true, force: true });
      await forgetExtraMigration(when);
      await withDb(OK_A, (sql) => sql.unsafe(`DROP TABLE IF EXISTS "public"."lw_probe"`));
    }
  });

  // EDU-171: confere o valor exato na sessão que pede a trava. O tempo medido inclui também
  // conexões e as outras Famílias, por isso tem folga. Sem limite, o ROLLBACK de emergência solta a tabela.
  async function withBlockedMigration(
    db: string,
    table: 'users' | 'accounts',
    run: (dir: string) => Promise<void>,
  ) {
    const dir = makeTempMigrationsWithExtra(
      '0099_trava_tabela',
      `DO $$ BEGIN
         IF (SELECT setting::int FROM pg_settings WHERE name = 'lock_timeout') <> 5000 THEN
           RAISE EXCEPTION 'lock_timeout diferente de 5 s';
         END IF;
       END $$;
       --> statement-breakpoint
       LOCK TABLE public."${table}" IN SHARE MODE;`,
      db === CENTRAL ? 'drizzle-central' : 'drizzle',
    );
    const when = extraMigrationWhen(dir);
    try {
      await withDb(db, async (holder) => {
        await holder.unsafe('BEGIN');
        await holder.unsafe(`LOCK TABLE public."${table}" IN ROW EXCLUSIVE MODE`);
        const release = setTimeout(() => void holder.unsafe('ROLLBACK').catch(() => {}), 12_000);
        try {
          const started = performance.now();
          await run(dir);
          const elapsed = performance.now() - started;
          expect(elapsed).toBeGreaterThanOrEqual(4_800);
          expect(elapsed).toBeLessThan(10_000);
        } finally {
          clearTimeout(release);
          await holder.unsafe('ROLLBACK');
        }
      });
      const rows = await withDb(
        db,
        (sql) => sql`SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at = ${when}`,
      );
      expect(rows).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      if (db === CENTRAL) {
        await withDb(db, (sql) => sql`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${when}`);
      } else {
        await forgetExtraMigration(when);
      }
    }
  }

  it('lock_timeout: a Família presa falha em 5 s (55P03) e o laço segue nas outras', async () => {
    await withBlockedMigration(OK_A, 'users', async (migrationsFolder) => {
      const lines: string[] = [];
      const report = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder,
        log: (l) => lines.push(l),
      });
      expect(report.failed.map((f) => [f.dbName, f.migration, f.code])).toEqual([
        [OK_A, '0099_trava_tabela', '55P03'],
      ]);
      expect(report.migrated.map((m) => m.dbName)).toEqual([BROKEN, BLOCKED]);
      expect(lines.join('\n')).toContain('code=55P03');
    });
  });

  it('lock_timeout: central-setup falha em 5 s (55P03) sem registrar a migração', async () => {
    await withBlockedMigration(CENTRAL, 'accounts', async (migrationsFolder) => {
      await expect(
        runCentralStep('migrate', provisionerUrl(), { dbName: CENTRAL, migrationsFolder }),
      ).rejects.toMatchObject({ migration: '0099_trava_tabela', cause: { code: '55P03' } });
    });
  });

  it('grants com imagem mais antiga que o banco não rebaixa schema_version (comparação pelo journal)', async () => {
    const tempDir = makeTempMigrationsWithExtra('0099_versao_nova', `SELECT 1;`);
    const when = extraMigrationWhen(tempDir);
    try {
      const migrated = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(migrated.failed).toEqual([]);
      const newer = await applyAllHouseholdGrants(adminUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(newer.failed).toEqual([]);
      for (const db of FAMILIES) expect((await versions())[db]).toBe('0099_versao_nova');

      // Rollback só de imagem: a pasta da imagem para em `drizzle/`, o banco já tem a 0099.
      const lines: string[] = [];
      const older = await applyAllHouseholdGrants(adminUrl(), {
        centralDb: CENTRAL,
        log: (l) => lines.push(l),
      });
      expect(older.failed).toEqual([]);
      for (const db of FAMILIES) expect((await versions())[db]).toBe('0099_versao_nova');
      expect(lines.filter((l) => l.includes('manteve schema_version'))).toHaveLength(FAMILIES.length);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      await forgetExtraMigration(when);
    }

    // Banco de volta em `drizzle/`: a mesma imagem grava a versão dela de novo.
    const back = await applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL });
    expect(back.failed).toEqual([]);
    for (const db of FAMILIES) expect((await versions())[db]).toBe(EXPECTED_SCHEMA_VERSION);
  });

  it('E5: classe 22 (valor inválido) não leva a mensagem com o valor da linha ao log', async () => {
    const sensitiveValue = 'valor-linha-22p02';
    const tempDir = makeTempMigrationsWithExtra('0099_erro_tipo', `SELECT '${sensitiveValue}'::int;`);
    const lines: string[] = [];
    try {
      const report = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
        log: (l) => lines.push(l),
      });
      expect(report.failed.map((f) => [f.migration, f.code, f.error])).toEqual(
        FAMILIES.map(() => ['0099_erro_tipo', '22P02', 'mensagem omitida']),
      );
      expect(lines.join('\n')).not.toContain(sensitiveValue);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('E5: erro de migração de dados com detail (valor de linha) não vaza valor, senha nem URL no log', async () => {
    const sensitiveValue = 'segredo-linha-e5@example.com';
    const tempDir = makeTempMigrationsWithExtra(
      '0099_erro_dados_e5',
      `CREATE TABLE "public"."e5_uniq" (email text UNIQUE);
       INSERT INTO "public"."e5_uniq" VALUES ('${sensitiveValue}');
       INSERT INTO "public"."e5_uniq" VALUES ('${sensitiveValue}');`,
    );
    const lines: string[] = [];
    try {
      const report = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
        log: (l) => lines.push(l),
      });
      expect(report.failed).toHaveLength(FAMILIES.length);
      for (const f of report.failed) {
        expect(f.migration).toBe('0099_erro_dados_e5');
        expect(f.code).toBe('23505');
        expect(f.error).not.toContain(sensitiveValue);
      }
      const logText = lines.join('\n');
      expect(logText).toContain('migration=0099_erro_dados_e5');
      expect(logText).toContain('code=23505');
      expect(logText).not.toContain(sensitiveValue);
      expect(logText).not.toContain(PROV_PASS);
      expect(logText).not.toContain('postgres://');
      for (const db of FAMILIES) expect(logText).not.toContain(db);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('E6: cada bloco da migração roda com o ajuste padrão de texto, mesmo se o bloco anterior o mudar', async () => {
    // Com o ajuste desligado, o 2º bloco seria um texto válido; com o ajuste padrão, é texto sem fim (42601).
    const tempDir = makeTempMigrationsWithExtra(
      '0099_ajuste_texto',
      `SET standard_conforming_strings = off;\n--> statement-breakpoint\nSELECT 'x\\' ';`,
    );
    try {
      const report = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
        log: () => {},
      });
      expect(report.failed.map((f) => [f.migration, f.code])).toEqual(
        FAMILIES.map(() => ['0099_ajuste_texto', '42601']),
      );
      for (const db of FAMILIES) expect(await appliedCount(db)).toBe(MIGRATIONS);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('E3: o app (finah_app) não grava a versão no central', async () => {
    const app = postgres(urlFor(CENTRAL, ROLES.app, APP_PASS), { max: 1, onnotice: () => {} });
    try {
      await expect(app.unsafe(`UPDATE households SET schema_version = 'x'`)).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await app.end();
    }
  });

  it('papéis do Finah não têm ADMIN OPTION em nenhum papel do cluster', async () => {
    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM pg_auth_members m
        JOIN pg_roles r ON r.oid = m.member
       WHERE r.rolname IN (${ROLES.provisioner}, ${ROLES.app}, ${ROLES.admin})
         AND m.admin_option
    `;
    expect(row!.n).toBe(0);
  });

  it('catálogo: sem falso positivo com pg-boss inicializado no schema pgboss', async () => {
    const boss = new PgBoss({
      connectionString: urlFor(OK_A, ROLES.app, APP_PASS),
      schema: 'pgboss',
      createSchema: false,
    });
    await boss.start();
    await boss.stop({ graceful: false });

    // Funções e tabelas do pg-boss ficam sem EXECUTE de PUBLIC e passam na conferência fechada.
    await withDb(OK_A, (sql) => applyHouseholdDatabasePrivileges(sql));
    const [openPgBoss] = await withDb(
      OK_A,
      (sql) =>
        sql<{ n: number }[]>`
        SELECT count(*)::int AS n
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'pgboss'
           AND has_function_privilege('public', p.oid, 'EXECUTE')`,
    );
    expect(openPgBoss!.n).toBe(0);
  });

  it('catálogo: permissão a mais do finah_provisioner em pgboss é recusada e o passo de permissões corrige', async () => {
    await withDb(OK_A, async (sql) => {
      const tables = await sql<{ relname: string }[]>`
        SELECT relname FROM pg_class
         WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')`;
      const spec = buildHouseholdCatalogSpec(new Set(tables.map((t) => t.relname)));
      const audit = () => sql.begin('read only', (tx) => verifyDatabaseCatalog(tx, spec));
      await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "finah_app"`);
        await tx.unsafe(`CREATE TABLE "pgboss"."_probe" (id int)`);
        await tx.unsafe(`CREATE SEQUENCE "pgboss"."_probe_seq"`);
        await tx.unsafe(`CREATE FUNCTION "pgboss"."_probe_fn"() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
      });
      try {
        await applyHouseholdDatabasePrivileges(sql);
        for (const statement of [
          `GRANT USAGE ON SCHEMA "pgboss" TO "finah_provisioner"`,
          `GRANT CREATE ON SCHEMA "pgboss" TO "finah_provisioner"`,
          `GRANT SELECT ON "pgboss"."_probe" TO "finah_provisioner"`,
          `GRANT SELECT (id) ON "pgboss"."_probe" TO "finah_provisioner"`,
          `GRANT USAGE ON SEQUENCE "pgboss"."_probe_seq" TO "finah_provisioner"`,
          `GRANT EXECUTE ON FUNCTION "pgboss"."_probe_fn"() TO "finah_provisioner"`,
          ...['SELECT ON TABLES', 'USAGE ON SEQUENCES', 'EXECUTE ON ROUTINES', 'USAGE ON TYPES'].map(
            (what) =>
              `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" GRANT ${what} TO "finah_provisioner"`,
          ),
        ]) {
          await sql.unsafe(statement);
          await expect(audit(), statement).rejects.toThrow('finah_provisioner');
          await applyHouseholdDatabasePrivileges(sql);
          await audit();
        }
      } finally {
        await sql.unsafe(
          `DROP TABLE "pgboss"."_probe"; DROP SEQUENCE "pgboss"."_probe_seq"; DROP FUNCTION "pgboss"."_probe_fn"()`,
        );
      }
    });
  });

  it('catálogo (grants consertou): privilégio extra em public é zerado no passo grants e a versão avança', async () => {
    const tempDir = makeTempMigrationsWithExtra(
      '0099_cat_grants_conserta',
      [
        `GRANT SELECT ON TABLE "public"."users" TO PUBLIC;`,
        `GRANT UPDATE ON TABLE "public"."audit_log" TO "finah_app";`,
        `GRANT SELECT ON TABLE "public"."users" TO U&"\\0070ublic";`,
        `-- ajuste\rGRANT INSERT ON TABLE "public"."users" TO PUBLIC;`,
        `DO 'BEGIN GRANT SELECT ON TABLE "public"."users" TO "finah_admin"; END';`,
      ].join('\n--> statement-breakpoint\n'),
    );
    try {
      const mig = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(mig.failed).toEqual([]);
      // C2: versão ainda não avançou antes do passo grants.
      expect((await versions())[OK_A]).toBe(EXPECTED_SCHEMA_VERSION);

      // Confirma que o privilégio estava presente antes do passo grants.
      const before = await withDb(
        OK_A,
        async (sql) =>
          (
            await sql<{ pub: boolean; upd: boolean; adm: boolean }[]>`
            SELECT has_table_privilege('public', 'public.users', 'SELECT') AS pub,
                   has_table_privilege('finah_app', 'public.audit_log', 'UPDATE') AS upd,
                   has_table_privilege('finah_admin', 'public.users', 'SELECT') AS adm`
          )[0]!,
      );
      expect(before).toEqual({ pub: true, upd: true, adm: true });

      const grants = await applyAllHouseholdGrants(adminUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(grants.failed).toEqual([]);
      expect((await versions())[OK_A]).toBe('0099_cat_grants_conserta');

      // Privilégios sumiram no catálogo.
      const after = await withDb(
        OK_A,
        async (sql) =>
          (
            await sql<{ pub: boolean; upd: boolean; adm: boolean }[]>`
            SELECT has_table_privilege('public', 'public.users', 'SELECT') AS pub,
                   has_table_privilege('finah_app', 'public.audit_log', 'UPDATE') AS upd,
                   has_table_privilege('finah_admin', 'public.users', 'SELECT') AS adm`
          )[0]!,
      );
      expect(after).toEqual({ pub: false, upd: false, adm: false });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      for (const db of FAMILIES) {
        await withDb(db, (sql) =>
          sql.unsafe(
            `DELETE FROM "drizzle"."__drizzle_migrations" WHERE id NOT IN (
               SELECT id FROM "drizzle"."__drizzle_migrations" ORDER BY created_at ASC LIMIT $1
             )`,
            [MIGRATIONS],
          ),
        );
      }
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`UPDATE households SET schema_version = $1 WHERE db_name = ANY($2)`, [
          EXPECTED_SCHEMA_VERSION,
          FAMILIES,
        ]),
      );
    }
  });

  it('catálogo (conferência reprovou): item fora da lista sai com 1, versão não avança, resíduo permanece e outras Famílias seguem', async () => {
    // Injeta problemas só em BROKEN (schema extra, SECURITY DEFINER em drizzle, default ACL fora de public,
    // large object, view, regra pg_rewrite e gatilho não listado) e confirma que OK_A e BLOCKED avançam enquanto
    // BROKEN falha, não avança a versão e mantém o resíduo no banco (C2/C3).
    const cases: {
      name: string;
      setup: (sql: postgres.Sql) => Promise<void>;
      cleanup: (sql: postgres.Sql) => Promise<void>;
      residueCheck: (sql: postgres.Sql) => Promise<boolean>;
      expectedError: string;
    }[] = [
      {
        name: 'schema extra',
        setup: async (sql) => {
          await sql.unsafe(`CREATE SCHEMA "cat_extra_schema" AUTHORIZATION "finah_provisioner"`);
        },
        cleanup: async (sql) => {
          await sql.unsafe(`DROP SCHEMA IF EXISTS "cat_extra_schema" CASCADE`);
        },
        residueCheck: async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cat_extra_schema') AS ok`
          )[0]!.ok,
        expectedError: 'Schemas fora da lista permitida: cat_extra_schema.',
      },
      {
        name: 'SECURITY DEFINER em drizzle',
        setup: async (sql) => {
          await sql.unsafe(
            `CREATE FUNCTION "drizzle"."cat_definer"() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS 'SELECT 1'`,
          );
          await sql.unsafe(`ALTER FUNCTION "drizzle"."cat_definer"() OWNER TO "finah_provisioner"`);
        },
        cleanup: async (sql) => {
          await sql.unsafe(`DROP FUNCTION IF EXISTS "drizzle"."cat_definer"()`);
        },
        residueCheck: async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname = 'drizzle' AND p.proname = 'cat_definer'
            ) AS ok`
          )[0]!.ok,
        expectedError: 'Funções SECURITY DEFINER fora da lista revisada: drizzle.cat_definer().',
      },
      {
        name: 'default ACL para PUBLIC fora de public',
        setup: async (sql) => {
          await sql.unsafe(
            `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "drizzle" GRANT SELECT ON TABLES TO PUBLIC`,
          );
        },
        cleanup: async (sql) => {
          await sql.unsafe(
            `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "drizzle" REVOKE ALL ON TABLES FROM PUBLIC`,
          );
        },
        residueCheck: async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_default_acl d
                JOIN pg_namespace n ON n.oid = d.defaclnamespace
               CROSS JOIN LATERAL aclexplode(d.defaclacl) a
               WHERE n.nspname = 'drizzle' AND a.grantee = 0
            ) AS ok`
          )[0]!.ok,
        expectedError: 'Privilégios padrão fora da lista permitida',
      },
      {
        name: 'large object com GRANT a PUBLIC',
        setup: async (sql) => {
          await sql.unsafe(`SELECT lo_create(990001)`);
          await sql.unsafe(`ALTER LARGE OBJECT 990001 OWNER TO "finah_provisioner"`);
          await sql.unsafe(`GRANT SELECT ON LARGE OBJECT 990001 TO PUBLIC`);
        },
        cleanup: async (sql) => {
          await sql.unsafe(
            `SELECT lo_unlink(990001) WHERE EXISTS (SELECT 1 FROM pg_largeobject_metadata WHERE oid = 990001)`,
          );
        },
        residueCheck: async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_largeobject_metadata WHERE oid = 990001) AS ok`
          )[0]!.ok,
        expectedError: 'Large objects fora da lista permitida',
      },
      {
        name: 'view em public',
        setup: async (sql) => {
          await sql.unsafe(`CREATE VIEW "public"."cat_view_probe" AS SELECT 1 AS v`);
          await sql.unsafe(`ALTER VIEW "public"."cat_view_probe" OWNER TO "finah_provisioner"`);
        },
        cleanup: async (sql) => {
          await sql.unsafe(`DROP VIEW IF EXISTS "public"."cat_view_probe"`);
        },
        residueCheck: async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public' AND c.relname = 'cat_view_probe'
            ) AS ok`
          )[0]!.ok,
        expectedError: 'Views ou tabelas externas fora da lista permitida: public.cat_view_probe.',
      },
      {
        name: 'regra pg_rewrite em tabela comum (A2)',
        setup: async (sql) => {
          await sql.unsafe(
            `CREATE RULE "cat_rule_probe" AS ON INSERT TO "public"."audit_log" DO INSTEAD NOTHING`,
          );
        },
        cleanup: async (sql) => {
          await sql.unsafe(`DROP RULE IF EXISTS "cat_rule_probe" ON "public"."audit_log"`);
        },
        residueCheck: async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_rewrite WHERE rulename = 'cat_rule_probe') AS ok`
          )[0]!.ok,
        expectedError: 'Regras de reescrita não permitidas: public.audit_log.cat_rule_probe.',
      },
      {
        name: 'gatilho não listado em tabela (A6)',
        setup: async (sql) => {
          await sql.unsafe(
            `CREATE FUNCTION "public"."cat_trg_fn"() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'`,
          );
          await sql.unsafe(
            `CREATE TRIGGER "cat_trg_probe" BEFORE INSERT ON "public"."audit_log" FOR EACH ROW EXECUTE FUNCTION "public"."cat_trg_fn"()`,
          );
        },
        cleanup: async (sql) => {
          await sql.unsafe(`DROP TRIGGER IF EXISTS "cat_trg_probe" ON "public"."audit_log"`);
          await sql.unsafe(`DROP FUNCTION IF EXISTS "public"."cat_trg_fn"()`);
        },
        residueCheck: async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cat_trg_probe' AND NOT tgisinternal) AS ok`
          )[0]!.ok,
        expectedError: 'Gatilhos fora da lista permitida: public.audit_log.cat_trg_probe.',
      },
      {
        name: 'extensão fora da lista (A3)',
        setup: async (sql) => {
          await sql.unsafe(`CREATE EXTENSION "citext" SCHEMA "public"`);
        },
        cleanup: async (sql) => {
          await sql.unsafe(`DROP EXTENSION IF EXISTS "citext"`);
        },
        residueCheck: async (sql) =>
          (
            await sql<{ ok: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'citext') AS ok`
          )[0]!.ok,
        expectedError: 'Extensões fora da lista permitida: citext.',
      },
    ];

    const tempDir = makeTempMigrationsWithExtra('0099_cat_reprova', `SELECT 1;`);
    try {
      // Aplica a migração em todas as Famílias (sem avançar versão).
      const mig = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(mig.failed).toEqual([]);

      for (const c of cases) {
        // Reseta versão no central para confirmar quem avança e quem fica parado.
        await withDb(CENTRAL, (sql) =>
          sql.unsafe(`UPDATE households SET schema_version = $1 WHERE db_name = ANY($2)`, [
            EXPECTED_SCHEMA_VERSION,
            FAMILIES,
          ]),
        );
        await withDb(BROKEN, c.setup);
        try {
          const report = await applyAllHouseholdGrants(adminUrl(), {
            centralDb: CENTRAL,
            migrationsFolder: tempDir,
          });
          expect(
            report.applied.map((a) => a.dbName),
            c.name,
          ).toEqual([OK_A, BLOCKED]);
          expect(
            report.failed.map((f) => f.dbName),
            c.name,
          ).toEqual([BROKEN]);
          expect(report.failed[0]!.error, c.name).toContain(c.expectedError);

          // C2: versão avançou só nas Famílias que passaram; BROKEN fica na antiga.
          const vers = await versions();
          expect(vers[OK_A], c.name).toBe('0099_cat_reprova');
          expect(vers[BLOCKED], c.name).toBe('0099_cat_reprova');
          expect(vers[BROKEN], c.name).toBe(EXPECTED_SCHEMA_VERSION);

          // C3: o resíduo continua no banco até correção explícita.
          expect(await withDb(BROKEN, c.residueCheck), c.name).toBe(true);

          // CLI devolve código 1 quando qualquer Família falha no grants.
          const exitCode = await runHouseholdsCli(
            'grants',
            { DATABASE_URL: adminUrl() },
            { grants: async () => report },
          );
          expect(exitCode, c.name).toBe(1);
        } finally {
          await withDb(BROKEN, c.cleanup);
        }
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      for (const db of FAMILIES) {
        await withDb(db, (sql) =>
          sql.unsafe(
            `DELETE FROM "drizzle"."__drizzle_migrations" WHERE id NOT IN (
               SELECT id FROM "drizzle"."__drizzle_migrations" ORDER BY created_at ASC LIMIT $1
             )`,
            [MIGRATIONS],
          ),
        );
      }
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`UPDATE households SET schema_version = $1 WHERE db_name = ANY($2)`, [
          EXPECTED_SCHEMA_VERSION,
          FAMILIES,
        ]),
      );
      await applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL });
    }
  });

  it('catálogo (combinado): o que o grants zera fica zerado mesmo quando a conferência reprova', async () => {
    // Migração com GRANT a PUBLIC em tabela de public + schema extra: o grants zera o GRANT (commit próprio),
    // a conferência reprova pelo schema, a versão não avança e o schema extra continua (C2/C3).
    const tempDir = makeTempMigrationsWithExtra(
      '0099_cat_combinado',
      [`GRANT UPDATE ON TABLE "public"."audit_log" TO PUBLIC;`, `CREATE SCHEMA "cat_combo_schema";`].join(
        '\n--> statement-breakpoint\n',
      ),
    );
    const privs = (db: string) =>
      withDb(
        db,
        async (sql) =>
          (
            await sql<{ pub: boolean; app: boolean; schema: boolean }[]>`
            SELECT has_table_privilege('public', 'public.audit_log', 'UPDATE') AS pub,
                   has_table_privilege('finah_app', 'public.audit_log', 'UPDATE') AS app,
                   EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cat_combo_schema') AS schema`
          )[0]!,
      );
    try {
      const mig = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(mig.failed).toEqual([]);
      expect(await privs(OK_A)).toEqual({ pub: true, app: true, schema: true });

      const report = await applyAllHouseholdGrants(adminUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(report.applied).toEqual([]);
      expect(report.failed.map((f) => f.dbName)).toEqual(FAMILIES);
      for (const f of report.failed) {
        expect(f.error).toContain('Schemas fora da lista permitida: cat_combo_schema.');
      }

      const vers = await versions();
      for (const db of FAMILIES) {
        expect(vers[db], db).toBe(EXPECTED_SCHEMA_VERSION);
        expect(await privs(db), db).toEqual({ pub: false, app: false, schema: true });
      }

      const exitCode = await runHouseholdsCli(
        'grants',
        { DATABASE_URL: adminUrl() },
        { grants: async () => report },
      );
      expect(exitCode).toBe(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      for (const db of FAMILIES) {
        await withDb(db, async (sql) => {
          await sql.unsafe(`DROP SCHEMA IF EXISTS "cat_combo_schema" CASCADE`);
          await sql.unsafe(
            `DELETE FROM "drizzle"."__drizzle_migrations" WHERE id NOT IN (
               SELECT id FROM "drizzle"."__drizzle_migrations" ORDER BY created_at ASC LIMIT $1
             )`,
            [MIGRATIONS],
          );
        });
      }
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`UPDATE households SET schema_version = $1 WHERE db_name = ANY($2)`, [
          EXPECTED_SCHEMA_VERSION,
          FAMILIES,
        ]),
      );
      await applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL });
    }
  });

  it('catálogo (conferência direta): reprova cada forma de abertura sem limpeza prévia', async () => {
    // Garante estado limpo antes e lê as tabelas reais de public.
    await withDb(OK_A, (sql) => applyHouseholdDatabasePrivileges(sql));
    const existingPublicTables = await withDb(
      OK_A,
      async (sql) =>
        new Set(
          (
            await sql<{ relname: string }[]>`
            SELECT c.relname
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`
          ).map((r) => r.relname),
        ),
    );
    const baseSpec = () => buildHouseholdCatalogSpec(existingPublicTables);
    await withDb(OK_A, (sql) => verifyDatabaseCatalog(sql, baseSpec()));

    const checkInRollback = async (
      name: string,
      mutate: (tx: postgres.TransactionSql) => Promise<void>,
      expectedError: string,
    ) => {
      await withDb(OK_A, async (sql) => {
        let auditErr: unknown;
        await sql
          .begin(async (tx) => {
            await mutate(tx);
            try {
              await verifyDatabaseCatalog(tx, baseSpec());
            } catch (err) {
              auditErr = err;
            }
            throw new Error('rollback');
          })
          .catch(() => {});
        expect(auditErr, `esperava reprovação em: ${name}`).toBeInstanceOf(Error);
        expect((auditErr as Error).message, name).toContain(expectedError);
      });
    };

    await checkInRollback(
      'GRANT a PUBLIC em tabela',
      async (tx) => {
        await tx.unsafe(`GRANT SELECT ON TABLE "public"."users" TO PUBLIC`);
      },
      'Privilégios de tabelas ou colunas fora da lista esperada',
    );

    await checkInRollback(
      'GRANT a PUBLIC em tabela com U&',
      async (tx) => {
        await tx.unsafe(`GRANT SELECT ON TABLE "public"."users" TO U&"\\0070ublic"`);
      },
      'Privilégios de tabelas ou colunas fora da lista esperada',
    );

    await checkInRollback(
      'GRANT a PUBLIC em tabela via texto sem standard_conforming_strings',
      async (tx) => {
        await tx.unsafe(`SET LOCAL standard_conforming_strings = off`);
        await tx.unsafe(`SELECT 'a\\' '; GRANT SELECT ON TABLE "public"."users" TO PUBLIC; -- '`);
      },
      'Privilégios de tabelas ou colunas fora da lista esperada',
    );

    await checkInRollback(
      'GRANT a PUBLIC em tabela após \\r em comentário',
      async (tx) => {
        await tx.unsafe(`-- nota\rGRANT SELECT ON TABLE "public"."users" TO PUBLIC`);
      },
      'Privilégios de tabelas ou colunas fora da lista esperada',
    );

    await checkInRollback(
      'GRANT a PUBLIC em tabela via DO entre aspas',
      async (tx) => {
        await tx.unsafe(`DO 'BEGIN GRANT SELECT ON TABLE "public"."users" TO PUBLIC; END'`);
      },
      'Privilégios de tabelas ou colunas fora da lista esperada',
    );

    await checkInRollback(
      'GRANT a PUBLIC em sequência',
      async (tx) => {
        await tx.unsafe(`CREATE SEQUENCE "public"."cat_seq_probe"`);
        await tx.unsafe(`ALTER SEQUENCE "public"."cat_seq_probe" OWNER TO "finah_provisioner"`);
        await tx.unsafe(`GRANT SELECT ON SEQUENCE "public"."cat_seq_probe" TO PUBLIC`);
      },
      'Privilégios de sequências fora da lista esperada',
    );

    await checkInRollback(
      'GRANT a PUBLIC em coluna',
      async (tx) => {
        await tx.unsafe(`GRANT SELECT ("id") ON TABLE "public"."users" TO PUBLIC`);
      },
      'Privilégios de tabelas ou colunas fora da lista esperada',
    );

    await checkInRollback(
      'GRANT a PUBLIC em schema',
      async (tx) => {
        await tx.unsafe(`GRANT USAGE ON SCHEMA "public" TO PUBLIC`);
      },
      'Privilégios de schema fora da lista esperada',
    );

    await checkInRollback(
      'função com proacl NULL (padrão aberto a PUBLIC)',
      async (tx) => {
        await tx.unsafe(`CREATE FUNCTION "public"."cat_null_acl"() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
        await tx.unsafe(`ALTER FUNCTION "public"."cat_null_acl"() OWNER TO "finah_provisioner"`);
      },
      'Privilégios de funções fora da lista esperada',
    );

    await checkInRollback(
      'GRANT EXECUTE explícito a PUBLIC em função',
      async (tx) => {
        await tx.unsafe(`CREATE FUNCTION "public"."cat_pub_fn"() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
        await tx.unsafe(`ALTER FUNCTION "public"."cat_pub_fn"() OWNER TO "finah_provisioner"`);
        await tx.unsafe(`GRANT EXECUTE ON FUNCTION "public"."cat_pub_fn"() TO PUBLIC`);
      },
      'Privilégios de funções fora da lista esperada',
    );

    await checkInRollback(
      'GRANT EXECUTE extra ao finah_app em função fora da lista',
      async (tx) => {
        await tx.unsafe(`CREATE FUNCTION "public"."cat_app_fn"() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
        await tx.unsafe(`ALTER FUNCTION "public"."cat_app_fn"() OWNER TO "finah_provisioner"`);
        await tx.unsafe(`REVOKE ALL ON FUNCTION "public"."cat_app_fn"() FROM PUBLIC`);
        await tx.unsafe(`GRANT EXECUTE ON FUNCTION "public"."cat_app_fn"() TO "finah_app"`);
      },
      'Privilégios de funções fora da lista esperada',
    );

    await checkInRollback(
      'GRANT UPDATE em audit_log ao finah_app',
      async (tx) => {
        await tx.unsafe(`GRANT UPDATE ON TABLE "public"."audit_log" TO "finah_app"`);
      },
      'Privilégios de tabelas ou colunas fora da lista esperada',
    );

    await checkInRollback(
      'ALTER DEFAULT PRIVILEGES TO PUBLIC',
      async (tx) => {
        await tx.unsafe(
          `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "public" GRANT SELECT ON TABLES TO PUBLIC`,
        );
      },
      'Privilégios padrão fora da lista permitida',
    );

    await checkInRollback(
      'tabela com dono finah_app em public (A1)',
      async (tx) => {
        await tx.unsafe(`CREATE TABLE "public"."cat_owner_probe" (id int)`);
        await tx.unsafe(`ALTER TABLE "public"."cat_owner_probe" OWNER TO "finah_app"`);
      },
      'Donos de objetos fora da lista esperada: class:public.cat_owner_probe(finah_app)',
    );

    await checkInRollback(
      'datacl com TEMPORARY para PUBLIC (A4)',
      async (tx) => {
        await tx.unsafe(`GRANT TEMPORARY ON DATABASE "${OK_A}" TO PUBLIC`);
      },
      'Privilégios do banco fora da lista esperada',
    );

    await checkInRollback(
      'datacl com CONNECT para PUBLIC (A4)',
      async (tx) => {
        await tx.unsafe(`GRANT CONNECT ON DATABASE "${OK_A}" TO PUBLIC`);
      },
      'Privilégios do banco fora da lista esperada',
    );

    await checkInRollback(
      'FDW não permitido (A3)',
      async (tx) => {
        await tx.unsafe(`CREATE FOREIGN DATA WRAPPER "cat_fdw_probe"`);
      },
      'Objetos externos não permitidos: fdw:cat_fdw_probe.',
    );

    await checkInRollback(
      'user mapping não permitido (A3)',
      async (tx) => {
        await tx.unsafe(`CREATE FOREIGN DATA WRAPPER "cat_fdw_probe"`);
        await tx.unsafe(`CREATE SERVER "cat_srv_probe" FOREIGN DATA WRAPPER "cat_fdw_probe"`);
        await tx.unsafe(`CREATE USER MAPPING FOR "finah_app" SERVER "cat_srv_probe"`);
      },
      'user_mapping:',
    );

    // Sem superusuário (finah_provisioner): a conferência roda sem 42501 e ainda vê o user mapping.
    await withDb(OK_A, async (sql) => {
      let auditErr: unknown;
      await sql
        .begin(async (tx) => {
          await tx.unsafe(`CREATE FOREIGN DATA WRAPPER "cat_fdw_probe"`);
          await tx.unsafe(`CREATE SERVER "cat_srv_probe" FOREIGN DATA WRAPPER "cat_fdw_probe"`);
          await tx.unsafe(`CREATE USER MAPPING FOR "finah_app" SERVER "cat_srv_probe"`);
          await tx.unsafe(`SET LOCAL ROLE "${ROLES.provisioner}"`);
          try {
            await verifyDatabaseCatalog(tx, baseSpec());
          } catch (err) {
            auditErr = err;
          }
          throw new Error('rollback');
        })
        .catch(() => {});
      expect(auditErr).toBeInstanceOf(Error);
      expect((auditErr as Error).message).toContain('user_mapping:');
    });
  });

  it('catálogo: conferência roda como finah_provisioner (sem superusuário) e aprova Família limpa', async () => {
    await withDb(OK_A, (sql) => applyHouseholdDatabasePrivileges(sql));
    const prov = postgres(urlFor(OK_A, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    try {
      const [who] = await prov<
        { is_superuser: string }[]
      >`SELECT current_setting('is_superuser') AS is_superuser`;
      expect(who?.is_superuser).toBe('off');
      const existing = new Set(
        (
          await prov<{ relname: string }[]>`
            SELECT c.relname
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`
        ).map((r) => r.relname),
      );
      await prov.begin('read only', (tx) => verifyDatabaseCatalog(tx, buildHouseholdCatalogSpec(existing)));
    } finally {
      await prov.end();
    }
  });

  it('EDU-136: Família restaurada de dump anterior a uma migração que cria tabela passa com 1 up só (prepare → migrate → grants)', async () => {
    // Imagem nova: drizzle/ + uma migração que cria tabela. O dump restaurado é de antes dela (só drizzle/).
    const tempDir = makeTempMigrationsWithExtra(
      '0099_tabela_nova_restauro',
      `CREATE TABLE "public"."restore_probe" ("id" uuid PRIMARY KEY);`,
    );
    const imageVersion = readSchemaVersion(tempDir);
    // A tabela nova faz parte do schema da imagem: a conferência fechada a exige.
    const expectedTables = [...HOUSEHOLD_SCHEMA_TABLES, 'restore_probe'];
    try {
      // Como o restauro deixa o banco: criado de novo pelo superusuário, sem CONNECT para os papéis do Finah.
      // Com `--no-owner`, todos os objetos ficam do superusuário.
      await createRestrictedDatabase(admin, RESTORED_NO_OWNER);
      await withDb(RESTORED_NO_OWNER, (sql) => applyHouseholdMigrations(sql, 'drizzle'));
      // Com os donos do dump: objetos do provisioner, mas ainda sem CONNECT para ele no banco novo.
      await createRestrictedDatabase(admin, RESTORED_OWNER);
      await withDb(RESTORED_OWNER, async (sql) => {
        await sql.unsafe(`GRANT CONNECT, CREATE ON DATABASE ${RESTORED_OWNER} TO "finah_provisioner"`);
        await sql.unsafe(`ALTER SCHEMA "public" OWNER TO "finah_provisioner"`);
      });
      const prov = postgres(urlFor(RESTORED_OWNER, ROLES.provisioner, PROV_PASS), {
        max: 1,
        onnotice: () => {},
      });
      try {
        await applyHouseholdMigrations(prov, 'drizzle');
      } finally {
        await prov.end();
      }
      await withDb(RESTORED_OWNER, (sql) =>
        sql.unsafe(`REVOKE ALL ON DATABASE ${RESTORED_OWNER} FROM "finah_provisioner"`),
      );
      // O central já diz a versão da imagem nova (só a Família voltou no tempo).
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(
          `INSERT INTO households (db_name, status, schema_version) VALUES ($1, 'active', $3), ($2, 'active', $3)`,
          [RESTORED_OWNER, RESTORED_NO_OWNER, imageVersion],
        ),
      );

      // Um `up`: os três passos do bloco das Famílias do serviço migrate, uma vez cada.
      const prepareLines: string[] = [];
      const prepared = await prepareAllHouseholds(adminUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
        expectedTables,
        log: (l) => prepareLines.push(l),
      });
      expect(prepared.failed).toEqual([]);
      expect(prepareLines.length).toBeGreaterThan(0);
      expect(prepareLines.every((l) => l.startsWith('[households] prepare ok household='))).toBe(true);
      const migrated = await migrateAllHouseholds(provisionerUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
      });
      expect(migrated.failed).toEqual([]);
      const granted = await applyAllHouseholdGrants(adminUrl(), {
        centralDb: CENTRAL,
        migrationsFolder: tempDir,
        expectedTables,
      });
      expect(granted.failed).toEqual([]);

      for (const db of RESTORED) {
        expect(await appliedCount(db)).toBe(MIGRATIONS + 1);
        const [p] = await withDb(
          db,
          (sql) =>
            sql<
              { owner: string; sel: boolean; ins: boolean; upd: boolean; del: boolean; audit_upd: boolean }[]
            >`
            SELECT (SELECT r.rolname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
                     WHERE c.oid = 'public.restore_probe'::regclass) AS owner,
                   has_table_privilege('finah_app', 'public.restore_probe', 'SELECT') AS sel,
                   has_table_privilege('finah_app', 'public.restore_probe', 'INSERT') AS ins,
                   has_table_privilege('finah_app', 'public.restore_probe', 'UPDATE') AS upd,
                   has_table_privilege('finah_app', 'public.restore_probe', 'DELETE') AS del,
                   has_table_privilege('finah_app', 'public.audit_log', 'UPDATE') AS audit_upd`,
        );
        expect(p).toEqual({
          owner: ROLES.provisioner,
          sel: true,
          ins: true,
          upd: true,
          del: true,
          audit_upd: false,
        });
      }
      expect((await versions())[RESTORED_OWNER]).toBe(imageVersion);
      expect((await versions())[RESTORED_NO_OWNER]).toBe(imageVersion);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`DELETE FROM households WHERE db_name = ANY($1)`, [RESTORED]),
      );
      for (const db of RESTORED) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      // As outras Famílias também receberam a migração extra: volta ao estado de `drizzle/`.
      for (const db of FAMILIES) {
        await withDb(db, async (sql) => {
          await sql.unsafe(`DROP TABLE IF EXISTS "public"."restore_probe"`);
          await sql.unsafe(
            `DELETE FROM "drizzle"."__drizzle_migrations" WHERE id NOT IN (
               SELECT id FROM "drizzle"."__drizzle_migrations" ORDER BY created_at ASC LIMIT $1
             )`,
            [MIGRATIONS],
          );
        });
      }
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`UPDATE households SET schema_version = $1 WHERE db_name = ANY($2)`, [
          EXPECTED_SCHEMA_VERSION,
          FAMILIES,
        ]),
      );
    }
  });
});
