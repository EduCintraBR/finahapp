/**
 * Provas em Postgres real de que o banco central aceita o schema `pgboss` da fila do worker (EDU-170): aceito quando
 * existe, nunca exigido, com `finah_app` como único dono e sem acesso para mais ninguém.
 * Usa `DATABASE_URL` (superusuário) e bancos temporários próprios, apagados ao terminar.
 */
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PgBoss } from 'pg-boss';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type CatalogAuditSpec, verifyDatabaseCatalog } from '@/db/catalog-audit';
import { applyCentralGrants, buildCentralCatalogSpec, SYSTEM_DATABASES } from '@/db/central';
import { runCentralStep } from '@/db/central-setup';
import { applyRoles, ROLES } from '@/db/roles';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_cpgboss_central_test';
const FAMILY = 'finah_cpgboss_family_test';
const TEST_DBS = [CENTRAL, FAMILY];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const QUEUE = 'edu170-prova';

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

/** Os três passos do deploy no central (dist/central.mjs). */
async function centralSteps(migrationsFolder?: string): Promise<void> {
  await runCentralStep('prepare', urlFor(FAMILY), { dbName: CENTRAL });
  await runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PROV_PASS), {
    dbName: CENTRAL,
    migrationsFolder,
  });
  await runCentralStep('grants', urlFor(FAMILY), { dbName: CENTRAL });
}

/** Sobe o pg-boss como o worker (`finah_app`, sem criar schema) e passa um trabalho pela fila. */
async function runQueueOnce(): Promise<void> {
  const boss = new PgBoss({
    connectionString: urlFor(CENTRAL, ROLES.app, APP_PASS),
    schema: 'pgboss',
    createSchema: false,
  });
  const errors: unknown[] = [];
  boss.on('error', (err) => errors.push(err));
  await boss.start();
  try {
    await boss.createQueue(QUEUE);
    const id = await boss.send(QUEUE, { prova: true });
    const jobs = await boss.fetch(QUEUE);
    expect(jobs.map((j) => ({ id: j.id, data: j.data }))).toEqual([{ id, data: { prova: true } }]);
    await boss.complete(QUEUE, id!);
  } finally {
    await boss.stop({ graceful: false });
  }
  expect(errors).toEqual([]);
}

/**
 * Donos e permissões de tudo que existe em `pgboss`, mais os privilégios padrão do banco. Permissão nula vale o padrão do
 * Postgres: o primeiro REVOKE só a escreve por extenso, sem mudar quem tem acesso.
 */
async function queueSnapshot(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ entry: string }[]>`
    SELECT format('schema %s %s %s', n.nspname, pg_get_userbyid(n.nspowner),
                  COALESCE(n.nspacl, acldefault('n', n.nspowner))) AS entry
      FROM pg_namespace n WHERE n.nspname = 'pgboss'
    UNION ALL
    SELECT format('class %s %s %s', c.relname, pg_get_userbyid(c.relowner),
                  COALESCE(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner)))
      FROM pg_class c WHERE c.relnamespace = to_regnamespace('pgboss')
    UNION ALL
    SELECT format('proc %s %s %s', p.oid::regprocedure, pg_get_userbyid(p.proowner),
                  COALESCE(p.proacl, acldefault('f', p.proowner)))
      FROM pg_proc p WHERE p.pronamespace = to_regnamespace('pgboss')
    UNION ALL
    SELECT format('default %s %s %s %s', pg_get_userbyid(d.defaclrole), d.defaclnamespace, d.defaclobjtype, d.defaclacl)
      FROM pg_default_acl d
    ORDER BY 1
  `;
  return rows.map((r) => r.entry);
}

/** Especificação do central com as tabelas e colunas que o banco tem agora. */
async function currentSpec(sql: postgres.Sql): Promise<CatalogAuditSpec> {
  const rows = await sql<{ relname: string; attname: string }[]>`
    SELECT c.relname, a.attname
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  `;
  const columnsOf = new Map<string, Set<string>>();
  for (const r of rows) columnsOf.set(r.relname, (columnsOf.get(r.relname) ?? new Set()).add(r.attname));
  return buildCentralCatalogSpec(columnsOf);
}

/**
 * Versão seguinte do central, com tabelas que esta ainda não conhece, por cima de `drizzle-central/`.
 * `IF NOT EXISTS`: o teste continua valendo depois que as migrações de verdade entrarem.
 */
