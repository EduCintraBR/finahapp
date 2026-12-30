/**
 * Provas em Postgres real do banco central e da condição C1 (EDU-80, Famílias F1-1).
 * Usa `DATABASE_URL` (superusuário) e bancos temporários próprios, apagados ao terminar.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql as dsql, TransactionRollbackError } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { PgBoss } from 'pg-boss';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyDatabaseCatalog } from '@/db/catalog-audit';
import {
  applyCentralGrants,
  buildCentralCatalogSpec,
  CENTRAL_GRANTS,
  type CentralGrant,
  createRestrictedDatabase,
  ensureCentralDatabase,
  restrictSystemDatabases,
  SYSTEM_DATABASES,
} from '@/db/central';
import * as centralSchema from '@/db/central-schema';
import { runCentralStep } from '@/db/central-setup';
import * as familySchema from '@/db/schema';
import { EXPECTED_SCHEMA_VERSION } from '@/db/schema-version';
import { applyRoles, ROLES } from '@/db/roles';
import { seed, seedConfigFromEnv, seedHousehold } from '@/db/seed';
import { changePassword, logoutEverywhere, regenerateRecoveryCodes } from '@/server/auth/account-security';
import { authenticate, beginLogin } from '@/server/auth/authenticate';
import { hashPassword } from '@/server/auth/password';
import { LoginRateLimiter } from '@/server/auth/rate-limit';
import { deriveKeys } from '@/server/auth/secret-box';
import { validSession } from '@/server/auth/session-check';
import { totpCode, totpStep } from '@/server/auth/totp';
import { forEachHousehold, listWorkerHouseholds, readWorkerHousehold } from '@/worker/household-dbs';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_central_test';
const FAMILY = 'finah_central_family_test';
const NEW_FAMILY = 'hh_central_test_new';
const PLAIN = 'finah_central_plain_test';
const GUARD_FAMILY = 'finah_central_guard_fam_test';
const GUARD_CENTRAL = 'finah_central_guard_cen_test';
const TEST_DBS = [CENTRAL, FAMILY, NEW_FAMILY, PLAIN, GUARD_FAMILY, GUARD_CENTRAL];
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

async function expectPgError(code: string, fn: () => Promise<unknown>): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught, `esperava erro ${code} do Postgres`).toBeDefined();
  expect(pgErrorCode(caught)).toBe(code);
}

/** 42501: recusa por permissão (GRANT) ou por trigger de trava. */
function expectInsufficientPrivilege(fn: () => Promise<unknown>): Promise<void> {
  return expectPgError('42501', fn);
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
    SELECT format('%s %s %s', COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC'), a.privilege_type, c.relname) AS entry
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE n.nspname IN ('public', 'drizzle') AND a.grantee <> c.relowner
    UNION ALL
    SELECT format(
             '%s %s %s(%s)',
             COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC'),
             a.privilege_type,
             c.relname,
             att.attname
           )
      FROM pg_attribute att
      JOIN pg_class c ON c.oid = att.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL aclexplode(att.attacl) a
     WHERE n.nspname IN ('public', 'drizzle') AND a.grantee <> c.relowner AND NOT att.attisdropped
    UNION ALL
    -- Função sem ACL gravada (proacl nulo) vale o padrão do Postgres, que dá EXECUTE a PUBLIC.
    SELECT format('%s %s %s()', COALESCE(pg_get_userbyid(NULLIF(a.grantee, 0)), 'PUBLIC'), a.privilege_type, p.proname)
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
     WHERE n.nspname IN ('public', 'drizzle') AND a.grantee <> p.proowner
     ORDER BY 1
  `;
  return rows.map((r) => r.entry);
}

/** Lista esperada, escrita à mão (não deriva de CENTRAL_GRANTS): um GRANT a mais ou a menos faz o teste falhar. */
const EXPECTED_PRIVILEGES = [
  'finah_admin INSERT admin_audit(action)',
  'finah_admin INSERT admin_audit(admin_user_id)',
  'finah_admin INSERT admin_audit(detail)',
  'finah_admin INSERT admin_audit(household_id)',
  'finah_admin INSERT admin_audit(target_account_id)',
  'finah_admin INSERT invites',
  'finah_admin INSERT provision_retries(household_id)',
  'finah_admin INSERT provision_retries(requested_by_admin_id)',
  'finah_admin SELECT accounts(created_at)',
  'finah_admin SELECT accounts(email)',
  'finah_admin SELECT accounts(id)',
  'finah_admin SELECT accounts(last_seen_at)',
  'finah_admin SELECT accounts(name)',
  'finah_admin SELECT accounts(status)',
  'finah_admin SELECT accounts(totp_enabled_at)',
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
  'finah_admin SELECT invites(signup_deleted_at)',
  'finah_admin SELECT invites(used_at)',
  'finah_admin SELECT invites(used_by_account_id)',
  'finah_admin SELECT memberships',
  'finah_admin SELECT provision_retries',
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
  'finah_app INSERT account_audit(account_id)',
  'finah_app INSERT account_audit(action)',
  'finah_app INSERT account_audit(after)',
  'finah_app INSERT accounts',
  'finah_app INSERT deletion_requests(execute_after)',
  'finah_app INSERT deletion_requests(household_id)',
  'finah_app INSERT deletion_requests(kind)',
  'finah_app INSERT deletion_requests(requested_by_account_id)',
  'finah_app INSERT invites',
  'finah_app INSERT memberships',
  'finah_app INSERT provision_retries(household_id)',
  'finah_app INSERT provision_retries(requested_by_account_id)',
  'finah_app SELECT account_audit',
  'finah_app SELECT accounts',
  'finah_app SELECT central_meta',
  'finah_app SELECT deletion_requests',
  'finah_app SELECT households',
  'finah_app SELECT invites',
  'finah_app SELECT memberships',
  'finah_app SELECT provision_retries',
  'finah_app UPDATE accounts(last_seen_at)',
  'finah_app UPDATE accounts(name)',
  'finah_app UPDATE accounts(password_hash)',
  'finah_app UPDATE accounts(pending_recovery_code_hashes)',
  'finah_app UPDATE accounts(recovery_code_hashes)',
  'finah_app UPDATE accounts(session_version)',
  'finah_app UPDATE accounts(totp_enabled_at)',
  'finah_app UPDATE accounts(totp_last_step)',
  'finah_app UPDATE accounts(totp_pending_secret)',
  'finah_app UPDATE accounts(totp_secret)',
  'finah_app UPDATE accounts(updated_at)',
  'finah_app UPDATE deletion_requests(status)',
  'finah_app UPDATE invites(revoked_at)',
  'finah_app UPDATE invites(used_at)',
  'finah_app UPDATE invites(used_by_account_id)',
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
  /** Bancos do sistema que tinham CONNECT de PUBLIC antes do teste: o afterAll devolve, para não mexer no cluster. */
  let systemDbsToRestore: string[] = [];

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of TEST_DBS) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    }
    const open = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${admin([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')
    `;
    systemDbsToRestore = open.map((r) => r.datname);
    await restrictSystemDatabases(admin);

    // Banco de Família já existente (fase 0): papéis aplicados nele.
    await admin.unsafe(`CREATE DATABASE ${FAMILY}`);
    const family = postgres(urlFor(FAMILY), { max: 1, onnotice: () => {} });
    try {
      await applyRoles(family, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
    } finally {
      await family.end();
    }

    // Central pelo mesmo caminho do deploy (dist/central.mjs no migrate do Compose), a partir da URL da Família:
    // prepare e grants como superusuário, migrate como finah_provisioner.
    const centralSteps = async () => {
      await runCentralStep('prepare', urlFor(FAMILY), { dbName: CENTRAL });
      await runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PROV_PASS), { dbName: CENTRAL });
      await runCentralStep('grants', urlFor(FAMILY), { dbName: CENTRAL });
    };
    const centralExists = async () =>
      (
        await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_database WHERE datname = ${CENTRAL}`
      )[0]!.n;
    expect(await centralExists()).toBe(0);
    await centralSteps();
    expect(await centralExists()).toBe(1);
    // 2ª subida do migrate (todo deploy): idempotente.
    await centralSteps();
    central = postgres(urlFor(CENTRAL), { max: 2, onnotice: () => {} });

    const [hh] = await central<{ id: string }[]>`
      INSERT INTO households (db_name, status) VALUES (${FAMILY}, 'active') RETURNING id
    `;
    householdId = hh!.id;

    appDb = postgres(urlFor(CENTRAL, ROLES.app, APP_PASS), { max: 4, onnotice: () => {} });
  });

  afterAll(async () => {
    await appDb?.end({ timeout: 5 }).catch(() => {});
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

  it('cria as 10 tabelas, com finah_provisioner como dono', async () => {
    const tables = await central<{ relname: string; owner: string }[]>`
      SELECT c.relname, pg_get_userbyid(c.relowner) AS owner
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
       ORDER BY c.relname
    `;
    expect(tables).toEqual(
      [
        'account_audit',
        'accounts',
        'admin_audit',
        'admin_users',
        'central_meta',
        'deletion_requests',
        'households',
        'invites',
        'memberships',
        'provision_retries',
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

  it('CONNECT: sem PUBLIC no central, nas Famílias e em postgres/template1; finah_admin só no central', async () => {
    await createRestrictedDatabase(admin, NEW_FAMILY);
    const rows = await admin<{ datname: string; pub: boolean; adm: boolean; app: boolean }[]>`
      SELECT datname,
             has_database_privilege('public', datname, 'CONNECT') AS pub,
             has_database_privilege('finah_admin', datname, 'CONNECT') AS adm,
             has_database_privilege('finah_app', datname, 'CONNECT') AS app
        FROM pg_database
       WHERE datname IN (${CENTRAL}, ${FAMILY}, ${NEW_FAMILY}, 'postgres', 'template1')
       ORDER BY datname
    `;
    expect(rows).toEqual([
      { datname: FAMILY, pub: false, adm: false, app: true },
      { datname: CENTRAL, pub: false, adm: true, app: true },
      { datname: NEW_FAMILY, pub: false, adm: false, app: false },
      { datname: 'postgres', pub: false, adm: false, app: false },
      { datname: 'template1', pub: false, adm: false, app: false },
    ]);
    await expectInsufficientPrivilege(async () => {
      const probe = postgres(urlFor('postgres', ROLES.app, APP_PASS), { max: 1, onnotice: () => {} });
      try {
        await probe`SELECT 1`;
      } finally {
        await probe.end({ timeout: 5 });
      }
    });
  });

  it('banco criado sem createRestrictedDatabase: applyCentralGrants tira o CONNECT de PUBLIC', async () => {
    await admin.unsafe(`CREATE DATABASE ${PLAIN}`);
    const plain = postgres(urlFor(PLAIN), { max: 1, onnotice: () => {} });
    try {
      const pubBefore = await admin<{ pub: boolean }[]>`
        SELECT has_database_privilege('public', ${PLAIN}, 'CONNECT') AS pub
      `;
      expect(pubBefore[0]?.pub).toBe(true);
      await applyCentralGrants(plain, { verifyCatalog: false });
      const pubAfter = await admin<{ pub: boolean }[]>`
        SELECT has_database_privilege('public', ${PLAIN}, 'CONNECT') AS pub
      `;
      expect(pubAfter[0]?.pub).toBe(false);
      // 2ª passada sem as tabelas do central: falha em vez de pular os GRANTs em silêncio.
      await expect(applyCentralGrants(plain, { requireAllTables: true })).rejects.toThrow(
        'Tabelas ou colunas do central ausentes: account_audit, accounts',
      );
      // O passo `grants` do deploy é essa 2ª passada.
      await expect(runCentralStep('grants', urlFor(FAMILY), { dbName: PLAIN })).rejects.toThrow(
        'Tabelas ou colunas do central ausentes',
      );
    } finally {
      await plain.end({ timeout: 5 });
    }
  });

  it('release futura: coluna nova na lista não trava a 1ª passada; a 2ª exige a coluna', async () => {
    // Central já migrado; a release nova cria `accounts.locale` numa migração e a concede ao app.
    const future: CentralGrant[] = [
      ...CENTRAL_GRANTS,
      { table: 'accounts', role: ROLES.app, privilege: 'UPDATE', columns: ['locale'] },
    ];
    const prov = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    try {
      // prepare (antes da migração): passa, sem conceder a coluna que ainda não existe.
      await applyCentralGrants(central, { grants: future });
      expect(await privilegeCatalog(central)).toEqual(EXPECTED_PRIVILEGES);
      // grants sem a migração: falha dizendo o que falta.
      await expect(applyCentralGrants(central, { grants: future, requireAllTables: true })).rejects.toThrow(
        'Tabelas ou colunas do central ausentes: accounts.locale.',
      );
      // migrate + grants: a coluna entra.
      await prov.unsafe(`ALTER TABLE accounts ADD COLUMN locale text`);
      await applyCentralGrants(central, { grants: future, requireAllTables: true });
      expect(await privilegeCatalog(central)).toContain('finah_app UPDATE accounts(locale)');
    } finally {
      await prov.unsafe(`ALTER TABLE accounts DROP COLUMN IF EXISTS locale`);
      await prov.end();
      await applyCentralGrants(central, { requireAllTables: true });
    }
    expect(await privilegeCatalog(central)).toEqual(EXPECTED_PRIVILEGES);
  });

  it('o catálogo tem exatamente os privilégios da C1 para app e painel (tabelas, colunas e funções)', async () => {
    expect(await privilegeCatalog(central)).toEqual(EXPECTED_PRIVILEGES);
  });

  it('reaplicar tira GRANT feito à mão fora da lista fechada', async () => {
    await central.unsafe(`GRANT SELECT ON admin_audit TO ${ROLES.app}`);
    await central.unsafe(`GRANT UPDATE (email) ON accounts TO ${ROLES.app}`);
    await central.unsafe(`GRANT SELECT ON admin_users TO PUBLIC`);
    await central.unsafe(`GRANT INSERT (created_at) ON admin_audit TO ${ROLES.admin}`);
    await central.unsafe(`GRANT EXECUTE ON FUNCTION accounts_guard() TO PUBLIC`);
    await central.unsafe(`GRANT USAGE ON SEQUENCE admin_audit_id_seq TO ${ROLES.app}`);
    expect(await privilegeCatalog(central)).not.toEqual(EXPECTED_PRIVILEGES);
    await applyCentralGrants(central, { requireAllTables: true });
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
    await expect(appDb`SELECT key FROM central_meta`).resolves.toEqual([{ key: 'backfill_closed' }]);
    await expectInsufficientPrivilege(() => appDb`INSERT INTO central_meta (key) VALUES ('outra_chave')`);
    await expectInsufficientPrivilege(() => appDb`UPDATE central_meta SET set_at = now()`);
    await expectInsufficientPrivilege(() => appDb`DELETE FROM central_meta`);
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
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`SELECT key FROM central_meta`));
    await expectInsufficientPrivilege(() =>
      asAdmin(central, (tx) => tx`INSERT INTO central_meta (key) VALUES ('outra_chave')`),
    );
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`SELECT id FROM account_audit`));
    await expectInsufficientPrivilege(() =>
      asAdmin(
        central,
        (tx) => tx`INSERT INTO account_audit (account_id, action) VALUES (gen_random_uuid(), 'UPDATE')`,
      ),
    );
    await expectInsufficientPrivilege(() =>
      asAdmin(central, (tx) => tx`UPDATE account_audit SET action = 'x'`),
    );
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`DELETE FROM account_audit`));
    await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`TRUNCATE account_audit`));
  });

  it('account_audit (EDU-82): app só faz SELECT e INSERT de account_id/action/after; sem FK (exclusão de conta funciona)', async () => {
    const [acc] = await appDb<{ id: string }[]>`
      INSERT INTO accounts (email, name, password_hash)
      VALUES ('audit-conta@central.invalid', 'Audit Conta', 'hash-ficticio')
      RETURNING id
    `;
    const id = acc!.id;

    await appDb`
      INSERT INTO account_audit (account_id, action, after)
      VALUES (${id}, 'UPDATE', ${appDb.json({ security: 'logout_everywhere' })})
    `;
    const rows = await appDb<{ account_id: string; action: string; after: unknown }[]>`
      SELECT account_id, action, after FROM account_audit WHERE account_id = ${id}
    `;
    expect(rows).toEqual([{ account_id: id, action: 'UPDATE', after: { security: 'logout_everywhere' } }]);

    // Sem INSERT em created_at nem id; sem UPDATE, DELETE nem TRUNCATE.
    await expectInsufficientPrivilege(
      () => appDb`
        INSERT INTO account_audit (account_id, action, created_at)
        VALUES (${id}, 'UPDATE', '2000-01-01T00:00:00Z')
      `,
    );
    await expectPgError(
      '428C9',
      () => appDb`INSERT INTO account_audit (id, account_id, action) VALUES (999, ${id}, 'UPDATE')`,
    );
    await expectInsufficientPrivilege(
      () => appDb`UPDATE account_audit SET action = 'x' WHERE account_id = ${id}`,
    );
    await expectInsufficientPrivilege(() => appDb`DELETE FROM account_audit WHERE account_id = ${id}`);
    await expectInsufficientPrivilege(() => appDb`TRUNCATE account_audit`);

    // Excluir a conta com auditoria existente funciona (account_id sem FK) e preserva a auditoria. O app não apaga conta.
    await central`DELETE FROM accounts WHERE id = ${id}`;
    const kept = await appDb<{ n: number }[]>`
      SELECT count(*)::int AS n FROM account_audit WHERE account_id = ${id}
    `;
    expect(kept[0]?.n).toBe(1);
  });

  it('EDU-82 como finah_app em Postgres real: fluxo completo de login/2FA/ajustes e corrida paralela (B4)', async () => {
    const appCentral = drizzle(appDb, { schema: centralSchema });
    const email = 'corrida-edu82@central.invalid';
    const pass = 'senha-corrida-edu82';
    const keys = deriveKeys('segredo-corrida-edu82-test');
    const T0 = 1_800_000_000_000;
    const at = (m: number) => T0 + m * 60_000;
    const code = (s: string, ms: number) => totpCode(s, totpStep(ms));

    const [created] = await appCentral
      .insert(centralSchema.accounts)
      .values({ email, name: 'Corrida', passwordHash: await hashPassword(pass) })
      .returning({ id: centralSchema.accounts.id });
    const id = created!.id;
    await appCentral.insert(centralSchema.memberships).values({
      accountId: id,
      householdId,
      role: 'titular',
    });

    const begin = await beginLogin(
      appCentral,
      new LoginRateLimiter(),
      { email, password: pass, ip: '127.0.0.1' },
      keys,
    );
    if (!begin.ok || begin.step !== 'enroll') throw new Error('esperava enroll');
    const { secret, recoveryCodes } = begin.enrollment;
    const confirmed = await authenticate(
      appCentral,
      new LoginRateLimiter(),
      { email, password: pass, code: code(secret, at(0)), ip: '127.0.0.1' },
      { ...keys, nowMs: at(0) },
    );
    expect(confirmed.ok).toBe(true);
    expect(await validSession(appCentral, id, 1)).toMatchObject({
      id,
      householdId,
      householdStatus: 'active',
    });

    // B4 real (2 conexões paralelas do pool finah_app): mesmo TOTP só entra 1 vez.
    const tCode = code(secret, at(1));
    const totpRace = await Promise.all([
      authenticate(
        appCentral,
        new LoginRateLimiter(),
        { email, password: pass, code: tCode, ip: '10.0.0.1' },
        { ...keys, nowMs: at(1) },
      ),
      authenticate(
        appCentral,
        new LoginRateLimiter(),
        { email, password: pass, code: tCode, ip: '10.0.0.2' },
        { ...keys, nowMs: at(1) },
      ),
    ]);
    expect(totpRace.filter((r) => r.ok)).toHaveLength(1);

    // B4 real: mesmo código de recuperação em paralelo só entra 1 vez e gera 1 auditoria.
    const rec = recoveryCodes[0]!;
    const recRace = await Promise.all([
      authenticate(
        appCentral,
        new LoginRateLimiter(),
        { email, password: pass, code: rec, ip: '10.0.0.1' },
        { ...keys, nowMs: at(2) },
      ),
      authenticate(
        appCentral,
        new LoginRateLimiter(),
        { email, password: pass, code: rec, ip: '10.0.0.2' },
        { ...keys, nowMs: at(2) },
      ),
    ]);
    expect(recRace.filter((r) => r.ok)).toHaveLength(1);

    // Ajustes como finah_app: regenerar códigos, trocar senha e logout global gravam account_audit.
    await regenerateRecoveryCodes(appCentral, id, code(secret, at(3)), { ...keys, nowMs: at(3) });
    await changePassword(appCentral, id, {
      current: pass,
      next: 'nova-senha-corrida-82',
      confirm: 'nova-senha-corrida-82',
    });
    await logoutEverywhere(appCentral, id);

    const audits = await appCentral
      .select({ action: centralSchema.accountAudit.action, after: centralSchema.accountAudit.after })
      .from(centralSchema.accountAudit)
      .where(eq(centralSchema.accountAudit.accountId, id));
    expect(audits.map((a) => a.after)).toEqual([
      { mfa: 'enabled' },
      { mfa: 'recovery_code_used', remaining: 9 },
      { mfa: 'recovery_codes_regenerated' },
      { security: 'password_changed' },
      { security: 'logout_everywhere' },
    ]);

    await central`DELETE FROM accounts WHERE id = ${id}`;
  });

  it('admin_audit: o painel não grava created_at nem id; a hora é a do banco', async () => {
    await expectInsufficientPrivilege(() =>
      asAdmin(
        central,
        (tx) => tx`INSERT INTO admin_audit (action, created_at) VALUES ('x', '2000-01-01T00:00:00Z')`,
      ),
    );
    // `id` é GENERATED ALWAYS: o Postgres recusa valor explícito (428C9), mesmo com GRANT.
    await expectPgError('428C9', () =>
      asAdmin(central, (tx) => tx`INSERT INTO admin_audit (id, action) VALUES (999, 'x')`),
    );
  });

  it('pedido de exclusão: o app só abre (pending) e cancela; aprovar e concluir são recusados', async () => {
    const [req] = await appDb<{ id: string; status: string }[]>`
      INSERT INTO deletion_requests (kind, household_id, requested_by_account_id, execute_after)
      VALUES ('household', ${householdId}, ${accountId}, now() + interval '30 days')
      RETURNING id, status
    `;
    expect(req?.status).toBe('pending');
    const id = req!.id;

    // INSERT com status, prova ou conclusão: sem GRANT na coluna.
    await expectInsufficientPrivilege(
      () => appDb`
        INSERT INTO deletion_requests (kind, household_id, execute_after, status)
        VALUES ('household', ${householdId}, now() + interval '30 days', 'approved')
      `,
    );
    await expectInsufficientPrivilege(
      () => appDb`
        INSERT INTO deletion_requests (kind, household_id, execute_after, done_at)
        VALUES ('household', ${householdId}, now() + interval '30 days', now())
      `,
    );
    // Sem carência: o CHECK recusa.
    await expectPgError(
      '23514',
      () => appDb`
        INSERT INTO deletion_requests (kind, household_id, execute_after)
        VALUES ('household', ${householdId}, now())
      `,
    );

    for (const status of ['approved', 'waiting_exports', 'done'] as const) {
      await expectInsufficientPrivilege(
        () => appDb`UPDATE deletion_requests SET status = ${status} WHERE id = ${id}`,
      );
    }
    await expectInsufficientPrivilege(
      () => appDb`UPDATE deletion_requests SET done_at = now() WHERE id = ${id}`,
    );

    // O painel aprova (desfeito no fim).
    await asAdmin(central, async (tx) => {
      await tx`UPDATE deletion_requests SET status = 'approved' WHERE id = ${id}`;
    });

    await appDb`UPDATE deletion_requests SET status = 'cancelled' WHERE id = ${id}`;
    await expectInsufficientPrivilege(
      () => appDb`UPDATE deletion_requests SET status = 'pending' WHERE id = ${id}`,
    );
    const [after] = await central<
      { status: string }[]
    >`SELECT status FROM deletion_requests WHERE id = ${id}`;
    expect(after?.status).toBe('cancelled');

    // Aprovado pelo painel: o app não cancela nem conclui.
    await central`UPDATE deletion_requests SET status = 'approved' WHERE id = ${id}`;
    await expectInsufficientPrivilege(
      () => appDb`UPDATE deletion_requests SET status = 'cancelled' WHERE id = ${id}`,
    );
    await expectInsufficientPrivilege(
      () => appDb`UPDATE deletion_requests SET status = 'done' WHERE id = ${id}`,
    );
  });

  it('conta: o app não muda status (nem active -> leaving); o painel bloqueia', async () => {
    await expectInsufficientPrivilege(
      () => appDb`UPDATE accounts SET status = 'leaving' WHERE id = ${accountId}`,
    );
    await expectInsufficientPrivilege(
      () => appDb`UPDATE accounts SET status = 'active' WHERE id = ${accountId}`,
    );
    await expectInsufficientPrivilege(
      () => appDb`UPDATE accounts SET status = 'blocked' WHERE id = ${accountId}`,
    );
    await expectInsufficientPrivilege(
      () => appDb`
        INSERT INTO accounts (email, name, password_hash, status)
        VALUES ('outra@central.invalid', 'Outra', 'hash-ficticio', 'blocked')
      `,
    );

    // Painel bloqueia (como superusuário aqui, para persistir; o painel passa pelo mesmo caminho, conferido abaixo).
    await asAdmin(central, (tx) => tx`UPDATE accounts SET status = 'blocked' WHERE id = ${accountId}`);
    await central`UPDATE accounts SET status = 'blocked' WHERE id = ${accountId}`;
    await expectInsufficientPrivilege(
      () => appDb`UPDATE accounts SET status = 'active' WHERE id = ${accountId}`,
    );
    await expectInsufficientPrivilege(
      () => appDb`UPDATE accounts SET status = 'leaving' WHERE id = ${accountId}`,
    );
    // Bloqueada, a conta ainda grava login (ex.: last_seen_at), sem mexer no status.
    await appDb`UPDATE accounts SET last_seen_at = now() WHERE id = ${accountId}`;
    await asAdmin(central, (tx) => tx`UPDATE accounts SET status = 'active' WHERE id = ${accountId}`);
    await central`UPDATE accounts SET status = 'active' WHERE id = ${accountId}`;

    // E-mail sempre em minúsculas.
    await expectPgError(
      '23514',
      () => appDb`
        INSERT INTO accounts (email, name, password_hash) VALUES ('Maiuscula@central.invalid', 'X', 'hash-ficticio')
      `,
    );
  });

  it('TEMP: ninguém além do superusuário cria tabela temporária no central', async () => {
    const rows = await admin<{ role: string; temp: boolean }[]>`
      SELECT r AS role, has_database_privilege(r, ${CENTRAL}, 'TEMPORARY') AS temp
        FROM unnest(ARRAY['public', ${ROLES.app}, ${ROLES.admin}, ${ROLES.provisioner}]) AS r
       ORDER BY r
    `;
    expect(rows).toEqual(
      [ROLES.admin, ROLES.app, ROLES.provisioner, 'public'].sort().map((role) => ({ role, temp: false })),
    );
  });

  it('travas: tabela temporária com nome de catálogo não muda quem passa direto, nem com TEMP dado ao app', async () => {
    let caught: unknown;
    await central
      .begin(async (tx) => {
        try {
          // Tudo desfeito no fim: TEMP dado de propósito, só nesta transação.
          await tx.unsafe(`GRANT TEMPORARY ON DATABASE ${CENTRAL} TO ${ROLES.app}`);
          await tx.unsafe(`SET LOCAL ROLE ${ROLES.app}`);
          await tx.unsafe(`CREATE TEMP TABLE pg_roles (rolname name, rolsuper boolean)`);
          await tx.unsafe(`INSERT INTO pg_temp.pg_roles VALUES ('${ROLES.app}', true)`);
          const [req] = await tx<{ id: string }[]>`
            INSERT INTO deletion_requests (kind, household_id, requested_by_account_id, execute_after)
            VALUES ('saida', ${householdId}, ${accountId}, now() + interval '30 days')
            RETURNING id
          `;
          const attempts: ((q: postgres.TransactionSql) => Promise<unknown>)[] = [
            (q) => q`UPDATE accounts SET status = 'blocked' WHERE id = ${accountId}`,
            (q) => q`
              INSERT INTO invites (token_hash, kind, expires_at)
              VALUES ('hash-sombra', 'titular', now() + interval '7 days')
            `,
            (q) => q`UPDATE deletion_requests SET status = 'approved' WHERE id = ${req!.id}`,
          ];
          for (const attempt of attempts) {
            await expectInsufficientPrivilege(() => tx.savepoint((sp) => attempt(sp)));
          }
        } catch (err) {
          caught = err;
        }
        throw new Error('rollback');
      })
      .catch(() => {});
    if (caught) throw caught;
  });

  it('convite: o app só convida o cônjuge; convite de titular é do painel', async () => {
    await appDb`
      INSERT INTO invites (token_hash, kind, household_id, created_by_account_id, expires_at)
      VALUES ('hash-conjuge', 'conjuge', ${householdId}, ${accountId}, now() + interval '7 days')
    `;
    await expectInsufficientPrivilege(
      () => appDb`
        INSERT INTO invites (token_hash, kind, expires_at)
        VALUES ('hash-titular', 'titular', now() + interval '7 days')
      `,
    );
    await expectInsufficientPrivilege(
      () => appDb`
        INSERT INTO invites (token_hash, kind, household_id, created_by_admin_id, expires_at)
        VALUES ('hash-falso', 'conjuge', ${householdId}, gen_random_uuid(), now() + interval '7 days')
      `,
    );
    await asAdmin(central, async (tx) => {
      await tx`
        INSERT INTO invites (token_hash, kind, expires_at)
        VALUES ('hash-titular-painel', 'titular', now() + interval '7 days')
      `;
    });
  });

  it('as travas não bloqueiam a cascata: o provisioner apaga a conta com convite e pedido ligados', async () => {
    const [acc] = await appDb<{ id: string }[]>`
      INSERT INTO accounts (email, name, password_hash)
      VALUES ('cascata@central.invalid', 'Cascata', 'hash-ficticio')
      RETURNING id
    `;
    const otherId = acc!.id;
    await appDb`
      INSERT INTO invites (token_hash, kind, household_id, created_by_account_id, expires_at)
      VALUES ('hash-cascata', 'conjuge', ${householdId}, ${otherId}, now() + interval '7 days')
    `;
    const [req] = await appDb<{ id: string }[]>`
      INSERT INTO deletion_requests (kind, household_id, requested_by_account_id, execute_after)
      VALUES ('saida', ${householdId}, ${otherId}, now() + interval '30 days')
      RETURNING id
    `;
    await central.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${ROLES.provisioner}`);
      await tx`DELETE FROM accounts WHERE id = ${otherId}`;
    });
    const [row] = await central<{ requested_by_account_id: string | null; status: string }[]>`
      SELECT requested_by_account_id, status FROM deletion_requests WHERE id = ${req!.id}
    `;
    expect(row).toEqual({ requested_by_account_id: null, status: 'pending' });
  });

  describe('convite de titular e nova tentativa, com as permissões reais (EDU-104)', () => {
    const ACCOUNT = '00000000-0000-4000-8000-000000000a01';
    const OTHER_ACCOUNT = '00000000-0000-4000-8000-000000000a02';
    const ADMIN_USER = '00000000-0000-4000-8000-000000000a03';
    const REFUSED = '42501';

    type Result = string | number;
    type Row = Record<string, unknown>;

    /**
     * Monta os dados como superusuário, roda `statement` como `role` só com as permissões de verdade e desfaz tudo.
     * Devolve o código do erro ou o número de linhas, e o que `check` lê depois (como superusuário).
     */
    async function runAs(
      role: string,
      setup: string,
      statement: string,
      check?: string,
    ): Promise<{ result: Result; rows: Row[] }> {
      const undo = new Error('rollback');
      let result: Result = 'não rodou';
      let rows: Row[] = [];
      await central
        .begin(async (tx) => {
          await tx.unsafe(`
            INSERT INTO accounts (id, email, name, password_hash) VALUES
              ('${ACCOUNT}', 'edu104-a@central.invalid', 'Pessoa A', 'hash-ficticio'),
              ('${OTHER_ACCOUNT}', 'edu104-b@central.invalid', 'Pessoa B', 'hash-ficticio');
            INSERT INTO memberships (account_id, household_id, role) VALUES ('${ACCOUNT}', '${householdId}', 'titular');
            INSERT INTO admin_users (id, email, password_hash)
              VALUES ('${ADMIN_USER}', 'edu104-painel@central.invalid', 'hash-ficticio');
            ${setup}
          `);
          await tx.unsafe(`SET LOCAL ROLE ${role}`);
          result = await tx
            .savepoint((sp) => sp.unsafe(statement))
            .then(
              (r) => r.count,
              (err: unknown) => pgErrorCode(err) ?? String(err),
            );
          await tx.unsafe('RESET ROLE');
          if (check) rows = (await tx.unsafe(check)).map((r) => ({ ...r }));
          throw undo;
        })
        .catch((err: unknown) => {
          if (err !== undo) throw err;
        });
      return { result, rows };
    }

    const invite = (kind: 'titular' | 'conjuge', extra: Record<string, string> = {}) => {
      const values: Record<string, string> = {
        token_hash: `'hash-edu104'`,
        kind: `'${kind}'`,
        household_id: kind === 'conjuge' ? `'${householdId}'` : 'NULL',
        expires_at: `now() + interval '1 day'`,
        ...extra,
      };
      return `INSERT INTO invites (${Object.keys(values).join(', ')}) VALUES (${Object.values(values).join(', ')});`;
    };
    const USE = `used_at = now(), used_by_account_id = '${ACCOUNT}'`;
    const USED = { used_at: 'now()', used_by_account_id: `'${ACCOUNT}'` };
    const EXPIRED = { expires_at: `now() - interval '1 second'` };
    const REVOKED = { revoked_at: 'now()' };

    it.each<[string, string, 'titular' | 'conjuge', Record<string, string>, string, Result]>([
      ['app usa o de titular com a conta', ROLES.app, 'titular', {}, USE, 1],
      ['app usa o revogado', ROLES.app, 'titular', REVOKED, USE, REFUSED],
      ['app usa o vencido', ROLES.app, 'titular', EXPIRED, USE, REFUSED],
      ['app desfaz o uso', ROLES.app, 'titular', USED, 'used_at = NULL, used_by_account_id = NULL', REFUSED],
      ['app troca a conta', ROLES.app, 'titular', USED, `used_by_account_id = '${OTHER_ACCOUNT}'`, REFUSED],
      ['app revoga o de titular', ROLES.app, 'titular', {}, 'revoked_at = now()', REFUSED],
      ['app usa o de cônjuge', ROLES.app, 'conjuge', {}, 'used_at = now()', 1],
      ['app revoga o de cônjuge', ROLES.app, 'conjuge', {}, 'revoked_at = now()', 1],
      ['app põe a marca da limpeza', ROLES.app, 'titular', USED, 'signup_deleted_at = now()', REFUSED],
      ['app troca o token', ROLES.app, 'titular', {}, `token_hash = 'outro'`, REFUSED],
      ['app estica o prazo', ROLES.app, 'titular', {}, `expires_at = now() + interval '9 days'`, REFUSED],
      ['painel revoga o de titular', ROLES.admin, 'titular', {}, 'revoked_at = now()', 1],
      ['painel revoga o vencido', ROLES.admin, 'titular', EXPIRED, 'revoked_at = now()', 1],
      ['painel revoga o usado', ROLES.admin, 'titular', USED, 'revoked_at = now()', REFUSED],
      ['painel revoga o de cônjuge', ROLES.admin, 'conjuge', {}, 'revoked_at = now()', REFUSED],
      [
        'painel troca a data da revogação',
        ROLES.admin,
        'titular',
        REVOKED,
        `revoked_at = now() + interval '1 hour'`,
        REFUSED,
      ],
      ['painel desfaz a revogação', ROLES.admin, 'titular', REVOKED, 'revoked_at = NULL', REFUSED],
      ['painel desfaz o uso', ROLES.admin, 'titular', USED, 'used_at = NULL', REFUSED],
      ['painel troca a conta', ROLES.admin, 'titular', USED, 'used_by_account_id = NULL', REFUSED],
      ['painel põe a marca da limpeza', ROLES.admin, 'titular', USED, 'signup_deleted_at = now()', REFUSED],
    ])('convite: %s (%s, %s)', async (_name, role, kind, extra, set, expected) => {
      const { result } = await runAs(
        role,
        `DELETE FROM invites; ${invite(kind, extra)}`,
        `UPDATE invites SET ${set}`,
      );
      expect(result).toBe(expected);
    });

    const retry = (columns: string, values: string) =>
      `INSERT INTO provision_retries (${columns}) VALUES (${values})`;

    it.each<[string, string, () => string, Result]>([
      [
        'app, conta com vínculo',
        ROLES.app,
        () => retry('household_id, requested_by_account_id', `'${householdId}', '${ACCOUNT}'`),
        1,
      ],
      [
        'app, conta sem vínculo',
        ROLES.app,
        () => retry('household_id, requested_by_account_id', `'${householdId}', '${OTHER_ACCOUNT}'`),
        REFUSED,
      ],
      [
        'app escolhe a hora',
        ROLES.app,
        () =>
          retry(
            'household_id, requested_by_account_id, created_at',
            `'${householdId}', '${ACCOUNT}', now() + interval '1 day'`,
          ),
        REFUSED,
      ],
      [
        'painel, em nome de quem opera',
        ROLES.admin,
        () => retry('household_id, requested_by_admin_id', `'${householdId}', '${ADMIN_USER}'`),
        1,
      ],
      ['painel, sem quem opera', ROLES.admin, () => retry('household_id', `'${householdId}'`), REFUSED],
      ...[ROLES.app, ROLES.admin].flatMap((role): [string, string, () => string, Result][] => [
        ['atualiza', role, () => `UPDATE provision_retries SET created_at = now()`, REFUSED],
        ['apaga', role, () => `DELETE FROM provision_retries`, REFUSED],
      ]),
    ])('nova tentativa: %s (%s)', async (_name, role, statement, expected) => {
      expect((await runAs(role, '', statement())).result).toBe(expected);
    });

    it('app e painel não apagam conta, vínculo nem convite; o app não grava em households', async () => {
      for (const role of [ROLES.app, ROLES.admin]) {
        for (const table of ['accounts', 'memberships', 'invites']) {
          expect((await runAs(role, '', `DELETE FROM ${table}`)).result, `${role} ${table}`).toBe(REFUSED);
        }
      }
      for (const set of [
        'provision_failed_at = now()',
        'provision_attempts = 0',
        'provision_last_try_at = now()',
      ]) {
        expect((await runAs(ROLES.app, '', `UPDATE households SET ${set}`)).result, set).toBe(REFUSED);
      }
    });

    it('o painel lê as colunas novas e segue sem ler segredo', async () => {
      const read = (table: string, column: string) =>
        runAs(ROLES.admin, invite('titular', USED), `SELECT ${column} FROM ${table}`).then((r) => r.result);
      for (const [table, column] of [
        ['accounts', 'totp_enabled_at'],
        ['invites', 'used_by_account_id'],
        ['invites', 'signup_deleted_at'],
      ] as const) {
        expect(await read(table, column), column).toBeGreaterThan(0);
      }
      for (const [table, column] of [
        ['accounts', 'password_hash'],
        ['accounts', 'totp_secret'],
        ['accounts', 'totp_pending_secret'],
        ['accounts', 'recovery_code_hashes'],
        ['accounts', 'pending_recovery_code_hashes'],
        ['invites', 'token_hash'],
      ] as const) {
        expect(await read(table, column), column).toBe(REFUSED);
      }
    });

    it('apagar a conta mantém o convite e o pedido de nova tentativa, sem a referência', async () => {
      const { result, rows } = await runAs(
        ROLES.provisioner,
        `DELETE FROM invites; ${invite('titular', USED)}
         ${retry('household_id, requested_by_account_id', `'${householdId}', '${ACCOUNT}'`)};`,
        `DELETE FROM accounts WHERE id = '${ACCOUNT}'`,
        `SELECT i.used_by_account_id, i.used_at IS NOT NULL AS used, r.requested_by_account_id, r.household_id
           FROM invites i CROSS JOIN provision_retries r`,
      );
      expect(result).toBe(1);
      expect(rows).toEqual([
        { used_by_account_id: null, used: true, requested_by_account_id: null, household_id: householdId },
      ]);
    });

    it('a imagem anterior volta sobre este banco: a lista de permissões dela passa na conferência', async () => {
      const previous = CENTRAL_GRANTS.filter((g) => g.table !== 'provision_retries').map((g) =>
        g.columns
          ? {
              ...g,
              columns: g.columns.filter(
                (c) =>
                  !['used_by_account_id', 'signup_deleted_at'].includes(c) &&
                  !(g.table === 'accounts' && g.role === ROLES.admin && c === 'totp_enabled_at'),
              ),
            }
          : g,
      );
      const withDelete: CentralGrant[] = [
        ...previous,
        { table: 'accounts', role: ROLES.app, privilege: 'DELETE' },
        { table: 'memberships', role: ROLES.app, privilege: 'DELETE' },
      ];
      try {
        await applyCentralGrants(central, { grants: withDelete, requireAllTables: true });
        expect(await privilegeCatalog(central)).toContain('finah_app DELETE accounts');
      } finally {
        await applyCentralGrants(central, { requireAllTables: true });
      }
      expect(await privilegeCatalog(central)).toEqual(EXPECTED_PRIVILEGES);
    });
  });

  it('funções das travas: ninguém além do dono tem EXECUTE', async () => {
    const rows = await central<{ proname: string; app: boolean; adm: boolean }[]>`
      SELECT p.proname,
             has_function_privilege('finah_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('finah_admin', p.oid, 'EXECUTE') AS adm
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
       ORDER BY p.proname
    `;
    expect(rows).toEqual(
      [
        'accounts_guard',
        'deletion_requests_guard',
        'invites_guard',
        'invites_update_guard',
        'provision_retries_guard',
      ].map((proname) => ({ proname, app: false, adm: false })),
    );
  });

  it('tabela nova criada pelo provisioner nasce fechada para app e painel', async () => {
    const prov = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
    try {
      await prov.unsafe(`CREATE TABLE public._probe_central (id bigserial primary key)`);
      await prov.unsafe(`CREATE FUNCTION public._probe_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
      await expectInsufficientPrivilege(() => appDb`SELECT id FROM public._probe_central`);
      await expectInsufficientPrivilege(() =>
        asAdmin(central, (tx) => tx`SELECT id FROM public._probe_central`),
      );
      await expectInsufficientPrivilege(() => appDb`SELECT public._probe_fn()`);
      await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`SELECT public._probe_fn()`));
    } finally {
      await prov.unsafe(`DROP FUNCTION IF EXISTS public._probe_fn()`);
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

  describe('fila de jobs no central (EDU-85, H2)', () => {
    /**
     * Dono e ACL efetiva do schema pgboss e de tudo dentro dele, direto do catálogo. ACL nula vale o padrão do
     * Postgres (`acldefault`): em função, o padrão inclui PUBLIC, então não pode contar como fechada.
     */
    async function pgbossAcl() {
      return central<{ kind: string; name: string; owner: string; acl: string }[]>`
        SELECT 'schema' AS kind, n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner,
               coalesce(n.nspacl, acldefault('n', n.nspowner))::text AS acl
          FROM pg_namespace n WHERE n.nspname = 'pgboss'
        UNION ALL
        SELECT c.relkind::text, c.relname, pg_get_userbyid(c.relowner),
               coalesce(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner))::text
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'pgboss'
        UNION ALL
        SELECT 'function', p.proname, pg_get_userbyid(p.proowner),
               coalesce(p.proacl, acldefault('f', p.proowner))::text
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'pgboss'
        ORDER BY 1, 2
      `;
    }

    it('finah_app não cria nada no banco central; o schema pgboss é dele e fechado para os outros', async () => {
      const [db] = await central<{ create: boolean; temp: boolean }[]>`
        SELECT has_database_privilege(${ROLES.app}, current_database(), 'CREATE') AS create,
               has_database_privilege(${ROLES.app}, current_database(), 'TEMP') AS temp
      `;
      expect(db).toEqual({ create: false, temp: false });
      await expectInsufficientPrivilege(() => appDb.unsafe(`CREATE SCHEMA _probe_app`));

      const [schema] = await pgbossAcl();
      expect(schema).toMatchObject({ kind: 'schema', name: 'pgboss', owner: ROLES.app });
      for (const role of ['public', ROLES.admin, ROLES.provisioner]) {
        const [p] = await central<{ usage: boolean; create: boolean }[]>`
          SELECT has_schema_privilege(${role}, 'pgboss', 'USAGE') AS usage,
                 has_schema_privilege(${role}, 'pgboss', 'CREATE') AS create
        `;
        expect(p, role).toEqual({ usage: false, create: false });
      }
    });

    it('pg-boss com createSchema:false sobe como finah_app no central; painel e provisioner não leem a fila', async () => {
      const boss = new PgBoss({
        connectionString: urlFor(CENTRAL, ROLES.app, APP_PASS),
        schema: 'pgboss',
        createSchema: false,
      });
      boss.on('error', () => {});
      await boss.start();
      try {
        await boss.createQueue('edu85-central');
        expect(await boss.send('edu85-central', null)).toBeTruthy();
      } finally {
        await boss.stop({ graceful: false });
      }

      const objects = await pgbossAcl();
      expect(objects.filter((o) => o.kind === 'r').length).toBeGreaterThan(0);
      for (const o of objects) {
        expect(o.owner, `${o.kind} ${o.name}`).toBe(ROLES.app);
        expect(o.acl, `${o.kind} ${o.name}`).not.toMatch(/(^|[{,])=|finah_admin|finah_provisioner/);
      }

      await expectInsufficientPrivilege(() => asAdmin(central, (tx) => tx`SELECT count(*) FROM pgboss.job`));
      const prov = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), { max: 1, onnotice: () => {} });
      try {
        await expectInsufficientPrivilege(() => prov`SELECT count(*) FROM pgboss.job`);
        await expectInsufficientPrivilege(() => prov.unsafe(`CREATE TABLE pgboss._probe (id int)`));
      } finally {
        await prov.end();
      }

      // Reaplicar as permissões (todo deploy) com a fila instalada não muda donos nem ACLs.
      await applyCentralGrants(central);
      expect(await pgbossAcl()).toEqual(objects);
    });

    it('listWorkerHouseholds como finah_app: só Famílias active e blocked', async () => {
      const ids: Record<string, string> = {};
      const d = drizzle(central, { schema: centralSchema });
      await d
        .transaction(async (tx) => {
          for (const status of ['provisioning', 'active', 'blocked', 'deleting', 'deleted'] as const) {
            const [row] = await tx
              .insert(centralSchema.households)
              .values({ status })
              .returning({ id: centralSchema.households.id });
            ids[status] = row!.id;
          }
          await tx.execute(dsql.raw(`SET LOCAL ROLE ${ROLES.app}`));
          const rows = await listWorkerHouseholds(tx as never);
          const got = new Set(rows.map((r) => r.householdId));
          expect(rows.every((r) => r.status === 'active' || r.status === 'blocked')).toBe(true);
          expect(got.has(ids.active!)).toBe(true);
          expect(got.has(ids.blocked!)).toBe(true);
          expect(got.has(householdId)).toBe(true);
          for (const s of ['provisioning', 'deleting', 'deleted']) expect(got.has(ids[s]!), s).toBe(false);
          tx.rollback();
        })
        .catch((err: unknown) => {
          if (!(err instanceof TransactionRollbackError)) throw err;
        });
      expect(Object.keys(ids)).toHaveLength(5);
    });

    it('forEachHousehold como finah_app: Família real roda; banco que não existe falha sozinho', async () => {
      const missingId = '00000000-0000-4000-8000-0000000000e1';
      const centralAsApp = drizzle(appDb, { schema: centralSchema }) as never;
      const logs: string[] = [];
      try {
        await central`
          INSERT INTO households (id, db_name, status, schema_version)
          VALUES (${missingId}, 'hh_edu85_nao_existe', 'active', ${EXPECTED_SCHEMA_VERSION})
        `;
        await central`
          UPDATE households SET status = 'blocked', schema_version = ${EXPECTED_SCHEMA_VERSION}
           WHERE id = ${householdId}`;
        const runs = await forEachHousehold({
          households: [{ householdId: missingId }, { householdId }],
          reload: (id) => readWorkerHousehold(centralAsApp, id),
          baseUrl: urlFor(CENTRAL, ROLES.app, APP_PASS),
          run: async (db) => {
            const rows = await db.execute(
              dsql`SELECT current_database() AS d, current_user AS u, current_setting('statement_timeout') AS t`,
            );
            return { ...(rows as unknown as { d: string; u: string; t: string }[])[0] };
          },
          log: (l) => logs.push(l),
        });
        expect(runs).toEqual([
          { householdId: missingId, ok: false },
          { householdId, ok: true, value: { d: FAMILY, u: ROLES.app, t: '1min' } },
        ]);
        expect(logs).toHaveLength(1);
        expect(logs[0]).not.toContain('hh_edu85_nao_existe');
        expect(logs[0]).not.toContain(APP_PASS);
      } finally {
        await central`DELETE FROM households WHERE id = ${missingId}`;
        await central`UPDATE households SET status = 'active', schema_version = NULL WHERE id = ${householdId}`;
      }
    });
  });

  it('recusa aplicar as permissões sem superusuário', async () => {
    await expect(applyCentralGrants(appDb)).rejects.toThrow('superusuário');
  });

  it('dist/central.mjs roda só o próprio passo (o roles.ts empacotado junto não roda)', () => {
    expect(existsSync('dist/central.mjs'), 'rode pnpm build:scripts antes').toBe(true);
    const run = (args: string[]) =>
      spawnSync(process.execPath, ['dist/central.mjs', ...args], {
        encoding: 'utf8',
        env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', DATABASE_URL: urlFor(FAMILY) },
      });
    const bad = run(['invalido']);
    expect(bad.status).toBe(64);
    expect(bad.stderr).toContain('[central] passo inválido');
    expect(bad.stdout + bad.stderr).not.toContain('[roles]');
  });

  it('passos do deploy: todas as migrações de drizzle-central/ aplicadas uma vez; prepare e grants exigem superusuário', async () => {
    const files = readdirSync('drizzle-central').filter((f) => f.endsWith('.sql'));
    const [applied] = await central<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
    expect(applied!.n).toBe(files.length);
    const prov = urlFor(FAMILY, ROLES.provisioner, PROV_PASS);
    await expect(runCentralStep('prepare', prov, { dbName: CENTRAL })).rejects.toThrow('superusuário');
    await expect(runCentralStep('grants', prov, { dbName: CENTRAL })).rejects.toThrow('superusuário');
    await expect(
      runCentralStep('grants', urlFor(FAMILY, ROLES.app, APP_PASS), { dbName: CENTRAL }),
    ).rejects.toThrow('superusuário');
  });

  it('catálogo no central (combinado): o que o grants zera fica zerado mesmo quando a conferência reprova', async () => {
    const privs = async () =>
      (
        await central<{ pub: boolean; app: boolean; schema: boolean }[]>`
        SELECT has_table_privilege('public', 'public.admin_audit', 'UPDATE') AS pub,
               has_table_privilege('finah_app', 'public.admin_audit', 'UPDATE') AS app,
               EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'c_combo_schema') AS schema`
      )[0]!;
    await central.unsafe(`GRANT UPDATE ON TABLE "public"."admin_audit" TO PUBLIC`);
    await central.unsafe(`CREATE SCHEMA "c_combo_schema" AUTHORIZATION "finah_provisioner"`);
    try {
      expect(await privs()).toEqual({ pub: true, app: true, schema: true });
      await expect(applyCentralGrants(central, { requireAllTables: true })).rejects.toThrow(
        'Schemas fora da lista permitida: c_combo_schema.',
      );
      expect(await privs()).toEqual({ pub: false, app: false, schema: true });
    } finally {
      await central.unsafe(`DROP SCHEMA IF EXISTS "c_combo_schema" CASCADE`);
      await central.unsafe(`REVOKE UPDATE ON TABLE "public"."admin_audit" FROM PUBLIC`);
    }
    await applyCentralGrants(central, { requireAllTables: true });
    expect(await privilegeCatalog(central)).toEqual(EXPECTED_PRIVILEGES);
  });

  it('catálogo no central: applyCentralGrants reprova schema extra, view, SECURITY DEFINER, regra, gatilho extra, default ACL, extensão e large object', async () => {
    // Gatilhos de trava (A6): desligar, trocar o corpo, apagar ou mudar o gatilho reprova.
    const [guardDef] = await central<{ def: string }[]>`
      SELECT pg_get_functiondef('public.accounts_guard()'::regprocedure) AS def`;
    const restoreTrigger = async () => {
      await central.unsafe(`DROP TRIGGER IF EXISTS "accounts_guard" ON "public"."accounts"`);
      await central.unsafe(
        `CREATE TRIGGER "accounts_guard" BEFORE INSERT OR UPDATE ON "public"."accounts" FOR EACH ROW EXECUTE FUNCTION "public"."accounts_guard"()`,
      );
    };
    const changed = 'Gatilhos diferentes do esperado: public.accounts.accounts_guard';
    const triggerCases = [
      {
        name: 'DISABLE TRIGGER do gatilho de trava',
        setup: () => central.unsafe(`ALTER TABLE "public"."accounts" DISABLE TRIGGER "accounts_guard"`),
        cleanup: () => central.unsafe(`ALTER TABLE "public"."accounts" ENABLE TRIGGER "accounts_guard"`),
        expectedError: changed,
      },
      {
        name: 'DISABLE TRIGGER USER',
        setup: () => central.unsafe(`ALTER TABLE "public"."accounts" DISABLE TRIGGER USER`),
        cleanup: () => central.unsafe(`ALTER TABLE "public"."accounts" ENABLE TRIGGER USER`),
        expectedError: changed,
      },
      {
        name: 'ENABLE REPLICA TRIGGER',
        setup: () =>
          central.unsafe(`ALTER TABLE "public"."accounts" ENABLE REPLICA TRIGGER "accounts_guard"`),
        cleanup: () => central.unsafe(`ALTER TABLE "public"."accounts" ENABLE TRIGGER "accounts_guard"`),
        expectedError: changed,
      },
      {
        name: 'ENABLE ALWAYS TRIGGER',
        setup: () => central.unsafe(`ALTER TABLE "public"."accounts" ENABLE ALWAYS TRIGGER "accounts_guard"`),
        cleanup: () => central.unsafe(`ALTER TABLE "public"."accounts" ENABLE TRIGGER "accounts_guard"`),
        expectedError: changed,
      },
      {
        name: 'CREATE OR REPLACE FUNCTION troca o corpo da trava',
        setup: () =>
          central.unsafe(
            `CREATE OR REPLACE FUNCTION "public"."accounts_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$ BEGIN RETURN NEW; END $$`,
          ),
        cleanup: () => central.unsafe(guardDef!.def),
        expectedError: changed,
      },
      {
        name: 'ALTER FUNCTION RESET search_path na trava (EDU-140)',
        setup: () => central.unsafe(`ALTER FUNCTION "public"."accounts_guard"() RESET search_path`),
        cleanup: () => central.unsafe(guardDef!.def),
        expectedError: changed,
      },
      {
        name: 'ALTER FUNCTION troca o search_path da trava (EDU-140)',
        setup: () =>
          central.unsafe(`ALTER FUNCTION "public"."accounts_guard"() SET search_path = public, pg_catalog`),
        cleanup: () => central.unsafe(guardDef!.def),
        expectedError: changed,
      },
      {
        name: 'ALTER FUNCTION põe outra configuração na trava (EDU-140)',
        setup: () => central.unsafe(`ALTER FUNCTION "public"."accounts_guard"() SET work_mem = '4MB'`),
        cleanup: () => central.unsafe(guardDef!.def),
        expectedError: changed,
      },
      {
        name: 'DROP TRIGGER do gatilho de trava',
        setup: () => central.unsafe(`DROP TRIGGER "accounts_guard" ON "public"."accounts"`),
        cleanup: restoreTrigger,
        expectedError: 'Gatilhos esperados ausentes: public.accounts.accounts_guard.',
      },
      {
        name: 'gatilho de trava com WHEN',
        setup: () =>
          central.unsafe(
            `CREATE OR REPLACE TRIGGER "accounts_guard" BEFORE INSERT OR UPDATE ON "public"."accounts" FOR EACH ROW WHEN (NEW.id IS NULL) EXECUTE FUNCTION "public"."accounts_guard"()`,
          ),
        cleanup: restoreTrigger,
        expectedError: changed,
      },
      {
        name: 'gatilho de trava só em INSERT',
        setup: () =>
          central.unsafe(
            `CREATE OR REPLACE TRIGGER "accounts_guard" BEFORE INSERT ON "public"."accounts" FOR EACH ROW EXECUTE FUNCTION "public"."accounts_guard"()`,
          ),
        cleanup: restoreTrigger,
        expectedError: changed,
      },
    ];

    const cases: {
      name: string;
      setup: () => Promise<unknown>;
      cleanup: () => Promise<unknown>;
      expectedError: string;
    }[] = [
      {
        name: 'schema extra',
        setup: async () => {
          await central.unsafe(`CREATE SCHEMA "c_extra_schema" AUTHORIZATION "finah_provisioner"`);
        },
        cleanup: async () => {
          await central.unsafe(`DROP SCHEMA IF EXISTS "c_extra_schema" CASCADE`);
        },
        expectedError: 'Schemas fora da lista permitida: c_extra_schema.',
      },
      {
        name: 'view em public',
        setup: async () => {
          await central.unsafe(`CREATE VIEW "public"."c_view_probe" AS SELECT 1 AS v`);
          await central.unsafe(`ALTER VIEW "public"."c_view_probe" OWNER TO "finah_provisioner"`);
        },
        cleanup: async () => {
          await central.unsafe(`DROP VIEW IF EXISTS "public"."c_view_probe"`);
        },
        expectedError: 'Views ou tabelas externas fora da lista permitida: public.c_view_probe.',
      },
      {
        name: 'SECURITY DEFINER em drizzle',
        setup: async () => {
          await central.unsafe(
            `CREATE FUNCTION "drizzle"."c_definer"() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS 'SELECT 1'`,
          );
          await central.unsafe(`ALTER FUNCTION "drizzle"."c_definer"() OWNER TO "finah_provisioner"`);
        },
        cleanup: async () => {
          await central.unsafe(`DROP FUNCTION IF EXISTS "drizzle"."c_definer"()`);
        },
        expectedError: 'Funções SECURITY DEFINER fora da lista revisada: drizzle.c_definer().',
      },
      {
        name: 'regra pg_rewrite fora de view (A2)',
        setup: async () => {
          await central.unsafe(
            `CREATE RULE "c_rule_probe" AS ON INSERT TO "public"."admin_audit" DO INSTEAD NOTHING`,
          );
        },
        cleanup: async () => {
          await central.unsafe(`DROP RULE IF EXISTS "c_rule_probe" ON "public"."admin_audit"`);
        },
        expectedError: 'Regras de reescrita não permitidas: public.admin_audit.c_rule_probe.',
      },
      {
        name: 'gatilho extra fora dos 3 guardas (A6)',
        setup: async () => {
          await central.unsafe(
            `CREATE FUNCTION "public"."c_trg_fn"() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'`,
          );
          await central.unsafe(
            `CREATE TRIGGER "c_trg_probe" BEFORE INSERT ON "public"."admin_audit" FOR EACH ROW EXECUTE FUNCTION "public"."c_trg_fn"()`,
          );
        },
        cleanup: async () => {
          await central.unsafe(`DROP TRIGGER IF EXISTS "c_trg_probe" ON "public"."admin_audit"`);
          await central.unsafe(`DROP FUNCTION IF EXISTS "public"."c_trg_fn"()`);
        },
        expectedError: 'Gatilhos fora da lista permitida: public.admin_audit.c_trg_probe.',
      },
      {
        name: 'default ACL fora de public',
        setup: async () => {
          await central.unsafe(
            `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "drizzle" GRANT SELECT ON TABLES TO PUBLIC`,
          );
        },
        cleanup: async () => {
          await central.unsafe(
            `ALTER DEFAULT PRIVILEGES FOR ROLE "finah_provisioner" IN SCHEMA "drizzle" REVOKE ALL ON TABLES FROM PUBLIC`,
          );
        },
        expectedError: 'Privilégios padrão fora da lista permitida',
      },
      {
        name: 'extensão fora da lista (A3)',
        setup: async () => {
          await central.unsafe(`CREATE EXTENSION "citext" SCHEMA "public"`);
        },
        cleanup: async () => {
          await central.unsafe(`DROP EXTENSION IF EXISTS "citext"`);
        },
        expectedError: 'Extensões fora da lista permitida: citext.',
      },
      {
        name: 'large object com GRANT a PUBLIC',
        setup: async () => {
          await central.unsafe(`SELECT lo_create(990002)`);
          await central.unsafe(`ALTER LARGE OBJECT 990002 OWNER TO "finah_provisioner"`);
          await central.unsafe(`GRANT SELECT ON LARGE OBJECT 990002 TO PUBLIC`);
        },
        cleanup: async () => {
          await central.unsafe(
            `SELECT lo_unlink(990002) WHERE EXISTS (SELECT 1 FROM pg_largeobject_metadata WHERE oid = 990002)`,
          );
        },
        expectedError: 'Large objects fora da lista permitida',
      },
      ...triggerCases,
    ];

    for (const c of cases) {
      await c.setup();
      try {
        await expect(applyCentralGrants(central, { requireAllTables: true }), c.name).rejects.toThrow(
          c.expectedError,
        );
      } finally {
        await c.cleanup();
      }
    }

    // Conferência direta em rollback: datacl com CONNECT/TEMPORARY para PUBLIC (A4) e dono errado (A1).
    const existingRows = await central<{ relname: string; attname: string | null }[]>`
      SELECT c.relname, a.attname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    `;
    const columnsOf = new Map<string, Set<string>>();
    for (const r of existingRows) {
      const cols = columnsOf.get(r.relname) ?? new Set<string>();
      if (r.attname !== null) cols.add(r.attname);
      columnsOf.set(r.relname, cols);
    }
    const spec = buildCentralCatalogSpec(columnsOf);
    await verifyDatabaseCatalog(central, spec);

    for (const [label, mutate, expectedError] of [
      [
        'PUBLIC CONNECT no central (A4)',
        (tx: postgres.TransactionSql) => tx.unsafe(`GRANT CONNECT ON DATABASE "${CENTRAL}" TO PUBLIC`),
        'Privilégios do banco fora da lista esperada',
      ],
      [
        'PUBLIC TEMPORARY no central (A4)',
        (tx: postgres.TransactionSql) => tx.unsafe(`GRANT TEMPORARY ON DATABASE "${CENTRAL}" TO PUBLIC`),
        'Privilégios do banco fora da lista esperada',
      ],
      [
        'tabela com dono finah_app no central (A1)',
        async (tx: postgres.TransactionSql) => {
          await tx.unsafe(`CREATE TABLE "public"."c_owner_probe" (id int)`);
          await tx.unsafe(`ALTER TABLE "public"."c_owner_probe" OWNER TO "finah_app"`);
        },
        'Donos de objetos fora da lista esperada: class:public.c_owner_probe(finah_app)',
      ],
    ] as const) {
      let auditErr: unknown;
      await central
        .begin(async (tx) => {
          await mutate(tx);
          try {
            await verifyDatabaseCatalog(tx, spec);
          } catch (err) {
            auditErr = err;
          }
          throw new Error('rollback');
        })
        .catch(() => {});
      expect(auditErr, label).toBeInstanceOf(Error);
      expect((auditErr as Error).message, label).toContain(expectedError);
    }

    // Depois da limpeza, o central segue passando.
    await applyCentralGrants(central, { requireAllTables: true });
  });

  it('central da versão anterior com trava diferente: prepare não confere, e prepare → migrate → grants corrige', async () => {
    const [guardDef] = await central<{ def: string }[]>`
      SELECT pg_get_functiondef('public.accounts_guard()'::regprocedure) AS def`;
    const changed = 'Gatilhos diferentes do esperado: public.accounts.accounts_guard';
    const dir = mkdtempSync(join(tmpdir(), 'finah-central-fix-'));
    cpSync('drizzle-central', dir, { recursive: true });
    const journalPath = join(dir, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
    };
    const last = journal.entries.at(-1)!;
    const tag = '0099_central_fix_guard';
    const when = last.when + 10_000;
    journal.entries.push({ idx: last.idx + 1, version: last.version, when, tag, breakpoints: true });
    writeFileSync(journalPath, JSON.stringify(journal, null, 2));
    writeFileSync(join(dir, `${tag}.sql`), guardDef!.def);

    // Banco como o de uma versão anterior: a trava com outro corpo.
    await central.unsafe(
      `CREATE OR REPLACE FUNCTION "public"."accounts_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$ BEGIN RETURN NEW; END $$`,
    );
    try {
      await expect(applyCentralGrants(central, { requireAllTables: true })).rejects.toThrow(changed);
      // O prepare só aperta permissões e não trava a publicação; a migração nova corrige a trava.
      await runCentralStep('prepare', urlFor(FAMILY), { dbName: CENTRAL });
      await runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PROV_PASS), {
        dbName: CENTRAL,
        migrationsFolder: dir,
      });
      await runCentralStep('grants', urlFor(FAMILY), { dbName: CENTRAL });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await central.unsafe(guardDef!.def);
      await central.unsafe(`DELETE FROM "drizzle"."__drizzle_migrations" WHERE created_at = $1`, [when]);
    }
    expect(await privilegeCatalog(central)).toEqual(EXPECTED_PRIVILEGES);
  });

  it('migrate do central: cada bloco roda com o ajuste padrão de texto, mesmo se o bloco anterior o mudar', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'finah-central-scs-'));
    cpSync('drizzle-central', dir, { recursive: true });
    const journalPath = join(dir, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
    };
    const last = journal.entries.at(-1)!;
    const tag = '0099_central_scs_probe';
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
      `SET standard_conforming_strings = off;\n--> statement-breakpoint\nSELECT 'x\\' ';`,
    );
    try {
      await expect(
        runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PROV_PASS), {
          dbName: CENTRAL,
          migrationsFolder: dir,
        }),
      ).rejects.toMatchObject({ migration: tag, cause: { code: '42601' } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('P2-3 · trava fail-closed do migrate central contra 0003 sem backfill', () => {
    async function resetGuardDbs() {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${GUARD_FAMILY} WITH (FORCE)`);
      await admin.unsafe(`DROP DATABASE IF EXISTS ${GUARD_CENTRAL} WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${GUARD_FAMILY}`);
      const fam = postgres(urlFor(GUARD_FAMILY), { max: 1, onnotice: () => {} });
      try {
        await applyRoles(fam, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
        await migrate(drizzle(fam), { migrationsFolder: 'drizzle' });
        await applyRoles(fam, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
      } finally {
        await fam.end();
      }
      await runCentralStep('prepare', urlFor(GUARD_FAMILY), { dbName: GUARD_CENTRAL });
    }

    it('cenário 1 (bloqueado): users >= 1 e accounts vazia/ausente sem backfill_closed recusa sem aplicar 0003', async () => {
      await resetGuardDbs();
      const fam = postgres(urlFor(GUARD_FAMILY), { max: 1, onnotice: () => {} });
      try {
        await fam`INSERT INTO users (name, email, password_hash) VALUES ('Rodrigo', 'guard1@central.invalid', 'hash-ficticio')`;
      } finally {
        await fam.end();
      }
      await expect(
        runCentralStep('migrate', urlFor(GUARD_FAMILY, ROLES.provisioner, PROV_PASS), {
          dbName: GUARD_CENTRAL,
        }),
      ).rejects.toThrow(/public\.users.*public\.accounts.*backfill_closed/);

      const cen = postgres(urlFor(GUARD_CENTRAL), { max: 1, onnotice: () => {} });
      try {
        const [meta] = await cen<
          { exists: boolean }[]
        >`SELECT to_regclass('public.central_meta') IS NOT NULL AS exists`;
        expect(meta?.exists).toBe(false);
      } finally {
        await cen.end();
      }
    });

    it('cenário 2 (banco novo/vazio): users = 0 passa normalmente e aplica a 0003', async () => {
      await resetGuardDbs();
      await runCentralStep('migrate', urlFor(GUARD_FAMILY, ROLES.provisioner, PROV_PASS), {
        dbName: GUARD_CENTRAL,
      });
      const cen = postgres(urlFor(GUARD_CENTRAL), { max: 1, onnotice: () => {} });
      try {
        const [closed] = await cen<{ ok: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM central_meta WHERE key = 'backfill_closed') AS ok
        `;
        expect(closed?.ok).toBe(true);
      } finally {
        await cen.end();
      }
    });

    it('cenário 3 (pós-backfill / já migrado): accounts >= 1 passa e grava backfill_closed; reexecução passa mesmo com accounts vazia', async () => {
      await resetGuardDbs();
      const fam = postgres(urlFor(GUARD_FAMILY), { max: 1, onnotice: () => {} });
      let uid: string;
      try {
        const [u] = await fam<{ id: string }[]>`
          INSERT INTO users (name, email, password_hash)
          VALUES ('Rodrigo', 'guard3b@central.invalid', 'hash-ficticio')
          RETURNING id
        `;
        uid = u!.id;
      } finally {
        await fam.end();
      }
      const cenSuper = postgres(urlFor(GUARD_CENTRAL), { max: 1, onnotice: () => {} });
      try {
        await migrate(drizzle(cenSuper), { migrationsFolder: 'drizzle-central' });
        await applyCentralGrants(cenSuper, { requireAllTables: true });
        await cenSuper`DELETE FROM central_meta WHERE key = 'backfill_closed'`;
        // Sem backfill_closed e sem accounts, mas com users >= 1 -> DEVE recusar!
        await expect(
          runCentralStep('migrate', urlFor(GUARD_FAMILY, ROLES.provisioner, PROV_PASS), {
            dbName: GUARD_CENTRAL,
          }),
        ).rejects.toThrow(/public\.users.*public\.accounts.*backfill_closed/);
        // Com accounts >= 1 (pós-backfill) e sem backfill_closed -> passa!
        await cenSuper`
          INSERT INTO accounts (id, email, name, password_hash)
          VALUES (${uid}, 'guard3b@central.invalid', 'Rodrigo', 'hash-ficticio')
        `;
        await runCentralStep('migrate', urlFor(GUARD_FAMILY, ROLES.provisioner, PROV_PASS), {
          dbName: GUARD_CENTRAL,
        });
        // Com backfill_closed presente, mesmo se accounts fosse esvaziada -> passa!
        await cenSuper`INSERT INTO central_meta (key) VALUES ('backfill_closed') ON CONFLICT DO NOTHING`;
        await cenSuper`DELETE FROM accounts`;
        await runCentralStep('migrate', urlFor(GUARD_FAMILY, ROLES.provisioner, PROV_PASS), {
          dbName: GUARD_CENTRAL,
        });
      } finally {
        await cenSuper.end();
      }
    });
  });

  it('P2-2 · seed com papéis mínimos (provisioner para households, finah_app para users/accounts/memberships) → login sem cópia manual', async () => {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${GUARD_FAMILY} WITH (FORCE)`);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${GUARD_CENTRAL} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${GUARD_FAMILY}`);
    const famSuper = postgres(urlFor(GUARD_FAMILY), { max: 1, onnotice: () => {} });
    try {
      await applyRoles(famSuper, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
      await migrate(drizzle(famSuper), { migrationsFolder: 'drizzle' });
      await applyRoles(famSuper, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
    } finally {
      await famSuper.end();
    }
    await runCentralStep('prepare', urlFor(GUARD_FAMILY), { dbName: GUARD_CENTRAL });
    await runCentralStep('migrate', urlFor(GUARD_FAMILY, ROLES.provisioner, PROV_PASS), {
      dbName: GUARD_CENTRAL,
    });
    await runCentralStep('grants', urlFor(GUARD_FAMILY), { dbName: GUARD_CENTRAL });

    const provCen = postgres(urlFor(GUARD_CENTRAL, ROLES.provisioner, PROV_PASS), {
      max: 1,
      onnotice: () => {},
    });
    const famApp = postgres(urlFor(GUARD_FAMILY, ROLES.app, APP_PASS), { max: 1, onnotice: () => {} });
    const cenApp = postgres(urlFor(GUARD_CENTRAL, ROLES.app, APP_PASS), { max: 1, onnotice: () => {} });
    try {
      // finah_app continua sem INSERT em households
      await expectInsufficientPrivilege(
        () => cenApp`INSERT INTO households (db_name, status) VALUES ('hh_proibido', 'active')`,
      );
      // Passo 1: finah_provisioner registra a Família em households
      await seedHousehold(drizzle(provCen, { schema: centralSchema }), GUARD_FAMILY);
      // Passo 2: finah_app roda o seed (Família + accounts/memberships no central) sem superusuário
      const cfg = seedConfigFromEnv({
        SEED_USER1_NAME: 'Rodrigo',
        SEED_USER1_EMAIL: 'seed.rodrigo@central.invalid',
        SEED_USER1_PASSWORD: 'senha-seed-ficticia-1',
        SEED_USER2_NAME: 'Esposa',
        SEED_USER2_EMAIL: 'seed.esposa@central.invalid',
        SEED_USER2_PASSWORD: 'senha-seed-ficticia-2',
        SEED_OPENING_BALANCE: '1.000,00',
        SEED_OPENING_BALANCE_DATE: '2026-10-01',
      });
      const cdbApp = drizzle(cenApp, { schema: centralSchema });
      const fdbApp = drizzle(famApp, { schema: familySchema });
      await seed(fdbApp, cfg, { db: cdbApp, ensureHousehold: false });
      // 2ª rodada idempotente como finah_app
      await seed(fdbApp, cfg, { db: cdbApp, ensureHousehold: false });

      // Login real como finah_app no central, sem cópia manual
      const keys = deriveKeys('auth-secret-seed-min-roles');
      const nowMs = 1_800_000_000_000;
      const limiter = new LoginRateLimiter();
      const begin = await beginLogin(
        cdbApp,
        limiter,
        { email: 'seed.rodrigo@central.invalid', password: 'senha-seed-ficticia-1', ip: '127.0.0.1' },
        keys,
      );
      expect(begin.ok && begin.step).toBe('enroll');
      if (!begin.ok || begin.step !== 'enroll') return;
      const code = totpCode(begin.enrollment.secret, totpStep(nowMs));
      const authRes = await authenticate(
        cdbApp,
        limiter,
        { email: 'seed.rodrigo@central.invalid', password: 'senha-seed-ficticia-1', code, ip: '127.0.0.1' },
        { ...keys, nowMs },
      );
      expect(authRes.ok).toBe(true);
      if (authRes.ok) {
        expect(await validSession(cdbApp, authRes.user.id, authRes.user.sessionVersion)).toEqual(
          expect.objectContaining({ dbName: GUARD_FAMILY, householdStatus: 'active' }),
        );
      }
    } finally {
      await Promise.all([provCen.end(), famApp.end(), cenApp.end()]);
    }
  });
});
