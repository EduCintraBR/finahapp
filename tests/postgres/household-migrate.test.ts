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
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyCentralGrants, createRestrictedDatabase } from '@/db/central';
import { runCentralStep } from '@/db/central-setup';
import {
  applyAllHouseholdGrants,
  applyHouseholdDatabasePrivileges,
  applyHouseholdMigrations,
  HOUSEHOLD_MIGRATE_LOCK_KEY,
  HOUSEHOLD_SCHEMA_TABLES,
  HouseholdMigrationLockError,
  migrateAllHouseholds,
  prepareAllHouseholds,
} from '@/db/household-migrate';
import { applyRoles, ROLES } from '@/db/roles';
import { EXPECTED_SCHEMA_VERSION, householdNeedsMaintenance, readSchemaVersion } from '@/db/schema-version';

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

/** Cria uma cópia de `drizzle/` em `/tmp` com uma migração adicional no fim do journal. */
function makeTempMigrationsWithExtra(tag: string, sqlBody: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'finah-hhm-'));
  cpSync('drizzle', dir, { recursive: true });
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
    expect((await versions())[BROKEN]).toBe(EXPECTED_SCHEMA_VERSION);

    const grantsSecond = await applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL });
    expect(grantsSecond.failed).toEqual([]);
    expect(grantsSecond.applied.map((a) => a.dbName)).toEqual([OK_A, BROKEN, BLOCKED]);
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

  it('E2: grants exige todas as tabelas só na Família com schema_version igual ao da imagem', async () => {
    const expectedTables = ['users', 'tabela_que_nao_existe'];
    await withDb(CENTRAL, (sql) =>
      sql.unsafe(`UPDATE households SET schema_version = NULL WHERE db_name = $1`, [BROKEN]),
    );
    try {
      const report = await applyAllHouseholdGrants(adminUrl(), { centralDb: CENTRAL, expectedTables });
      // Versão igual à da imagem: falta tabela, falha fechado.
      expect(report.failed.map((f) => f.dbName)).toEqual([OK_A, BLOCKED]);
      expect(
        report.failed.every((f) => f.error === 'Tabelas da Família ausentes: tabela_que_nao_existe.'),
      ).toBe(true);
      // Versão diferente (Família ainda não migrada nesta versão): não exige as tabelas.
      expect(report.applied.map((a) => a.dbName)).toEqual([BROKEN]);
    } finally {
      await withDb(CENTRAL, (sql) =>
        sql.unsafe(`UPDATE households SET schema_version = $1 WHERE db_name = $2`, [
          EXPECTED_SCHEMA_VERSION,
          BROKEN,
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