function nextVersionMigrations(): string {
  const dir = mkdtempSync(join(tmpdir(), 'finah-cpgboss-'));
  cpSync('drizzle-central', dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  const last = journal.entries.at(-1)!;
  const tag = '0099_next_version';
  journal.entries.push({
    idx: last.idx + 1,
    version: last.version,
    when: last.when + 10_000,
    tag,
    breakpoints: true,
  });
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  writeFileSync(
    join(dir, `${tag}.sql`),
    [
      `CREATE TABLE IF NOT EXISTS "central_meta" ("key" varchar(60) PRIMARY KEY, "set_at" timestamptz DEFAULT now() NOT NULL);`,
      `CREATE TABLE IF NOT EXISTS "account_audit" ("id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY, "account_id" uuid NOT NULL, "action" varchar(60) NOT NULL, "after" jsonb, "created_at" timestamptz DEFAULT now() NOT NULL);`,
    ].join('\n--> statement-breakpoint\n'),
  );
  return dir;
}

describe('banco central com a fila do worker em pgboss (EDU-170)', () => {
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let systemDbsToRestore: string[] = [];

  /** Muda o banco numa transação desfeita no fim e devolve o erro da conferência (ou `undefined` se passou). */
  async function auditAfter(mutate: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<unknown> {
    const spec = await currentSpec(central);
    const undo = new Error('rollback');
    let auditErr: unknown;
    await central
      .begin(async (tx) => {
        await mutate(tx);
        await verifyDatabaseCatalog(tx, spec).catch((err: unknown) => {
          auditErr = err;
        });
        throw undo;
      })
      .catch((err: unknown) => {
        if (err !== undo) throw err;
      });
    return auditErr;
  }

  /** Objetos de prova em `pgboss`, criados por `finah_app` como o pg-boss faria. */
  async function createProbes(tx: postgres.TransactionSql): Promise<void> {
    await tx.unsafe(`SET LOCAL ROLE "finah_app"`);
    await tx.unsafe(`CREATE TABLE "pgboss"."_probe" (id int)`);
    await tx.unsafe(`CREATE SEQUENCE "pgboss"."_probe_seq"`);
    await tx.unsafe(`CREATE TYPE "pgboss"."_probe_type" AS ENUM ('a')`);
    await tx.unsafe(`CREATE FUNCTION "pgboss"."_probe_fn"() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
    await tx.unsafe(`RESET ROLE`);
  }

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of TEST_DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    // O passo `prepare` tira o CONNECT de PUBLIC dos bancos do sistema: o afterAll devolve, para não mexer no cluster.
    const open = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${admin([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')
    `;
    systemDbsToRestore = open.map((r) => r.datname);

    await admin.unsafe(`CREATE DATABASE ${FAMILY}`);
    const family = postgres(urlFor(FAMILY), { max: 1, onnotice: () => {} });
    try {
      await applyRoles(family, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
    } finally {
      await family.end();
    }
    await centralSteps();
    central = postgres(urlFor(CENTRAL), { max: 2, onnotice: () => {} });
    await runQueueOnce();
  });

  afterAll(async () => {
    await central?.end({ timeout: 5 }).catch(() => {});
    if (admin) {
      for (const db of TEST_DBS) {
        await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
      }
      for (const db of systemDbsToRestore) {
        await admin.unsafe(`GRANT CONNECT, TEMPORARY ON DATABASE "${db}" TO PUBLIC`).catch(() => {});
      }
      await admin.end({ timeout: 5 }).catch(() => {});
    }
  });

  it('central sem o schema pgboss também passa: ele é aceito, não exigido', async () => {
    expect(await auditAfter((tx) => tx.unsafe(`DROP SCHEMA "pgboss" CASCADE`))).toBeUndefined();
  });

  it('com a fila em uso, reaplicar as permissões duas vezes passa, não muda a fila e ela segue funcionando', async () => {
    const before = await queueSnapshot(central);
    // Sem isto o teste passaria com o schema vazio.
    expect(before.filter((e) => e.startsWith('class ')).length).toBeGreaterThan(0);
    expect(before.filter((e) => e.startsWith('proc ')).length).toBeGreaterThan(0);
    await applyCentralGrants(central, { requireAllTables: true });
    await applyCentralGrants(central, { requireAllTables: true });
    expect(await queueSnapshot(central)).toEqual(before);
    await runQueueOnce();
  });

  it('dono diferente de finah_app é recusado: schema vazio, tabela, sequência, função e tipo', async () => {
    for (const owner of [ROLES.provisioner, ROLES.admin]) {
      const emptySchema = await auditAfter(async (tx) => {
        await tx.unsafe(`DROP SCHEMA "pgboss" CASCADE`);
        await tx.unsafe(`CREATE SCHEMA "pgboss" AUTHORIZATION "${owner}"`);
      });
      expect(String(emptySchema), `schema ${owner}`).toContain(
        `Donos de objetos fora da lista esperada: schema:pgboss(${owner}).`,
      );
      for (const [alter, item] of [
        [`TABLE "pgboss"."_probe"`, 'class:pgboss._probe'],
        [`SEQUENCE "pgboss"."_probe_seq"`, 'class:pgboss._probe_seq'],
        [`FUNCTION "pgboss"."_probe_fn"()`, 'proc:pgboss._probe_fn()'],
        [`TYPE "pgboss"."_probe_type"`, 'type:pgboss._probe_type'],
      ]) {
        const err = await auditAfter(async (tx) => {
          await createProbes(tx);
          await tx.unsafe(`ALTER ${alter} OWNER TO "${owner}"`);
        });
        expect(String(err), `${item} ${owner}`).toContain('Donos de objetos fora da lista esperada');
        expect(String(err), `${item} ${owner}`).toContain(`${item}(${owner})`);
      }
    }
  });

  it('permissão a mais em pgboss é recusada por tipo, para PUBLIC, finah_admin e finah_provisioner', async () => {
    // Controle: os objetos de prova, sozinhos, passam.
    expect(await auditAfter(createProbes)).toBeUndefined();

    for (const grantee of ['PUBLIC', ROLES.admin, ROLES.provisioner]) {
      const to = grantee === 'PUBLIC' ? 'PUBLIC' : `"${grantee}"`;
      for (const [statement, entry] of [
        [`GRANT USAGE ON SCHEMA "pgboss" TO ${to}`, `pgboss|${grantee}|USAGE`],
        [`GRANT CREATE ON SCHEMA "pgboss" TO ${to}`, `pgboss|${grantee}|CREATE`],
        [`GRANT SELECT ON "pgboss"."_probe" TO ${to}`, `pgboss._probe|${grantee}|SELECT`],
        [`GRANT SELECT (id) ON "pgboss"."_probe" TO ${to}`, `pgboss._probe(id)|${grantee}|SELECT`],
        [`GRANT USAGE ON SEQUENCE "pgboss"."_probe_seq" TO ${to}`, `pgboss._probe_seq|${grantee}|USAGE`],
        [
          `GRANT EXECUTE ON FUNCTION "pgboss"."_probe_fn"() TO ${to}`,
          `pgboss._probe_fn()|${grantee}|EXECUTE`,
        ],
        [
          `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" GRANT SELECT ON TABLES TO ${to}`,
          `finah_app|pgboss|r|${grantee}|SELECT`,
        ],
      ] as const) {
        const err = await auditAfter(async (tx) => {
          await createProbes(tx);
          await tx.unsafe(statement);
        });
        expect(err, statement).toBeInstanceOf(Error);
        expect((err as Error).message, statement).toContain(entry);
      }
    }
  });

  it('permissão a mais em pgboss: a conferência recusa e reaplicar as permissões corrige, por tipo e por papel', async () => {
    const spec = await currentSpec(central);
    const audit = () => central.begin('read only', (tx) => verifyDatabaseCatalog(tx, spec));
    await central.begin((tx) => createProbes(tx));
    try {
      await applyCentralGrants(central, { requireAllTables: true });
      const clean = await queueSnapshot(central);
      for (const grantee of ['PUBLIC', `"${ROLES.admin}"`, `"${ROLES.provisioner}"`]) {
        for (const statement of [
          `GRANT USAGE ON SCHEMA "pgboss" TO ${grantee}`,
          `GRANT CREATE ON SCHEMA "pgboss" TO ${grantee}`,
          `GRANT SELECT ON "pgboss"."_probe" TO ${grantee}`,
          `GRANT SELECT (id) ON "pgboss"."_probe" TO ${grantee}`,
          `GRANT USAGE ON SEQUENCE "pgboss"."_probe_seq" TO ${grantee}`,
          `GRANT EXECUTE ON FUNCTION "pgboss"."_probe_fn"() TO ${grantee}`,
          ...['SELECT ON TABLES', 'USAGE ON SEQUENCES', 'EXECUTE ON ROUTINES', 'USAGE ON TYPES'].map(
            (what) =>
              `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_app" IN SCHEMA "pgboss" GRANT ${what} TO ${grantee}`,
          ),
        ]) {
          await central.unsafe(statement);
          await expect(audit(), statement).rejects.toThrow();
          await applyCentralGrants(central, { requireAllTables: true });
          expect(await queueSnapshot(central), statement).toEqual(clean);
        }
      }
    } finally {
      await central.unsafe(
        `DROP TABLE "pgboss"."_probe"; DROP SEQUENCE "pgboss"."_probe_seq";
         DROP FUNCTION "pgboss"."_probe_fn"(); DROP TYPE "pgboss"."_probe_type"`,
      );
    }
  });

  it('privilégio padrão dado por outro papel só é recusado: a correção é manual', async () => {
    const statement = (verb: string) =>
      `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "pgboss" ${verb} "finah_admin"`;
    await central.unsafe(statement('GRANT SELECT ON TABLES TO'));
    try {
      await expect(applyCentralGrants(central, { requireAllTables: true })).rejects.toThrow(
        'finah_provisioner|pgboss|r|finah_admin|SELECT',
      );
    } finally {
      await central.unsafe(statement('REVOKE ALL ON TABLES FROM'));
    }
    await applyCentralGrants(central, { requireAllTables: true });
  });

  it('schema pgboss com outro dono: a conferência recusa e reaplicar as permissões devolve ao finah_app', async () => {
    const spec = await currentSpec(central);
    await central.unsafe(`ALTER SCHEMA "pgboss" OWNER TO "finah_provisioner"`);
    await expect(central.begin('read only', (tx) => verifyDatabaseCatalog(tx, spec))).rejects.toThrow(
      'schema:pgboss(finah_provisioner)',
    );
    await applyCentralGrants(central, { requireAllTables: true });
    const [row] = await central<{ owner: string }[]>`
      SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'pgboss'
    `;
    expect(row!.owner).toBe(ROLES.app);
    await runQueueOnce();
  });

  it('view e função SECURITY DEFINER em pgboss são recusadas; schema desconhecido também', async () => {
    for (const [statement, expectedError] of [
      [
        `CREATE VIEW "pgboss"."_probe_view" AS SELECT 1 AS n`,
        'Views ou tabelas externas fora da lista permitida: pgboss._probe_view.',
      ],
      [
        `ALTER FUNCTION "pgboss"."_probe_fn"() SECURITY DEFINER`,
        'Funções SECURITY DEFINER fora da lista revisada: pgboss._probe_fn().',
      ],
      [
        `CREATE SCHEMA "pgboss_extra" AUTHORIZATION "finah_app"`,
        'Schemas fora da lista permitida: pgboss_extra.',
      ],
    ] as const) {
      const err = await auditAfter(async (tx) => {
        await createProbes(tx);
        await tx.unsafe(statement);
        if (statement.startsWith('CREATE VIEW')) {
          await tx.unsafe(`ALTER VIEW "pgboss"."_probe_view" OWNER TO "finah_app"`);
        }
      });
      expect(String(err), statement).toContain(expectedError);
    }
  });

  it('republicar esta versão sobre um central que já tem as tabelas da versão seguinte e a fila passa', async () => {
    const dir = nextVersionMigrations();
    try {
      // Estado que a versão seguinte deixa: migração aplicada, permissões dela e a fila em uso.
      await runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PROV_PASS), {
        dbName: CENTRAL,
        migrationsFolder: dir,
      });
      await central.unsafe(`GRANT SELECT ON "central_meta", "account_audit" TO "finah_app"`);
      await central.unsafe(
        `GRANT INSERT ("account_id", "action", "after") ON "account_audit" TO "finah_app"`,
      );
      const before = await queueSnapshot(central);

      await centralSteps();

      expect(await queueSnapshot(central)).toEqual(before);
      const [tables] = await central<{ meta: boolean; audit: boolean }[]>`
        SELECT to_regclass('public.central_meta') IS NOT NULL AS meta,
               to_regclass('public.account_audit') IS NOT NULL AS audit
      `;
      expect(tables).toEqual({ meta: true, audit: true });
      await runQueueOnce();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
