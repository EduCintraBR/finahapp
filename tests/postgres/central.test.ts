/**
 * Provas em Postgres real do banco central e da condição C1 (EDU-80, Famílias F1-1).
 * Usa `DATABASE_URL` (superusuário) e bancos temporários próprios, apagados ao terminar.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyCentralGrants, createRestrictedDatabase, ensureCentralDatabase } from '@/db/central';
import { applyRoles, ROLES } from '@/db/roles';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_central_test';
const FAMILY = 'finah_central_family_test';
const NEW_FAMILY = 'hh_central_test_new';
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

/** Roda `fn` como `finah_admin` (NOLOGIN por enquanto) numa transação desfeita no fim. */
async function asAdmin(sql: postgres.Sql, fn: (tx: postgres.TransactionSql) => Promise<unknown>) {
  let caught: unknown;
  await sql
    .begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${ROLES.admin}`);
      try {
        await fn(tx);
      } catch (err) {
        caught = err;
      }
      throw new Error('rollback');
    })
    .catch(() => {});
  if (caught) throw caught;
}

/** Todos os privilégios de app e painel no schema public, por tabela e por coluna, direto do catálogo. */
async function privilegeCatalog(sql: postgres.Sql) {
  const rows = await sql<{ entry: string }[]>`
    SELECT format('%s %s %s', pg_get_userbyid(a.grantee), a.privilege_type, c.relname) AS entry
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE n.nspname IN ('public', 'drizzle') AND a.grantee <> c.relowner
    UNION ALL
    SELECT format('%s %s %s(%s)', pg_get_userbyid(a.grantee), a.privilege_type, c.relname, att.attname)
      FROM pg_attribute att
      JOIN pg_class c ON c.oid = att.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL aclexplode(att.attacl) a
     WHERE n.nspname IN ('public', 'drizzle') AND a.grantee <> c.relowner
     ORDER BY 1
  `;
  return rows.map((r) => r.entry);
}

/** Lista esperada, escrita à mão (não deriva de CENTRAL_GRANTS): um GRANT a mais ou a menos faz o teste falhar. */
const EXPECTED_PRIVILEGES = [
  'finah_admin INSERT admin_audit',
  'finah_admin INSERT invites',
  'finah_admin SELECT accounts(created_at)',
  'finah_admin SELECT accounts(email)',
  'finah_admin SELECT accounts(id)',
  'finah_admin SELECT accounts(last_seen_at)',
  'finah_admin SELECT accounts(name)',
  'finah_admin SELECT accounts(status)',
  'finah_admin SELECT admin_users',
  'finah_admin SELECT deletion_requests',
  'finah_admin SELECT households',
  'finah_admin SELECT invites(created_at)',
  'finah_admin SELECT invites(created_by_account_id)',
  'finah_admin SELECT invites(created_by_admin_id)',
  'finah_admin SELECT invites(expires_at)',
  'finah_admin SELECT invites(household_id)',
  'finah_admin SELECT invites(id)',
  'finah_admin SELECT invites(kind)',
  'finah_admin SELECT invites(revoked_at)',
  'finah_admin SELECT invites(used_at)',
  'finah_admin SELECT memberships',
  'finah_admin UPDATE accounts(status)',
  'finah_admin UPDATE admin_users(password_hash)',
  'finah_admin UPDATE admin_users(recovery_code_hashes)',
  'finah_admin UPDATE admin_users(session_version)',
  'finah_admin UPDATE admin_users(totp_enabled_at)',
  'finah_admin UPDATE admin_users(totp_last_step)',
  'finah_admin UPDATE admin_users(totp_pending_secret)',
  'finah_admin UPDATE admin_users(totp_secret)',
  'finah_admin UPDATE admin_users(updated_at)',
  'finah_admin UPDATE deletion_requests(status)',
  'finah_admin UPDATE invites(revoked_at)',
  'finah_app DELETE accounts',
  'finah_app DELETE memberships',
  'finah_app INSERT accounts',
  'finah_app INSERT deletion_requests',
  'finah_app INSERT invites',
  'finah_app INSERT memberships',
  'finah_app SELECT accounts',
  'finah_app SELECT deletion_requests',
  'finah_app SELECT households',
  'finah_app SELECT invites',
  'finah_app SELECT memberships',
  'finah_app UPDATE accounts(last_seen_at)',
  'finah_app UPDATE accounts(name)',
  'finah_app UPDATE accounts(password_hash)',
  'finah_app UPDATE accounts(pending_recovery_code_hashes)',
  'finah_app UPDATE accounts(recovery_code_hashes)',
  'finah_app UPDATE accounts(session_version)',
  'finah_app UPDATE accounts(status)',
  'finah_app UPDATE accounts(totp_enabled_at)',
  'finah_app UPDATE accounts(totp_last_step)',
  'finah_app UPDATE accounts(totp_pending_secret)',
  'finah_app UPDATE accounts(totp_secret)',
  'finah_app UPDATE accounts(updated_at)',
  'finah_app UPDATE deletion_requests(done_at)',
  'finah_app UPDATE deletion_requests(proof)',
  'finah_app UPDATE deletion_requests(status)',
  'finah_app UPDATE invites(revoked_at)',
  'finah_app UPDATE invites(used_at)',
  'finah_app UPDATE memberships(left_at)',
];

async function snapshot(sql: postgres.Sql) {
  const db = await sql`
    SELECT datname, pg_get_userbyid(datdba) AS owner, datacl::text[] AS acl
      FROM pg_database WHERE datname = current_database()
  `;
  const schemas = await sql`
    SELECT nspname, pg_get_userbyid(nspowner) AS owner, nspacl::text[] AS acl
      FROM pg_namespace WHERE nspname IN ('public', 'drizzle') ORDER BY nspname
  `;
  const classes = await sql`
    SELECT n.nspname, c.relname, pg_get_userbyid(c.relowner) AS owner, c.relacl::text[] AS acl
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'drizzle') ORDER BY n.nspname, c.relname
  `;
  const defaults = await sql`
    SELECT pg_get_userbyid(defaclrole) AS role, defaclobjtype::text AS objtype, defaclacl::text[] AS acl
      FROM pg_default_acl ORDER BY role, objtype
  `;
  return { db, schemas, classes, defaults, privileges: await privilegeCatalog(sql) };
}

describe('banco central e permissões C1 (EDU-80)', () => {
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let appDb: postgres.Sql;
  let householdId: string;
  let accountId: string;

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of [CENTRAL, FAMILY, NEW_FAMILY]) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    }

    // Banco de Família já existente (fase 0): papéis aplicados nele.
    await admin.unsafe(`CREATE DATABASE ${FAMILY}`);
    const family = postgres(urlFor(FAMILY), { max: 1, onnotice: () => {} });
    try {
      await applyRoles(family, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
    } finally {
      await family.end();
    }

    // Central: cria → GRANTs → migrações como finah_provisioner → GRANTs de novo.
    expect(await ensureCentralDatabase(admin, CENTRAL)).toEqual({ created: true });
    central = postgres(urlFor(CENTRAL), { max: 2, onnotice: () => {} });
    await applyCentralGrants(central);
    const provClient = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), {
      max: 1,
      onnotice: () => {},
    });
    try {
      await migrate(drizzle(provClient), { migrationsFolder: 'drizzle-central' });
    } finally {
      await provClient.end();
    }
    await applyCentralGrants(central);

    const [hh] = await central<{ id: string }[]>`
      INSERT INTO households (db_name, status) VALUES (${FAMILY}, 'active') RETURNING id
    `;
    householdId = hh!.id;

    appDb = postgres(urlFor(CENTRAL, ROLES.app, APP_PASS), { max: 2, onnotice: () => {} });
  });

  afterAll(async () => {
    await appDb?.end({ timeout: 5 }).catch(() => {});
    await central?.end({ timeout: 5 }).catch(() => {});
    if (admin) {
      for (const db of [CENTRAL, FAMILY, NEW_FAMILY]) {
        await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
      }
      await admin.end({ timeout: 5 }).catch(() => {});
    }
  });

  it('cria as 7 tabelas, com finah_provisioner como dono', async () => {
    const tables = await central<{ relname: string; owner: string }[]>`
      SELECT c.relname, pg_get_userbyid(c.relowner) AS owner
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
       ORDER BY c.relname
    `;
    expect(tables).toEqual(
      [
        'accounts',
        'admin_audit',
        'admin_users',
        'deletion_requests',
        'households',
        'invites',
        'memberships',
      ].map((relname) => ({ relname, owner: 'finah_provisioner' })),
    );
  });

  it('households: db_name nasce no banco (hh_ + 12 hex) e o formato é checado', async () => {
    const [hh] = await central<{ db_name: string }[]>`
      INSERT INTO households DEFAULT VALUES RETURNING db_name
    `;
    expect(hh?.db_name).toMatch(/^hh_[0-9a-f]{12}$/);
    await central`DELETE FROM households WHERE db_name = ${hh!.db_name}`;
    await expect(central`INSERT INTO households (db_name) VALUES ('Outro-Banco')`).rejects.toThrow(
      'households_db_name_format',
    );
  });

  it('CONNECT: central sem PUBLIC; finah_admin só no central, nunca numa Família', async () => {
    await createRestrictedDatabase(admin, NEW_FAMILY);
    const rows = await admin<{ datname: string; pub: boolean; adm: boolean; app: boolean }[]>`
      SELECT datname,
             has_database_privilege('public', datname, 'CONNECT') AS pub,
             has_database_privilege('finah_admin', datname, 'CONNECT') AS adm,
             has_database_privilege('finah_app', datname, 'CONNECT') AS app
        FROM pg_database
       WHERE datname IN (${CENTRAL}, ${FAMILY}, ${NEW_FAMILY})
       ORDER BY datname
    `;
    expect(rows).toEqual([
      { datname: FAMILY, pub: false, adm: false, app: true },
      { datname: CENTRAL, pub: false, adm: true, app: true },
      { datname: NEW_FAMILY, pub: false, adm: false, app: false },
    ]);
  });

  it('o catálogo tem exatamente os privilégios da C1 para app e painel', async () => {
    expect(await privilegeCatalog(central)).toEqual(EXPECTED_PRIVILEGES);
  });

  it('como finah_app: lê e grava contas, mas não lê admin_users nem admin_audit e não muda o db_name', async () => {
    const [me] = await appDb<{ current_user: string; rolsuper: boolean }[]>`
      SELECT current_user, rolsuper FROM pg_roles WHERE rolname = current_user
    `;
    expect(me).toEqual({ current_user: 'finah_app', rolsuper: false });

    const [acc] = await appDb<{ id: string }[]>`
      INSERT INTO accounts (email, name, password_hash)
      VALUES ('pessoa@central.invalid', 'Pessoa Teste', 'hash-ficticio')
      RETURNING id
    `;
    accountId = acc!.id;
    await appDb`UPDATE accounts SET session_version = session_version + 1 WHERE id = ${accountId}`;
    await appDb`
      INSERT INTO memberships (account_id, household_id, role)
      VALUES (${accountId}, ${householdId}, 'titular')
    `;
    const [resolved] = await appDb<{ db_name: string }[]>`
      SELECT h.db_name FROM memberships m JOIN households h ON h.id = m.household_id
       WHERE m.account_id = ${accountId}
    `;
    expect(resolved?.db_name).toBe(FAMILY);

    await expectInsufficientPrivilege(() => appDb`SELECT id FROM admin_users`);
    await expectInsufficientPrivilege(() => appDb`SELECT id FROM admin_audit`);
    await expectInsufficientPrivilege(() => appDb`INSERT INTO admin_audit (action) VALUES ('x')`);
    await expectInsufficientPrivilege(() => appDb`UPDATE admin_audit SET action = 'x'`);
    await expectInsufficientPrivilege(
      () => appDb`UPDATE households SET db_name = 'outro_banco' WHERE id = ${householdId}`,
    );
    await expectInsufficientPrivilege(() => appDb`INSERT INTO households (status) VALUES ('active')`);
    await expectInsufficientPrivilege(() => appDb`UPDATE accounts SET email = 'x@y.invalid'`);
    await expectInsufficientPrivilege(() => appDb`CREATE TABLE public.tabela_indevida (id int)`);
    await expectInsufficientPrivilege(() => appDb`DROP TABLE accounts`);
    await expectInsufficientPrivilege(() => appDb`SELECT * FROM drizzle.__drizzle_migrations`);
  });

  it('como finah_admin: admin_audit só recebe INSERT; segredos de accounts e convites ficam fora', async () => {
    await asAdmin(central, async (tx) => {
      await tx`INSERT INTO admin_audit (action, household_id) VALUES ('convite', ${householdId})`;
      const rows = await tx<{ email: string }[]>`SELECT email FROM accounts`;
      expect(rows.length).toBeGreaterThanOrEqual(0);
    });
    await expectInsufficientPrivilege(() =>
      asAdmin(central, (tx) => tx`UPDATE admin_audit SET action = 'x'`),
    );
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`DELETE FROM admin_audit`));
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`TRUNCATE admin_audit`));
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`SELECT id FROM admin_audit`));
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`SELECT password_hash FROM accounts`));
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`SELECT totp_secret FROM accounts`));
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`SELECT token_hash FROM invites`));
    await expectInsufficientPrivilege(() =>
      asAdmin(central, (tx) => tx`UPDATE households SET db_name = 'outro_banco'`),
    );
  });

  it('tabela nova criada pelo provisioner nasce fechada para app e painel', async () => {
    const prov = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    try {
      await prov.unsafe(`CREATE TABLE public._probe_central (id bigserial primary key)`);
      await expectInsufficientPrivilege(() => appDb`SELECT id FROM public._probe_central`);
      await expectInsufficientPrivilege(() =>
        asAdmin(central, (tx) => tx`SELECT id FROM public._probe_central`),
      );
    } finally {
      await prov.unsafe(`DROP TABLE IF EXISTS public._probe_central`);
      await prov.end();
    }
  });

  it('é idempotente: rodar de novo não muda donos, ACLs nem privilégios', async () => {
    const before = await snapshot(central);
    expect(await ensureCentralDatabase(admin, CENTRAL)).toEqual({ created: false });
    await applyCentralGrants(central);
    expect(await snapshot(central)).toEqual(before);
  });

  it('recusa aplicar as permissões sem superusuário', async () => {
    await expect(applyCentralGrants(appDb)).rejects.toThrow('superusuário');
  });
});
