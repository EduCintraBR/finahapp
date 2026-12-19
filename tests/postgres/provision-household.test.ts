/**
 * Provisionar o banco de uma Família em Postgres real (EDU-87, F1-8a): como `finah_provisioner`, sem superusuário.
 * Bancos temporários próprios, apagados ao terminar (só aqui, como superusuário de teste).
 */
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyDatabaseCatalog } from '@/db/catalog-audit';
import { createRestrictedDatabase } from '@/db/central';
import { buildHouseholdCatalogSpec, HOUSEHOLD_MIGRATE_LOCK_KEY } from '@/db/household-migrate';
import { ProvisionHouseholdError, provisionHouseholdDatabase } from '@/db/provision-household';
import { applyRoles, ROLES } from '@/db/roles';
import { EXPECTED_SCHEMA_VERSION } from '@/db/schema-version';
import { seedCategories } from '@/db/seed-data';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_prov_central_test';
const HAPPY = 'hh_provtest0000a';
const BROKEN = 'hh_provtest0000b';
const OTHER_OWNER = 'hh_provtest0000c';
const LOCKED = 'hh_provtest0000d';
const SUPER = 'hh_provtest0000e';
const BAD_CATALOG = 'hh_provtest0000f';
const NO_CONNECTIONS = 'hh_provtest0000g';
const TEST_DBS = [CENTRAL, HAPPY, BROKEN, OTHER_OWNER, LOCKED, SUPER, BAD_CATALOG, NO_CONNECTIONS];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const CATEGORY_COUNT = seedCategories.EXPENSE.length + seedCategories.INCOME.length;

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

const provisionerUrl = () => urlFor(CENTRAL, ROLES.provisioner, PROV_PASS);

/** Cópia de `drizzle/` em `/tmp` com uma migração extra no fim do journal. */
function makeTempMigrationsWithExtra(tag: string, sqlBody: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'finah-prov-'));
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

async function catchProvisionError(p: Promise<unknown>): Promise<ProvisionHouseholdError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(ProvisionHouseholdError);
    return err as ProvisionHouseholdError;
  }
  throw new Error('esperava falha no provisionamento');
}

interface DbState {
  exists: boolean;
  owner: string | null;
  publicConnect: boolean;
  adminConnect: boolean;
  appConnect: boolean;
}

const dbState = (dbName: string) =>
  withDb('postgres', async (sql) => {
    const [row] = await sql<{ owner: string }[]>`
      SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = ${dbName}`;
    if (!row)
      return { exists: false, owner: null, publicConnect: false, adminConnect: false, appConnect: false };
    const [p] = await sql<{ pub: boolean; adm: boolean; app: boolean }[]>`
      SELECT has_database_privilege('public', ${dbName}, 'CONNECT') AS pub,
             has_database_privilege(${ROLES.admin}, ${dbName}, 'CONNECT') AS adm,
             has_database_privilege(${ROLES.app}, ${dbName}, 'CONNECT') AS app`;
    return {
      exists: true,
      owner: row.owner,
      publicConnect: p!.pub,
      adminConnect: p!.adm,
      appConnect: p!.app,
    } satisfies DbState;
  });

async function expectClosedCatalog(dbName: string): Promise<void> {
  await withDb(dbName, async (sql) => {
    const tables = new Set(
      (
        await sql<{ relname: string }[]>`
          SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`
      ).map((r) => r.relname),
    );
    await sql.begin('read only', (tx) => verifyDatabaseCatalog(tx, buildHouseholdCatalogSpec(tables)));
  });
}

