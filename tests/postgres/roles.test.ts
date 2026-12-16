/**
 * Provas em Postgres real dos papéis e privilégios mínimos criados por `src/db/roles.ts` (EDU-76).
 * Usa `TEST_DATABASE_URL` (superuser, só Postgres local) num banco temporário isolado (`finah_roles_test`) e apaga ao
 * terminar.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { PgBoss } from 'pg-boss';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '@/db/client';
import { applyRoles, ROLES } from '@/db/roles';

// Preenchido pelo preparo (`setup.ts`) a partir de TEST_DATABASE_URL.
const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error(
    'test:roles precisa de TEST_DATABASE_URL apontando para um Postgres local de teste (superusuário).',
  );
}

const TEST_DB = 'finah_roles_test';
const FRESH_DB = 'finah_roles_fresh_test';
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

function pgErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

async function expectInsufficientPrivilege(fn: () => Promise<unknown>): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught, 'esperava recusa de permissão pelo Postgres').toBeDefined();
  expect(pgErrorCode(caught)).toBe('42501');
}

async function takeSnapshot(sql: postgres.Sql) {
  const roles = await sql`
    SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
           rolcanlogin, rolreplication, rolbypassrls
      FROM pg_roles
     WHERE rolname IN ('finah_app', 'finah_provisioner', 'finah_admin')
     ORDER BY rolname
  `;
  const auth = await sql`
    SELECT rolname, rolpassword
      FROM pg_authid
     WHERE rolname IN ('finah_app', 'finah_provisioner', 'finah_admin')
     ORDER BY rolname
  `;
  const dbAcl = await sql`
    SELECT datname, datacl::text[] AS datacl
      FROM pg_database
     WHERE datname = current_database()
  `;
  const schemas = await sql`
    SELECT n.nspname, pg_get_userbyid(n.nspowner) AS owner, n.nspacl::text[] AS acl
      FROM pg_namespace n
     WHERE n.nspname IN ('public', 'drizzle', 'pgboss')
     ORDER BY n.nspname
  `;
  const classes = await sql`
    SELECT n.nspname, c.relname, c.relkind::text AS relkind,
           pg_get_userbyid(c.relowner) AS owner, c.relacl::text[] AS acl
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'drizzle', 'pgboss')
       AND c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S')
     ORDER BY n.nspname, c.relname
  `;
  const types = await sql`
    SELECT n.nspname, t.typname, pg_get_userbyid(t.typowner) AS owner
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname IN ('public', 'drizzle', 'pgboss')
       AND t.typtype IN ('e', 'd', 'r')
     ORDER BY n.nspname, t.typname
  `;
  const procs = await sql`
    SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS args,
           pg_get_userbyid(p.proowner) AS owner
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'drizzle', 'pgboss')
     ORDER BY n.nspname, p.proname, args
  `;
  const tableGrants = await sql`
    SELECT grantee, table_schema, table_name, privilege_type
      FROM information_schema.role_table_grants
     WHERE table_schema IN ('public', 'drizzle', 'pgboss')
       AND grantee IN ('PUBLIC', 'finah_app', 'finah_provisioner', 'finah_admin')
     ORDER BY grantee, table_schema, table_name, privilege_type
  `;
  const defaultAcl = await sql`
    SELECT pg_get_userbyid(d.defaclrole) AS role,
           n.nspname AS schema,
           d.defaclobjtype::text AS objtype,
           d.defaclacl::text[] AS acl
      FROM pg_default_acl d
      JOIN pg_namespace n ON n.oid = d.defaclnamespace
     WHERE n.nspname = 'public'
     ORDER BY role, schema, objtype
  `;
  return { roles, auth, dbAcl, schemas, classes, types, procs, tableGrants, defaultAcl };
}

describe('papéis e privilégios do Postgres (EDU-76)', () => {
  let admin: postgres.Sql;
  let superDb: postgres.Sql;
  let appDb: postgres.Sql;
  let provDb: postgres.Sql;
  let seedUserId: string;
  let seedCategoryId: string;
  let seedAccountId: string;

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${FRESH_DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${TEST_DB}`);

    // Aplica migrações reais como superusuário (cenário de banco já existente).
    const { db, client } = createDb(urlFor(TEST_DB), { max: 1 });
    try {
      await migrate(db, { migrationsFolder: 'drizzle' });
    } finally {
      await client.end();
    }

    superDb = postgres(urlFor(TEST_DB), { max: 2, onnotice: () => {} });

    // Simula objetos pré-existentes no schema `pgboss` criados anteriormente pelo superusuário.
    await superDb.unsafe(`CREATE SCHEMA IF NOT EXISTS pgboss`);
    await superDb.unsafe(`CREATE TYPE pgboss.legacy_state AS ENUM ('created', 'completed')`);
    await superDb.unsafe(`CREATE TABLE pgboss.legacy_job (id serial primary key, state pgboss.legacy_state)`);
    await superDb.unsafe(`CREATE FUNCTION pgboss.legacy_ping() RETURNS integer LANGUAGE sql AS 'SELECT 1'`);

    // Dados fictícios mínimos para satisfazer as FKs e checks de `transactions`.
    const [u] = await superDb<{ id: string }[]>`
      INSERT INTO public.users (name, email, password_hash)
      VALUES ('Teste', 'teste@roles.invalid', 'hash-ficticio')
      RETURNING id
    `;
    seedUserId = u!.id;
    const [cat] = await superDb<{ id: string }[]>`
      INSERT INTO public.categories (name, kind)
      VALUES ('Categoria teste', 'EXPENSE')
      RETURNING id
    `;
    seedCategoryId = cat!.id;
    const [acc] = await superDb<{ id: string }[]>`
      INSERT INTO public.bank_accounts (name, kind, is_primary, opening_balance_cents, opening_balance_date)
      VALUES ('Conta teste', 'CHECKING', true, 0, '2026-12-01')
      RETURNING id
    `;
    seedAccountId = acc!.id;

    await applyRoles(superDb, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });

    appDb = postgres(urlFor(TEST_DB, ROLES.app, APP_PASS), { max: 2, onnotice: () => {} });
    provDb = postgres(urlFor(TEST_DB, ROLES.provisioner, PROV_PASS), { max: 2, onnotice: () => {} });
  });

  afterAll(async () => {
    await appDb?.end({ timeout: 5 }).catch(() => {});
    await provDb?.end({ timeout: 5 }).catch(() => {});
    await superDb?.end({ timeout: 5 }).catch(() => {});
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`).catch(() => {});
      await admin.unsafe(`DROP DATABASE IF EXISTS ${FRESH_DB} WITH (FORCE)`).catch(() => {});
      await admin.end({ timeout: 5 }).catch(() => {});
    }
  });

  it('cria os três papéis com atributos exatos e senhas em SCRAM-SHA-256', async () => {
    const roles = await superDb<
      {
        rolname: string;
        rolsuper: boolean;
        rolcreatedb: boolean;
        rolcreaterole: boolean;
        rolcanlogin: boolean;
        rolbypassrls: boolean;
        rolreplication: boolean;
      }[]
    >`
      SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, rolbypassrls, rolreplication
        FROM pg_roles
       WHERE rolname IN ('finah_app', 'finah_provisioner', 'finah_admin')
       ORDER BY rolname
    `;
    expect(roles).toEqual([
      {
        rolname: 'finah_admin',
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolcanlogin: false,
        rolbypassrls: false,
        rolreplication: false,
      },
      {
        rolname: 'finah_app',
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolcanlogin: true,
        rolbypassrls: false,
        rolreplication: false,
      },
      {
        rolname: 'finah_provisioner',
        rolsuper: false,
        rolcreatedb: true,
        rolcreaterole: false,
        rolcanlogin: true,
        rolbypassrls: false,
        rolreplication: false,
      },
    ]);

    const auth = await superDb<{ rolname: string; rolpassword: string | null }[]>`
      SELECT rolname, rolpassword
        FROM pg_authid
       WHERE rolname IN ('finah_app', 'finah_provisioner', 'finah_admin')
       ORDER BY rolname
    `;
    const byName = Object.fromEntries(auth.map((r) => [r.rolname, r.rolpassword]));
    expect(byName.finah_admin).toBeNull();
    expect(byName.finah_app).toMatch(/^SCRAM-SHA-256\$\d+:/);
    expect(byName.finah_provisioner).toMatch(/^SCRAM-SHA-256\$\d+:/);
    expect(byName.finah_app).not.toContain(APP_PASS);
    expect(byName.finah_provisioner).not.toContain(PROV_PASS);
  });

  it('restringe CONNECT só a finah_app e finah_provisioner (sem PUBLIC nem finah_admin)', async () => {
    const [priv] = await superDb<
      {
        pub_connect: boolean;
        admin_connect: boolean;
        app_connect: boolean;
        app_create: boolean;
        prov_connect: boolean;
        prov_create: boolean;
      }[]
    >`
      SELECT
        has_database_privilege('public', current_database(), 'CONNECT') AS pub_connect,
        has_database_privilege('finah_admin', current_database(), 'CONNECT') AS admin_connect,
        has_database_privilege('finah_app', current_database(), 'CONNECT') AS app_connect,
        has_database_privilege('finah_app', current_database(), 'CREATE') AS app_create,
        has_database_privilege('finah_provisioner', current_database(), 'CONNECT') AS prov_connect,
        has_database_privilege('finah_provisioner', current_database(), 'CREATE') AS prov_create
    `;
    expect(priv).toEqual({
      pub_connect: false,
      admin_connect: false,
      app_connect: true,
      app_create: false,
      prov_connect: true,
      prov_create: true,
    });
  });

  it('atribui donos corretos: finah_provisioner em public/drizzle e finah_app em pgboss', async () => {
    const schemas = await superDb<{ nspname: string; owner: string }[]>`
      SELECT nspname, pg_get_userbyid(nspowner) AS owner
        FROM pg_namespace
       WHERE nspname IN ('public', 'drizzle', 'pgboss')
       ORDER BY nspname
    `;
    expect(schemas).toEqual([
      { nspname: 'drizzle', owner: 'finah_provisioner' },
      { nspname: 'pgboss', owner: 'finah_app' },
      { nspname: 'public', owner: 'finah_provisioner' },
    ]);

    const nonProvInAppSchemas = await superDb<{ nspname: string; relname: string; owner: string }[]>`
      SELECT n.nspname, c.relname, pg_get_userbyid(c.relowner) AS owner
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'drizzle')
         AND c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S')
         AND pg_get_userbyid(c.relowner) <> 'finah_provisioner'
    `;
    expect(nonProvInAppSchemas).toEqual([]);

    const nonProvTypes = await superDb<{ typname: string; owner: string }[]>`
      SELECT t.typname, pg_get_userbyid(t.typowner) AS owner
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname IN ('public', 'drizzle')
         AND t.typtype IN ('e', 'd', 'r')
         AND pg_get_userbyid(t.typowner) <> 'finah_provisioner'
    `;
    expect(nonProvTypes).toEqual([]);

    const nonAppInPgBoss = await superDb<{ kind: string; name: string; owner: string }[]>`
      SELECT 'class' AS kind, c.relname AS name, pg_get_userbyid(c.relowner) AS owner
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'pgboss'
         AND c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S')
         AND pg_get_userbyid(c.relowner) <> 'finah_app'
      UNION ALL
      SELECT 'type', t.typname, pg_get_userbyid(t.typowner)
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname = 'pgboss'
         AND t.typtype IN ('e', 'd', 'r')
         AND pg_get_userbyid(t.typowner) <> 'finah_app'
      UNION ALL
      SELECT 'proc', p.proname, pg_get_userbyid(p.proowner)
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'pgboss'
         AND pg_get_userbyid(p.proowner) <> 'finah_app'
    `;
    expect(nonAppInPgBoss).toEqual([]);
  });

  it('remove grants de PUBLIC e limita finah_app a DML em public e SELECT/INSERT em audit_log', async () => {
    const publicGrants = await superDb`
      SELECT table_schema, table_name, privilege_type
        FROM information_schema.role_table_grants
       WHERE table_schema IN ('public', 'drizzle', 'pgboss')
         AND grantee = 'PUBLIC'
    `;
    expect(publicGrants).toEqual([]);

    const appPublicPrivs = await superDb<{ privilege_type: string }[]>`
      SELECT DISTINCT privilege_type
        FROM information_schema.role_table_grants
       WHERE table_schema = 'public'
         AND grantee = 'finah_app'
       ORDER BY privilege_type
    `;
    expect(appPublicPrivs.map((r) => r.privilege_type)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);

    const auditPrivs = await superDb<{ privilege_type: string }[]>`
      SELECT privilege_type
        FROM information_schema.role_table_grants
       WHERE table_schema = 'public'
         AND table_name = 'audit_log'
         AND grantee = 'finah_app'
       ORDER BY privilege_type
    `;
    expect(auditPrivs.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);

    const appDrizzleGrants = await superDb`
      SELECT table_name, privilege_type
        FROM information_schema.role_table_grants
       WHERE table_schema = 'drizzle'
         AND grantee = 'finah_app'
    `;
    expect(appDrizzleGrants).toEqual([]);
  });

  it('como finah_app: (a) CREATE TABLE, (b) DROP transactions, (c) UPDATE/DELETE audit_log recusados; (d) DML em transactions e (e) rolsuper=false', async () => {
    // (e) rolsuper = false
    const [me] = await appDb<{ current_user: string; rolsuper: boolean }[]>`
      SELECT current_user, rolsuper FROM pg_roles WHERE rolname = current_user
    `;
    expect(me).toEqual({ current_user: 'finah_app', rolsuper: false });

    // (a) CREATE TABLE em public recusado
    await expectInsufficientPrivilege(() => appDb`CREATE TABLE public.tabela_indevida (id int)`);

    // (b) DROP TABLE transactions recusado
    await expectInsufficientPrivilege(() => appDb`DROP TABLE public.transactions`);

    // (c) audit_log aceita INSERT e SELECT, mas recusa UPDATE, DELETE e TRUNCATE
    const [auditRow] = await appDb<{ id: string }[]>`
      INSERT INTO public.audit_log (user_id, entity, entity_id, action)
      VALUES (${seedUserId}, 'transactions', ${seedUserId}, 'CREATE')
      RETURNING id
    `;
    expect(Number(auditRow!.id)).toBeGreaterThan(0);

    const [auditRead] = await appDb<{ action: string }[]>`
      SELECT action FROM public.audit_log WHERE id = ${auditRow!.id}
    `;
    expect(auditRead?.action).toBe('CREATE');

    await expectInsufficientPrivilege(
      () => appDb`UPDATE public.audit_log SET action = 'ALTERADO' WHERE id = ${auditRow!.id}`,
    );
    await expectInsufficientPrivilege(() => appDb`DELETE FROM public.audit_log WHERE id = ${auditRow!.id}`);
    await expectInsufficientPrivilege(() => appDb`TRUNCATE public.audit_log`);

    // (d) SELECT e INSERT (e UPDATE/DELETE) em transactions funcionam
    const [tx] = await appDb<{ id: string }[]>`
      INSERT INTO public.transactions (
        kind, status, description, amount_cents, payment_method,
        bank_account_id, category_id, transaction_date, posted_date, created_by_user_id
      )
      VALUES (
        'EXPENSE', 'POSTED', 'Teste papéis', 1500, 'PIX',
        ${seedAccountId}, ${seedCategoryId}, '2026-12-11', '2026-12-11', ${seedUserId}
      )
      RETURNING id
    `;
    expect(tx?.id).toBeTruthy();

    const [txRead] = await appDb<{ description: string; amount_cents: string }[]>`
      SELECT description, amount_cents FROM public.transactions WHERE id = ${tx!.id}
    `;
    expect(txRead).toEqual({ description: 'Teste papéis', amount_cents: '1500' });

    await appDb`UPDATE public.transactions SET description = 'Teste atualizado' WHERE id = ${tx!.id}`;
    await appDb`DELETE FROM public.transactions WHERE id = ${tx!.id}`;

    // Sem acesso ao schema drizzle nem CREATE DATABASE
    await expectInsufficientPrivilege(() => appDb`SELECT * FROM drizzle.__drizzle_migrations`);
    await expectInsufficientPrivilege(() => appDb.unsafe(`CREATE DATABASE finah_app_proibido`));

    // No schema pgboss (dono = finah_app), o worker consegue criar/alterar/apagar tabelas
    await appDb.unsafe(`CREATE TABLE pgboss.worker_probe (id serial primary key, name text not null)`);
    await appDb.unsafe(`DROP TABLE pgboss.worker_probe`);
  });

  it('aplica ALTER DEFAULT PRIVILEGES para tabelas novas criadas por finah_provisioner', async () => {
    await provDb.unsafe(
      `CREATE TABLE public._probe_default_priv (id bigserial primary key, label text not null)`,
    );
    try {
      const [inserted] = await appDb<{ id: string; label: string }[]>`
        INSERT INTO public._probe_default_priv (label) VALUES ('ok') RETURNING id, label
      `;
      expect(inserted?.label).toBe('ok');
      await appDb`UPDATE public._probe_default_priv SET label = 'ok2' WHERE id = ${inserted!.id}`;
      await appDb`DELETE FROM public._probe_default_priv WHERE id = ${inserted!.id}`;

      const pubOnNew = await superDb`
        SELECT privilege_type
          FROM information_schema.role_table_grants
         WHERE table_schema = 'public'
           AND table_name = '_probe_default_priv'
           AND grantee = 'PUBLIC'
      `;
      expect(pubOnNew).toEqual([]);
    } finally {
      await provDb.unsafe(`DROP TABLE IF EXISTS public._probe_default_priv`);
    }
  });

  it('(f) é idempotente: a 2ª execução não altera pg_roles, pg_authid nem privilégios', async () => {
    const before = await takeSnapshot(superDb);
    await applyRoles(superDb, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
    const after = await takeSnapshot(superDb);
    expect(after).toEqual(before);
  });

  it('funciona em banco limpo antes do migrate como finah_provisioner e reaplica trava no audit_log depois', async () => {
    await admin.unsafe(`CREATE DATABASE ${FRESH_DB}`);
    const freshSuper = postgres(urlFor(FRESH_DB), { max: 1, onnotice: () => {} });
    try {
      await applyRoles(freshSuper, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });

      // Migrate roda como finah_provisioner (pré-requisito da F0-2).
      const { db, client } = createDb(urlFor(FRESH_DB, ROLES.provisioner, PROV_PASS), { max: 1 });
      try {
        await migrate(db, { migrationsFolder: 'drizzle' });
      } finally {
        await client.end();
      }

      // Reaplicar trava `audit_log` (que nasceu na migração) sem alterar nada do resto.
      await applyRoles(freshSuper, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });

      const freshApp = postgres(urlFor(FRESH_DB, ROLES.app, APP_PASS), { max: 1, onnotice: () => {} });
      try {
        await expectInsufficientPrivilege(() => freshApp`UPDATE public.audit_log SET action = 'X'`);
      } finally {
        await freshApp.end();
      }

      // pg-boss instala e opera no schema `pgboss` (dono = finah_app) sem precisar de CREATE no banco.
      const boss = new PgBoss({
        connectionString: urlFor(FRESH_DB, ROLES.app, APP_PASS),
        schema: 'pgboss',
        createSchema: false,
      });
      await boss.start();
      try {
        await boss.createQueue('roles-smoke');
      } finally {
        await boss.stop({ graceful: false });
      }
    } finally {
      await freshSuper.end();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${FRESH_DB} WITH (FORCE)`);
    }
  });

  it('recusa rodar com conexão sem superusuário', async () => {
    await expect(
      applyRoles(appDb, { appPassword: APP_PASS, provisionerPassword: PROV_PASS }),
    ).rejects.toThrow(/superusuário/);
  });

  it('CLI dist/roles.mjs falha sem senhas, aplica com sucesso e nunca imprime senhas', () => {
    const bundlePath = join(process.cwd(), 'dist/roles.mjs');
    expect(existsSync(bundlePath), 'rode `pnpm build:scripts` antes de `pnpm test:roles`').toBe(true);

    // Sem FINAH_APP_DB_PASSWORD → sai com erro e sem imprimir a outra senha.
    let failOut = '';
    let failed = false;
    try {
      execFileSync(process.execPath, [bundlePath], {
        env: {
          NODE_ENV: 'test',
          PATH: process.env.PATH,
          DATABASE_URL: urlFor(TEST_DB),
          FINAH_PROVISIONER_DB_PASSWORD: PROV_PASS,
        },
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (err) {
      failed = true;
      const e = err as { stdout?: string; stderr?: string };
      failOut = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
    }
    expect(failed).toBe(true);
    expect(failOut).toContain('FINAH_APP_DB_PASSWORD');
    expect(failOut).not.toContain(PROV_PASS);

    // Com todas as variáveis → sucesso e saída sem nenhuma senha.
    const okOut = execFileSync(process.execPath, [bundlePath], {
      env: {
        NODE_ENV: 'test',
        PATH: process.env.PATH,
        DATABASE_URL: urlFor(TEST_DB),
        FINAH_APP_DB_PASSWORD: APP_PASS,
        FINAH_PROVISIONER_DB_PASSWORD: PROV_PASS,
      },
      encoding: 'utf8',
      stdio: 'pipe',
    });
    expect(okOut).toContain('[roles]');
    expect(okOut).not.toContain(APP_PASS);
    expect(okOut).not.toContain(PROV_PASS);
  });
});