const categoryCount = (dbName: string) =>
  withDb(
    dbName,
    async (sql) => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM categories`)[0]!.n,
  );

describe('provisionar banco de Família, Postgres real (EDU-87 · F1-8a)', () => {
  let admin: postgres.Sql;

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of TEST_DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    // Central só como ponto de entrada e trava: papéis aplicados, provisioner com CONNECT.
    await createRestrictedDatabase(admin, CENTRAL);
    await withDb(CENTRAL, (sql) =>
      applyRoles(sql, { appPassword: APP_PASS, provisionerPassword: PROV_PASS }),
    );
  });

  afterAll(async () => {
    for (const db of TEST_DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.end();
  });

  it('recusa nome inválido antes de conectar', async () => {
    // Porta 1: se tentasse conectar, o erro viria do passo connect, não do validate.
    const unreachable = 'postgres://finah_provisioner:x@127.0.0.1:1/finah_central';
    for (const name of [
      'Bad-Name',
      'hh x',
      'hh;drop',
      '',
      'postgres',
      'template0',
      'template1',
      'finah_central',
      CENTRAL,
      // Válidos para o migrate (nome antigo da Família 1), mas não para banco novo.
      'finah',
      'finah_x',
      'hh_',
    ]) {
      const err = await catchProvisionError(
        provisionHouseholdDatabase(unreachable, { dbName: name, centralDb: CENTRAL }),
      );
      expect(err.step, name).toBe('validate');
      expect(err.message, name).toBe('Nome de banco inválido.');
    }
  });

  it('recusa rodar como superusuário e não cria o banco', async () => {
    const err = await catchProvisionError(
      provisionHouseholdDatabase(urlFor(CENTRAL), { dbName: SUPER, centralDb: CENTRAL }),
    );
    expect(err.step).toBe('connect');
    expect(err.message).toContain('não pode rodar como superusuário');
    expect((await dbState(SUPER)).exists).toBe(false);
  });

  it('caminho feliz: cria fechado, app conecta, PUBLIC e finah_admin não, catálogo confere', async () => {
    const lines: string[] = [];
    const result = await provisionHouseholdDatabase(provisionerUrl(), {
      dbName: HAPPY,
      centralDb: CENTRAL,
      householdId: 'hh-test-a',
      log: (l) => lines.push(l),
    });
    expect(result).toEqual({ dbName: HAPPY, created: true, schemaVersion: EXPECTED_SCHEMA_VERSION });

    expect(await dbState(HAPPY)).toEqual({
      exists: true,
      owner: ROLES.provisioner,
      publicConnect: false,
      adminConnect: false,
      appConnect: true,
    });

    const app = postgres(urlFor(HAPPY, ROLES.app, APP_PASS), { max: 1, onnotice: () => {} });
    try {
      const [who] = await app<{ u: string }[]>`SELECT current_user AS u`;
      expect(who?.u).toBe(ROLES.app);
      expect(await app<{ n: number }[]>`SELECT count(*)::int AS n FROM categories`).toEqual([
        { n: CATEGORY_COUNT },
      ]);
      await expect(app`UPDATE audit_log SET entity = entity`).rejects.toMatchObject({ code: '42501' });
    } finally {
      await app.end();
    }

    await withDb(HAPPY, async (sql) => {
      const [s] = await sql<{ pgboss: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'pgboss') AS pgboss`;
      expect(s?.pgboss).toBe(false);
    });
    await expectClosedCatalog(HAPPY);
    expect(await categoryCount(HAPPY)).toBe(CATEGORY_COUNT);

    // G8: log só com householdId, passo e código; sem nome do banco, URL ou senha.
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(l).toContain('household=hh-test-a');
      expect(l).not.toContain(HAPPY);
      expect(l).not.toContain(PROV_PASS);
      expect(l).not.toContain('postgres://');
    }

    // Rodar de novo é idempotente: não recria, não duplica categorias.
    const again = await provisionHouseholdDatabase(provisionerUrl(), { dbName: HAPPY, centralDb: CENTRAL });
    expect(again.created).toBe(false);
    expect(await categoryCount(HAPPY)).toBe(CATEGORY_COUNT);
    await expectClosedCatalog(HAPPY);
  });

  it('falha no meio deixa o banco fechado e a nova tentativa termina com o catálogo certo', async () => {
    const tag = '9999_falha_provision_teste';
    const brokenDir = makeTempMigrationsWithExtra(tag, 'SELECT 1/0;');
    const lines: string[] = [];
    try {
      const err = await catchProvisionError(
        provisionHouseholdDatabase(provisionerUrl(), {
          dbName: BROKEN,
          centralDb: CENTRAL,
          migrationsFolder: brokenDir,
          householdId: 'hh-test-b',
          log: (l) => lines.push(l),
        }),
      );
      expect(err.step).toBe('migrate');
      expect(err.migration).toBe(tag);
      expect(err.code).toBe('22012');
      expect(err.message).toBe('mensagem omitida');
      expect(lines.join('\n')).not.toContain(PROV_PASS);
    } finally {
      rmSync(brokenDir, { recursive: true, force: true });
    }

    // Sem DROP: o banco fica, fechado para PUBLIC e finah_admin desde antes da migração (G2, G7).
    expect(await dbState(BROKEN)).toEqual({
      exists: true,
      owner: ROLES.provisioner,
      publicConnect: false,
      adminConnect: false,
      appConnect: true,
    });

    const retry = await provisionHouseholdDatabase(provisionerUrl(), { dbName: BROKEN, centralDb: CENTRAL });
    expect(retry).toEqual({ dbName: BROKEN, created: false, schemaVersion: EXPECTED_SCHEMA_VERSION });
    await expectClosedCatalog(BROKEN);
    expect(await categoryCount(BROKEN)).toBe(CATEGORY_COUNT);
  });

  it('catálogo fora da lista: falha no passo verify e o banco fica fechado', async () => {
    const dir = makeTempMigrationsWithExtra(
      '9999_catalogo_provision_teste',
      `CREATE FUNCTION public.fora_da_lista() RETURNS int LANGUAGE sql SECURITY DEFINER
         SET search_path = pg_catalog AS 'SELECT 1';`,
    );
    const lines: string[] = [];
    try {
      const err = await catchProvisionError(
        provisionHouseholdDatabase(provisionerUrl(), {
          dbName: BAD_CATALOG,
          centralDb: CENTRAL,
          migrationsFolder: dir,
          householdId: 'hh-test-f',
          log: (l) => lines.push(l),
        }),
      );
      expect(err.step).toBe('verify');
      expect(err.message).toContain('SECURITY DEFINER fora da lista revisada');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(lines.some((l) => l.includes('passo=privileges ok'))).toBe(true);
    expect(lines.some((l) => l.includes('passo=verify ok'))).toBe(false);
    expect(await dbState(BAD_CATALOG)).toEqual({
      exists: true,
      owner: ROLES.provisioner,
      publicConnect: false,
      adminConnect: false,
      appConnect: true,
    });
  });

  it('erro do Postgres que cita o banco sai sem o nome dele no log e na mensagem', async () => {
    await admin.unsafe(
      `CREATE DATABASE ${NO_CONNECTIONS} OWNER ${ROLES.provisioner} TEMPLATE template0 ALLOW_CONNECTIONS false`,
    );
    const lines: string[] = [];
    const err = await catchProvisionError(
      provisionHouseholdDatabase(provisionerUrl(), {
        dbName: NO_CONNECTIONS,
        centralDb: CENTRAL,
        householdId: 'hh-test-g',
        log: (l) => lines.push(l),
      }),
    );
    expect(err.step).toBe('migrate');
    expect(err.code).toBe('55000');
    expect(err.message).toContain('[REDACTED]');
    expect(err.message).not.toContain(NO_CONNECTIONS);
    expect(lines.join('\n')).toContain('passo=migrate');
    expect(lines.join('\n')).not.toContain(NO_CONNECTIONS);
  });

  it('banco que já existe com outro dono é recusado sem ser tocado', async () => {
    await admin.unsafe(`CREATE DATABASE ${OTHER_OWNER} TEMPLATE template0`);
    const before = await dbState(OTHER_OWNER);
    const err = await catchProvisionError(
      provisionHouseholdDatabase(provisionerUrl(), { dbName: OTHER_OWNER, centralDb: CENTRAL }),
    );
    expect(err.step).toBe('create');
    expect(err.message).toBe('Banco da Família já existe com outro dono.');
    expect(await dbState(OTHER_OWNER)).toEqual(before);
    expect(before.publicConnect).toBe(true);
    await withDb(OTHER_OWNER, async (sql) => {
      const [r] = await sql<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'drizzle'`;
      expect(r?.n).toBe(0);
    });
  });

  it('trava ocupada no central: recusa sem criar o banco', async () => {
    const holder = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });
    try {
      await holder.unsafe(`SELECT pg_advisory_lock($1::int4, $2::int4)`, [...HOUSEHOLD_MIGRATE_LOCK_KEY]);
      const err = await catchProvisionError(
        provisionHouseholdDatabase(provisionerUrl(), { dbName: LOCKED, centralDb: CENTRAL }),
      );
      expect(err.code).toBe('LOCK_BUSY');
      expect((await dbState(LOCKED)).exists).toBe(false);
    } finally {
      await holder.end();
    }
  });
});
