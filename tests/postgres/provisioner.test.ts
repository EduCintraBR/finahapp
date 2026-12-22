/**
 * Provas em Postgres real da EDU-105 (C3, C4, C5, C7, C8, C9, C10, C11, C12, C13, C14, C16, C17, C21, C24, C29).
 * Roda com papéis reais (`finah_provisioner`, `finah_app`, `finah_admin`) em bancos temporários apagados no fim.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_DATABASES } from '@/db/central';
import * as centralSchema from '@/db/central-schema';
import { runCentralStep } from '@/db/central-setup';
import { createHouseholdResolver, HouseholdUnavailableError } from '@/db/household-db';
import { HOUSEHOLD_MIGRATE_LOCK_KEY } from '@/db/migrate-lock';
import {
  PROVISION_STEPS,
  ProvisionHouseholdError,
  provisionHouseholdDatabase,
} from '@/db/provision-household';
import { applyRoles, ROLES } from '@/db/roles';
import * as householdSchema from '@/db/schema';
import { seedCategories } from '@/db/seed-data';
import { runAttempt } from '@/provisioner/attempt';
import {
  claimSignup,
  cleanSignup,
  cleanUnsavedCodes,
  occupiedSlots,
  signupFacts,
} from '@/provisioner/requests';
import { publishStatus } from '@/provisioner/status';
import { changePassword } from '@/server/auth/account-security';
import { CENTRAL_LOGIN_PASSWORD_MARKER, hashPassword } from '@/server/auth/password';
import { exchangeTicket, preparation } from '@/server/auth/preparation';
import { LoginRateLimiter } from '@/server/auth/rate-limit';
import { deriveKeys, seal } from '@/server/auth/secret-box';
import { validSession } from '@/server/auth/session-check';
import { parseTicket, signTicket } from '@/server/auth/signup-ticket';
import { confirmSignup } from '@/server/auth/signup-verification';
import { generateTotpSecret, totpCode, totpStep } from '@/server/auth/totp';
import {
  handleOpsHealthRequest,
  MIN_OPS_HEALTH_TOKEN_LENGTH,
  OpsHealthRateLimiter,
} from '@/server/ops-health';
import { newInviteToken, VACANCY_LOCK_KEY } from '@/server/titular-invites';

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_edu105_central_test';
const FAMILY_BOOT = 'finah_edu105_boot_test';
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const AUTH_SECRET = randomBytes(32).toString('hex');
const keys = deriveKeys(AUTH_SECRET);
const CATEGORY_COUNT = seedCategories.EXPENSE.length + seedCategories.INCOME.length;

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

describe('provisioner, limpeza e corridas em Postgres real (EDU-105)', () => {
  let superPg: postgres.Sql;
  let central: postgres.Sql;
  let provSql: postgres.Sql;
  let appSql: postgres.Sql;
  let systemDbsToRestore: string[] = [];
  const createdFamilyDbs = new Set<string>();
  const holds: (() => Promise<void>)[] = [];
  const tempDirs: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    process.env.AUTH_SECRET = AUTH_SECRET;
    superPg = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of [CENTRAL, FAMILY_BOOT]) {
      await superPg.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    }
    const open = await superPg<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${superPg([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')`;
    systemDbsToRestore = open.map((r) => r.datname);

    await superPg.unsafe(`CREATE DATABASE ${FAMILY_BOOT}`);
    const boot = postgres(urlFor(FAMILY_BOOT), { max: 1, onnotice: () => {} });
    try {
      await applyRoles(boot, {
        appPassword: APP_PASS,
        provisionerPassword: PROV_PASS,
      });
    } finally {
      await boot.end();
    }
    await runCentralStep('prepare', urlFor(FAMILY_BOOT), { dbName: CENTRAL });
    await runCentralStep('migrate', urlFor(FAMILY_BOOT, ROLES.provisioner, PROV_PASS), { dbName: CENTRAL });
    await runCentralStep('grants', urlFor(FAMILY_BOOT), { dbName: CENTRAL });

    central = postgres(urlFor(CENTRAL), { max: 4, onnotice: () => {} });
    provSql = postgres(urlFor(CENTRAL, ROLES.provisioner, PROV_PASS), { max: 4, onnotice: () => {} });
    appSql = postgres(urlFor(CENTRAL, ROLES.app, APP_PASS), { max: 4, onnotice: () => {} });
  }, 60_000);

  beforeEach(async () => {
    await central.unsafe(
      'TRUNCATE provision_retries, invites, memberships, households, accounts, admin_users, account_audit, admin_audit CASCADE',
    );
  });

  afterEach(async () => {
    while (holds.length > 0) await holds.pop()!();
    while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
  });

  afterAll(async () => {
    await appSql?.end({ timeout: 5 }).catch(() => {});
    await provSql?.end({ timeout: 5 }).catch(() => {});
    await central?.end({ timeout: 5 }).catch(() => {});
    if (superPg) {
      for (const db of [...createdFamilyDbs, CENTRAL, FAMILY_BOOT]) {
        await superPg.unsafe(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`).catch(() => {});
      }
      for (const db of systemDbsToRestore) {
        await superPg.unsafe(`GRANT CONNECT, TEMPORARY ON DATABASE "${db}" TO PUBLIC`).catch(() => {});
      }
      await superPg.end({ timeout: 5 }).catch(() => {});
    }
  }, 60_000);

  const appDb = () => drizzle(appSql, { schema: centralSchema });
  const provUrl = () => urlFor(CENTRAL, ROLES.provisioner, PROV_PASS);
  const asAdmin = <T>(fn: (tx: postgres.TransactionSql) => Promise<T>) =>
    central.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${ROLES.admin}`);
      return fn(tx);
    });

  async function seedSignup(
    opts: {
      mfa?: boolean;
      status?: 'active' | 'blocked' | 'leaving';
      usedAgoHours?: number;
      totpAgoMinutes?: number;
      withInvite?: boolean;
      name?: string;
      email?: string;
      password?: string;
      pendingSecret?: string;
    } = {},
  ) {
    const email = opts.email ?? `pessoa${++seq}@example.com`;
    const name = opts.name ?? `Pessoa Fictícia ${seq}`;
    const secret = opts.pendingSecret ?? generateTotpSecret();
    const hash = opts.password ? await hashPassword(opts.password) : 'hash-ficticio';
    const [acc] = await central<{ id: string; session_version: number }[]>`
      INSERT INTO accounts (email, name, password_hash, status, totp_secret, totp_pending_secret, totp_enabled_at)
      VALUES (
        ${email},
        ${name},
        ${hash},
        ${opts.status ?? 'active'},
        ${opts.mfa ? seal(secret, keys.key) : null},
        ${opts.mfa ? null : seal(secret, keys.key)},
        ${opts.mfa ? central`clock_timestamp() - make_interval(mins => ${opts.totpAgoMinutes ?? 0})` : null}
      )
      RETURNING id, session_version`;
    let inviteId: string | null = null;
    if (opts.withInvite !== false) {
      const { tokenHash } = newInviteToken();
      const [inv] = await central<{ id: string }[]>`
        INSERT INTO invites (token_hash, kind, expires_at, used_at, used_by_account_id)
        VALUES (
          ${tokenHash},
          'titular',
          clock_timestamp() + interval '7 days',
          clock_timestamp() - make_interval(hours => ${opts.usedAgoHours ?? 1}),
          ${acc!.id}
        )
        RETURNING id`;
      inviteId = inv!.id;
    }
    return { id: acc!.id, sessionVersion: acc!.session_version, email, name, secret, inviteId };
  }

  /** Espera até 5 s por uma condição vista de outra conexão. */
  async function waitUntil(check: () => Promise<boolean>, what: string) {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`tempo esgotado: ${what}`);
  }

  async function trackProvisioningDbs() {
    const rows = await central<{ db_name: string }[]>`SELECT db_name FROM households`;
    for (const r of rows) createdFamilyDbs.add(r.db_name);
  }

  it('C3 · provisioner ignora conta sem 2FA, blocked, leaving, sem convite ou com left_at preenchido', async () => {
    await seedSignup({ mfa: false });
    await seedSignup({ mfa: true, status: 'blocked' });
    await seedSignup({ mfa: true, status: 'leaving' });
    await seedSignup({ mfa: true, withInvite: false });
    const leftAcc = await seedSignup({ mfa: true });
    const [oldHouse] = await central<{ id: string }[]>`
      INSERT INTO households (status) VALUES ('active') RETURNING id`;
    await central`
      INSERT INTO memberships (account_id, household_id, role, left_at)
      VALUES (${leftAcc.id}, ${oldHouse!.id}, 'titular', now())`;

    expect(await claimSignup(provSql)).toBe('idle');
    const [houses] = await central<{ n: number }[]>`SELECT count(*)::int AS n FROM households`;
    expect(houses!.n).toBe(1);
  });

  it('C4 · households e memberships nascem juntos; dois provisioners criam uma Família só; trava global livre na biblioteca', async () => {
    const acc = await seedSignup({ mfa: true });
    const results = await Promise.all([claimSignup(provSql), claimSignup(provSql)]);
    expect(results.sort()).toEqual(['created', 'idle']);

    const houses = await central<{ id: string; db_name: string; status: string }[]>`
      SELECT id, db_name, status FROM households`;
    expect(houses).toHaveLength(1);
    expect(houses[0]!.status).toBe('provisioning');
    const members = await central<{ account_id: string; household_id: string; role: string }[]>`
      SELECT account_id, household_id, role FROM memberships`;
    expect(members).toEqual([{ account_id: acc.id, household_id: houses[0]!.id, role: 'titular' }]);

    // Quando a biblioteca roda, a trava global do migrate está livre (conseguimos pegá-la de outra conexão).
    let globalLockWasFree = false;
    const ran = await runAttempt(provSql, {
      running: () => true,
      url: provUrl(),
      centralDb: CENTRAL,
      report: async () => {},
      log: () => {},
      provision: async () => {
        const [lock] = await central<{ ok: boolean }[]>`
          SELECT pg_try_advisory_lock(${HOUSEHOLD_MIGRATE_LOCK_KEY[0]}::int4, ${HOUSEHOLD_MIGRATE_LOCK_KEY[1]}::int4) AS ok`;
        globalLockWasFree = Boolean(lock?.ok);
        if (globalLockWasFree) {
          await central`SELECT pg_advisory_unlock(${HOUSEHOLD_MIGRATE_LOCK_KEY[0]}::int4, ${HOUSEHOLD_MIGRATE_LOCK_KEY[1]}::int4)`;
        }
        return { dbName: houses[0]!.db_name, created: true, schemaVersion: 'v-test' };
      },
    });
    expect(ran).toBe(true);
    expect(globalLockWasFree).toBe(true);
  });

  it('C5, C8 e C14 · provisionamento completo real cria Família limpa, idempotente, bloqueada em provisioning e isolada de outra Família', async () => {
    const a1 = await seedSignup({ mfa: true, name: 'Ana Fictícia', email: 'ana.ficticia@example.com' });
    expect(await claimSignup(provSql)).toBe('created');
    await trackProvisioningDbs();

    const [h1] = await central<{ id: string; db_name: string }[]>`
      SELECT h.id, h.db_name FROM households h JOIN memberships m ON m.household_id = h.id WHERE m.account_id = ${a1.id}`;

    // C8: enquanto provisioning, o resolvedor recusa.
    const resolver = createHouseholdResolver({ baseUrl: urlFor(FAMILY_BOOT, ROLES.app, APP_PASS) });
    try {
      const provSession = await validSession(appDb(), a1.id, a1.sessionVersion);
      expect(provSession?.householdStatus).toBe('provisioning');
      await expect(resolver.getHouseholdDb(provSession!)).rejects.toThrow(HouseholdUnavailableError);

      // Provisiona de verdade como finah_provisioner.
      const ran = await runAttempt(provSql, {
        running: () => true,
        url: provUrl(),
        centralDb: CENTRAL,
        report: async () => {},
        log: () => {},
      });
      expect(ran).toBe(true);

      // C5: confere banco criado (users, bank_accounts, categories, transactions, audit_log).
      const hh1 = postgres(urlFor(h1!.db_name), { max: 1, onnotice: () => {} });
      try {
        const people = await hh1`
          SELECT id, name, email, password_hash, totp_secret, totp_pending_secret, totp_enabled_at,
                 recovery_code_hashes, pending_recovery_code_hashes
            FROM users`;
        expect(people).toEqual([
          {
            id: a1.id,
            name: 'Ana Fictícia',
            email: 'ana.ficticia@example.com',
            password_hash: CENTRAL_LOGIN_PASSWORD_MARKER,
            totp_secret: null,
            totp_pending_secret: null,
            totp_enabled_at: null,
            recovery_code_hashes: [],
            pending_recovery_code_hashes: [],
          },
        ]);

        const [todaySp] = await hh1<
          { d: string }[]
        >`SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date::text AS d`;
        const banks = await hh1`
          SELECT name, is_primary, opening_balance_cents::int AS opening, opening_balance_date::text AS date
            FROM bank_accounts`;
        expect(banks).toEqual([{ name: 'Conta principal', is_primary: true, opening: 0, date: todaySp!.d }]);

        const [cats] = await hh1<{ n: number }[]>`SELECT count(*)::int AS n FROM categories`;
        expect(cats!.n).toBe(CATEGORY_COUNT);
        const [txs] = await hh1<{ n: number }[]>`SELECT count(*)::int AS n FROM transactions`;
        expect(txs!.n).toBe(0);
        const audits = await hh1<{ entity: string; action: string }[]>`
          SELECT entity, action FROM audit_log ORDER BY entity`;
        expect(audits).toEqual([
          { entity: 'bank_accounts', action: 'CREATE' },
          { entity: 'users', action: 'CREATE' },
        ]);

        // Segunda passada sobre o mesmo banco (simulando retomada) não duplica nada.
        await central`UPDATE households SET status = 'provisioning' WHERE id = ${h1!.id}`;
        await provisionHouseholdDatabase(provUrl(), {
          dbName: h1!.db_name,
          householdId: h1!.id,
          centralDb: CENTRAL,
          seedTitular: true,
        });
        await central`UPDATE households SET status = 'active' WHERE id = ${h1!.id}`;
        const auditsAfter = await hh1`SELECT entity, action FROM audit_log ORDER BY entity`;
        expect(auditsAfter).toEqual(audits);
      } finally {
        await hh1.end();
      }

      // C8: agora active, o resolvedor aceita.
      const activeSession1 = await validSession(appDb(), a1.id, a1.sessionVersion);
      expect(activeSession1?.householdStatus).toBe('active');
      const db1 = await resolver.getHouseholdDb(activeSession1!);

      // C14: segunda Família nova nasce isolada; dado gravado na 1 não aparece na 2.
      const a2 = await seedSignup({ mfa: true, name: 'Beto Fictício', email: 'beto.ficticio@example.com' });
      expect(await claimSignup(provSql)).toBe('created');
      await trackProvisioningDbs();
      expect(
        await runAttempt(provSql, {
          running: () => true,
          url: provUrl(),
          centralDb: CENTRAL,
          report: async () => {},
          log: () => {},
        }),
      ).toBe(true);
      const activeSession2 = await validSession(appDb(), a2.id, a2.sessionVersion);
      const db2 = await resolver.getHouseholdDb(activeSession2!);

      const users1 = await db1.select({ email: householdSchema.users.email }).from(householdSchema.users);
      const users2 = await db2.select({ email: householdSchema.users.email }).from(householdSchema.users);
      expect(users1).toEqual([{ email: 'ana.ficticia@example.com' }]);
      expect(users2).toEqual([{ email: 'beto.ficticio@example.com' }]);

      // C8: Família blocked, deleting ou deleted nunca vira active pelo provisioner.
      for (const badStatus of ['blocked', 'deleting', 'deleted'] as const) {
        await central`UPDATE households SET status = ${badStatus} WHERE id = ${h1!.id}`;
        expect(
          await runAttempt(provSql, {
            running: () => true,
            url: provUrl(),
            centralDb: CENTRAL,
            report: async () => {},
            log: () => {},
          }),
        ).toBe(false);
        const [row] = await central<{ status: string }[]>`SELECT status FROM households WHERE id = ${h1!.id}`;
        expect(row!.status).toBe(badStatus);
      }
    } finally {
      await resolver.closeAll();
    }
  }, 60_000);

  it('C7 e C17 · falhas em cada passo, 3ª marca falha, LOCK_BUSY não conta tentativa, log sem PII e queda na 1ª/2ª/3ª', async () => {
    const secretName = 'Nome Secreto Fictício';
    const secretEmail = 'secreto.ficticio@example.com';
    await seedSignup({ mfa: true, name: secretName, email: secretEmail });
    expect(await claimSignup(provSql)).toBe('created');
    const [h] = await central<{ id: string; db_name: string }[]>`SELECT id, db_name FROM households`;

    const logs: string[] = [];
    const runWith = (provision: Parameters<typeof runAttempt>[1]['provision']) =>
      runAttempt(provSql, {
        running: () => true,
        url: provUrl(),
        centralDb: CENTRAL,
        report: async () => {},
        log: (l) => logs.push(l),
        provision,
      });

    // LOCK_BUSY devolve tentativa e horário anterior.
    expect(
      await runWith(async () => {
        throw new ProvisionHouseholdError('connect', '-', 'LOCK_BUSY', 'ocupada');
      }),
    ).toBe(true);
    let [state] = await central`
      SELECT provision_attempts, provision_last_try_at, provision_failed_at FROM households WHERE id = ${h!.id}`;
    expect(state!.provision_attempts).toBe(0);
    expect(state!.provision_last_try_at).toBeNull();
    expect(state!.provision_failed_at).toBeNull();

    // 1ª falha em `create` -> attempts=1, provision_failed_at ainda NULL.
    expect(
      await runWith(async () => {
        throw new ProvisionHouseholdError('create', '-', '42501', `${secretName} ${secretEmail}`);
      }),
    ).toBe(true);
    [state] = await central`
      SELECT provision_attempts, provision_failed_at FROM households WHERE id = ${h!.id}`;
    expect(state!.provision_attempts).toBe(1);
    expect(state!.provision_failed_at).toBeNull();

    // Antes de 30s não retenta; depois de 30s vai para a 2ª falha em `migrate` -> ainda sem provision_failed_at.
    expect(await runWith(async () => ({ dbName: h!.db_name, created: false, schemaVersion: 'v1' }))).toBe(
      false,
    );
    await central`UPDATE households SET provision_last_try_at = now() - interval '31 seconds' WHERE id = ${h!.id}`;
    expect(
      await runWith(async () => {
        throw new ProvisionHouseholdError('migrate', '0001', '23505', `${secretName} ${secretEmail}`);
      }),
    ).toBe(true);
    [state] = await central`
      SELECT provision_attempts, provision_failed_at FROM households WHERE id = ${h!.id}`;
    expect(state!.provision_attempts).toBe(2);
    expect(state!.provision_failed_at).toBeNull();

    // Depois de 2 min vai para a 3ª falha em `household-seed` -> grava provision_failed_at!
    await central`UPDATE households SET provision_last_try_at = now() - interval '2 minutes 1 second' WHERE id = ${h!.id}`;
    expect(
      await runWith(async () => {
        throw new ProvisionHouseholdError('household-seed', '-', '23505', `${secretName} ${secretEmail}`);
      }),
    ).toBe(true);
    [state] = await central`
      SELECT provision_attempts, provision_failed_at FROM households WHERE id = ${h!.id}`;
    expect(state!.provision_attempts).toBe(3);
    expect(state!.provision_failed_at).not.toBeNull();

    // Todos os outros passos também aceitam falha limpa sem vazar PII no log.
    for (const step of PROVISION_STEPS) {
      await central`
        UPDATE households SET provision_attempts = 0, provision_last_try_at = NULL, provision_failed_at = NULL
        WHERE id = ${h!.id}`;
      await runWith(async () => {
        throw new ProvisionHouseholdError(step, '-', '57014', `${secretName} ${secretEmail}`);
      });
    }
    const allLogs = logs.join('\n');
    expect(allLogs).not.toContain(secretName);
    expect(allLogs).not.toContain(secretEmail);
    expect(allLogs).not.toContain(h!.db_name);
    expect(allLogs).toContain(`household=${h!.id}`);

    // C17: queda na 3ª tentativa (3 iniciadas, sem provision_failed_at, > 10 min, trava livre) grava falha.
    await central`
      UPDATE households
         SET provision_attempts = 3,
             provision_failed_at = NULL,
             provision_last_try_at = now() - interval '11 minutes'
       WHERE id = ${h!.id}`;
    let reported = 0;
    await runAttempt(provSql, {
      running: () => true,
      url: provUrl(),
      centralDb: CENTRAL,
      report: async () => {
        reported++;
      },
      log: () => {},
      provision: async () => {
        throw new Error('não deveria tentar de novo');
      },
    });
    [state] = await central`SELECT provision_failed_at FROM households WHERE id = ${h!.id}`;
    expect(state!.provision_failed_at).not.toBeNull();
    expect(reported).toBeGreaterThanOrEqual(1);
  });

  it('C7 e C17 (B4) · queda real depois da migração e depois da semente, retomada na 2ª e 3ª tentativa sem duplicar', async () => {
    const acc = await seedSignup({ mfa: true, name: 'Caio Fictício', email: 'caio.ficticio@example.com' });
    expect(await claimSignup(provSql)).toBe('created');
    await trackProvisioningDbs();
    const [h] = await central<{ id: string; db_name: string }[]>`SELECT id, db_name FROM households`;

    const logs: string[] = [];
    const created: boolean[] = [];
    const runWith = (provision: Parameters<typeof runAttempt>[1]['provision']) =>
      runAttempt(provSql, {
        running: () => true,
        url: provUrl(),
        centralDb: CENTRAL,
        report: async () => {},
        log: (l) => logs.push(l),
        provision,
      });
    const houseState = async () => {
      const [row] = await central<
        { status: string; attempts: number; failed: boolean; schema_version: string | null }[]
      >`
        SELECT status, provision_attempts AS attempts, provision_failed_at IS NOT NULL AS failed, schema_version
          FROM households WHERE id = ${h!.id}`;
      return row!;
    };
    const familyRows = async () => {
      const hh = postgres(urlFor(h!.db_name), { max: 1, onnotice: () => {} });
      try {
        const [row] = await hh<{ users: number; banks: number; cats: number; audits: number }[]>`
          SELECT (SELECT count(*)::int FROM users) AS users,
                 (SELECT count(*)::int FROM bank_accounts) AS banks,
                 (SELECT count(*)::int FROM categories) AS cats,
                 (SELECT count(*)::int FROM audit_log) AS audits`;
        const ids = (await hh<{ id: string }[]>`SELECT id FROM users`).map((r) => r.id);
        return { ...row!, ids };
      } finally {
        await hh.end();
      }
    };

    // 1ª: criação, migração, privilégios e conferência reais; cai antes da semente.
    expect(
      await runWith(async (url, options) => {
        created.push((await provisionHouseholdDatabase(url, { ...options, seedTitular: false })).created);
        throw new ProvisionHouseholdError('household-seed', '-', '57P01', 'queda simulada');
      }),
    ).toBe(true);
    expect(await houseState()).toEqual({
      status: 'provisioning',
      attempts: 1,
      failed: false,
      schema_version: null,
    });
    expect(await familyRows()).toEqual({ users: 0, banks: 0, cats: CATEGORY_COUNT, audits: 0, ids: [] });

    // 2ª, retomando da 1ª: semente real gravada; cai depois da semente e antes da ativação.
    await central`UPDATE households SET provision_last_try_at = now() - interval '31 seconds' WHERE id = ${h!.id}`;
    expect(
      await runWith(async (url, options) => {
        created.push((await provisionHouseholdDatabase(url, options)).created);
        throw new Error('queda simulada antes da ativação');
      }),
    ).toBe(true);
    expect(await houseState()).toEqual({
      status: 'provisioning',
      attempts: 2,
      failed: false,
      schema_version: null,
    });
    const seeded = await familyRows();
    expect(seeded).toEqual({ users: 1, banks: 1, cats: CATEGORY_COUNT, audits: 2, ids: [acc.id] });

    // 3ª, retomando da 2ª: caminho real completo ativa a Família sem duplicar nada.
    await central`UPDATE households SET provision_last_try_at = now() - interval '2 minutes 1 second' WHERE id = ${h!.id}`;
    expect(
      await runWith(async (url, options) => {
        const result = await provisionHouseholdDatabase(url, options);
        created.push(result.created);
        return result;
      }),
    ).toBe(true);
    const finalState = await houseState();
    expect(finalState).toMatchObject({ status: 'active', attempts: 3, failed: false });
    expect(finalState.schema_version).toEqual(expect.any(String));
    expect(await familyRows()).toEqual(seeded);
    expect(created).toEqual([true, false, false]);
    expect(logs).toEqual([
      `[provision] household=${h!.id} passo=household-seed code=57P01`,
      `[provision] household=${h!.id} passo=active code=UNKNOWN`,
    ]);
  }, 120_000);

  it('C8 (B4) · mudança concorrente depois da semente: o UPDATE final não reativa Família que saiu de provisioning', async () => {
    await seedSignup({ mfa: true });
    expect(await claimSignup(provSql)).toBe('created');
    await trackProvisioningDbs();
    const [h] = await central<{ id: string }[]>`SELECT id FROM households`;

    const holder = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });
    let release!: () => void;
    let ready!: () => void;
    const readyPromise = new Promise<void>((r) => {
      ready = r;
    });
    let holdDone: Promise<unknown> = Promise.resolve();
    holds.push(async () => {
      release?.();
      await holdDone.catch(() => {});
      await holder.end({ timeout: 2 }).catch(() => {});
    });

    const logs: string[] = [];
    const run = runAttempt(provSql, {
      running: () => true,
      url: provUrl(),
      centralDb: CENTRAL,
      report: async () => {},
      log: (l) => logs.push(l),
      provision: async (url, options) => {
        const result = await provisionHouseholdDatabase(url, options);
        // Com a semente gravada, outra conexão bloqueia a Família e segura a linha até ser liberada.
        holdDone = holder.begin(async (tx) => {
          await tx`UPDATE households SET status = 'blocked' WHERE id = ${h!.id}`;
          ready();
          await new Promise<void>((r) => {
            release = r;
          });
        });
        await readyPromise;
        return result;
      },
    });

    // O UPDATE final do provisioner fica esperando a linha; só então a outra conexão confirma.
    await waitUntil(async () => {
      const [row] = await central<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = ${CENTRAL} AND usename = ${ROLES.provisioner} AND wait_event_type = 'Lock'`;
      return row!.n > 0;
    }, 'UPDATE final esperando a linha da Família');
    release();
    await holdDone;
    expect(await run).toBe(true);

    const [row] = await central<{ status: string; schema_version: string | null }[]>`
      SELECT status, schema_version FROM households WHERE id = ${h!.id}`;
    expect(row).toEqual({ status: 'blocked', schema_version: null });
    expect(logs).toEqual([`[provision] household=${h!.id} passo=active code=UNKNOWN`]);

    // Nem a passada seguinte pega a Família de volta.
    expect(
      await runAttempt(provSql, {
        running: () => true,
        url: provUrl(),
        centralDb: CENTRAL,
        report: async () => {},
        log: () => {},
        provision: async () => {
          throw new Error('não deveria tentar de novo');
        },
      }),
    ).toBe(false);
    const [after] = await central<{ status: string }[]>`SELECT status FROM households WHERE id = ${h!.id}`;
    expect(after!.status).toBe('blocked');
  }, 60_000);

  it('C9 e C10 · limpeza das 72 h apaga só a candidata certa, marca convite na mesma transação e registra só o inviteId', async () => {
    const target = await seedSignup({ mfa: false, usedAgoHours: 73 });
    const inTime = await seedSignup({ mfa: false, usedAgoHours: 24 });
    const withMfa = await seedSignup({ mfa: true, usedAgoHours: 80 });
    const blocked = await seedSignup({ mfa: false, status: 'blocked', usedAgoHours: 80 });
    const family1 = await seedSignup({ mfa: false, withInvite: false });
    const withMember = await seedSignup({ mfa: false, usedAgoHours: 80 });
    const withLeft = await seedSignup({ mfa: false, usedAgoHours: 80 });
    const [h1] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
    const [h2] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
    await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${withMember.id}, ${h1!.id}, 'titular')`;
    await central`INSERT INTO memberships (account_id, household_id, role, left_at) VALUES (${withLeft.id}, ${h2!.id}, 'titular', now())`;

    expect(await cleanSignup(provSql)).toBe(true);
    expect(await cleanSignup(provSql)).toBe(false);

    // Só `target` foi apagada; convite marcado e sem used_by_account_id; admin_audit só com inviteId.
    const remaining = (await central<{ id: string }[]>`SELECT id FROM accounts`).map((r) => r.id);
    expect(remaining).not.toContain(target.id);
    for (const kept of [inTime.id, withMfa.id, blocked.id, family1.id, withMember.id, withLeft.id]) {
      expect(remaining).toContain(kept);
    }
    const [inv] = await central<{ signup_deleted_at: Date | null; used_by_account_id: string | null }[]>`
      SELECT signup_deleted_at, used_by_account_id FROM invites WHERE id = ${target.inviteId}`;
    expect(inv!.signup_deleted_at).not.toBeNull();
    expect(inv!.used_by_account_id).toBeNull();

    const audits = await central<{ action: string; detail: unknown }[]>`
      SELECT action, detail FROM admin_audit`;
    expect(audits).toEqual([{ action: 'signup_deleted', detail: { inviteId: target.inviteId } }]);
  });

  it('C11 · corridas: confirmação contra limpeza e vínculo criado no intervalo preservam conta e vínculo', async () => {
    // 1) Confirmação segura FOR UPDATE na conta enquanto a limpeza tenta apagar -> confirmação vence.
    const acc1 = await seedSignup({ mfa: false, usedAgoHours: 71 });
    const nowMs = Date.now();
    const ticket = parseTicket(
      'verify',
      signTicket('verify', { id: acc1.id, sessionVersion: acc1.sessionVersion }, nowMs),
      nowMs,
    )!;
    const [confirmRes, cleanRes] = await Promise.all([
      confirmSignup(
        appDb(),
        ticket,
        new LoginRateLimiter(),
        '127.0.0.1',
        keys,
        totpCode(acc1.secret, totpStep(nowMs)),
        nowMs,
      ),
      cleanSignup(provSql),
    ]);
    expect(confirmRes.situacao).toBe('ok');
    expect(cleanRes).toBe(false);
    expect(await central`SELECT id FROM accounts WHERE id = ${acc1.id}`).toHaveLength(1);

    // 2) Vínculo inserido enquanto a trava das vagas está segura -> limpeza relê depois da trava e não apaga.
    const acc2 = await seedSignup({ mfa: false, usedAgoHours: 80 });
    const [house] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
    const holder = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });
    let releaseLock!: () => void;
    let lockedReady!: () => void;
    const lockedPromise = new Promise<void>((r) => {
      lockedReady = r;
    });
    const holdDone = holder.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${VACANCY_LOCK_KEY[0]}::int4, ${VACANCY_LOCK_KEY[1]}::int4)`;
      lockedReady();
      await new Promise<void>((r) => {
        releaseLock = r;
      });
      await tx`INSERT INTO memberships (account_id, household_id, role) VALUES (${acc2.id}, ${house!.id}, 'titular')`;
    });
    holds.push(async () => {
      releaseLock?.();
      await holdDone.catch(() => {});
      await holder.end({ timeout: 2 }).catch(() => {});
    });
    await lockedPromise;

    const cleanPromise = cleanSignup(provSql);
    await new Promise((r) => setTimeout(r, 50));
    releaseLock();
    await holdDone;
    expect(await cleanPromise).toBe(false);
    expect(await central`SELECT id FROM accounts WHERE id = ${acc2.id}`).toHaveLength(1);
    expect(await central`SELECT account_id FROM memberships WHERE account_id = ${acc2.id}`).toHaveLength(1);

    // 3) Vínculo criado no intervalo enquanto confirmSignup espera a trava da conta: releitura vê o vínculo e recusa.
    const acc3 = await seedSignup({ mfa: false, usedAgoHours: 1 });
    const [house3] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
    const ticket3 = parseTicket(
      'verify',
      signTicket('verify', { id: acc3.id, sessionVersion: acc3.sessionVersion }, nowMs),
      nowMs,
    )!;
    const holder3 = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });
    let release3!: () => void;
    let ready3!: () => void;
    const readyPromise3 = new Promise<void>((r) => {
      ready3 = r;
    });
    const holdDone3 = holder3.begin(async (tx) => {
      await tx`INSERT INTO memberships (account_id, household_id, role) VALUES (${acc3.id}, ${house3!.id}, 'titular')`;
      ready3();
      await new Promise<void>((r) => {
        release3 = r;
      });
    });
    holds.push(async () => {
      release3?.();
      await holdDone3.catch(() => {});
      await holder3.end({ timeout: 2 }).catch(() => {});
    });
    await readyPromise3;

    const confirm3Promise = confirmSignup(
      appDb(),
      ticket3,
      new LoginRateLimiter(),
      '127.0.0.1',
      keys,
      totpCode(acc3.secret, totpStep(nowMs)),
      nowMs,
    );
    await new Promise((r) => setTimeout(r, 50));
    release3();
    await holdDone3;
    expect(await confirm3Promise).toEqual({ situacao: 'etapa-expirada' });
    const [acc3After] = await central<{ totp_enabled_at: Date | null }[]>`
      SELECT totp_enabled_at FROM accounts WHERE id = ${acc3.id}`;
    expect(acc3After!.totp_enabled_at).toBeNull();
  });

  it('C11 (B3) · limpeza no limite das 72 h relê depois da trava: vínculo gravado após a seleção preserva conta e vínculo', async () => {
    // Portão só do teste: a leitura de `invites` espera a trava [105, 3] depois de a consulta tirar seu retrato.
    // Assim o vínculo entra entre a seleção da conta e a trava da linha, a janela que só a releitura cobre.
    await central.unsafe(`
      CREATE OR REPLACE FUNCTION finah_test_gate_b3() RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
      BEGIN
        PERFORM pg_advisory_lock_shared(105, 3);
        PERFORM pg_advisory_unlock_shared(105, 3);
        RETURN true;
      END $$`);
    holds.push(async () => {
      await central.unsafe('ALTER TABLE invites NO FORCE ROW LEVEL SECURITY');
      await central.unsafe('ALTER TABLE invites DISABLE ROW LEVEL SECURITY');
      await central.unsafe('DROP POLICY IF EXISTS finah_test_gate_b3 ON invites');
      await central.unsafe('DROP FUNCTION IF EXISTS finah_test_gate_b3()');
    });
    await central.unsafe('GRANT EXECUTE ON FUNCTION finah_test_gate_b3() TO PUBLIC');
    await central.unsafe(
      'CREATE POLICY finah_test_gate_b3 ON invites USING (finah_test_gate_b3()) WITH CHECK (true)',
    );
    await central.unsafe('ALTER TABLE invites ENABLE ROW LEVEL SECURITY');
    await central.unsafe('ALTER TABLE invites FORCE ROW LEVEL SECURITY');

    const gateWaiting = async () => {
      const [row] = await central<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_locks
         WHERE locktype = 'advisory' AND NOT granted
           AND classid::text = '105' AND objid::text = '3' AND objsubid = 2`;
      return row!.n > 0;
    };
    /** Segunda conexão: segura o portão, grava o que `write` pedir e só confirma quando liberada. */
    const holdGate = async (write: (tx: postgres.TransactionSql) => Promise<void>) => {
      const holder = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });
      let release!: () => void;
      let ready!: () => void;
      const readyPromise = new Promise<void>((r) => {
        ready = r;
      });
      const done = holder.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(105, 3)`;
        await write(tx);
        ready();
        await new Promise<void>((r) => {
          release = r;
        });
      });
      holds.push(async () => {
        release?.();
        await done.catch(() => {});
        await holder.end({ timeout: 2 }).catch(() => {});
      });
      await readyPromise;
      return async () => {
        release();
        await done;
      };
    };

    // 1) Controle: com o portão e sem vínculo, a limpeza chega a apagar. O portão não esconde a conta.
    const control = await seedSignup({ mfa: false, usedAgoHours: 80 });
    const releaseControl = await holdGate(async () => {});
    const controlClean = cleanSignup(provSql);
    await waitUntil(gateWaiting, 'limpeza parada no portão (controle)');
    await releaseControl();
    expect(await controlClean).toBe(true);
    expect(await central`SELECT id FROM accounts WHERE id = ${control.id}`).toHaveLength(0);

    // 2) Conta a 1,5 s do limite das 72 h, pelo relógio do banco: antes do limite, a limpeza não toca nela.
    const acc = await seedSignup({ mfa: false });
    await central`
      UPDATE invites
         SET used_at = clock_timestamp() - interval '72 hours' + interval '1500 milliseconds'
       WHERE id = ${acc.inviteId}`;
    expect(await cleanSignup(provSql)).toBe(false);
    expect(await central`SELECT id FROM accounts WHERE id = ${acc.id}`).toHaveLength(1);
    await waitUntil(async () => {
      const [row] = await central<{ due: boolean }[]>`
        SELECT used_at + interval '72 hours' <= clock_timestamp() AS due FROM invites WHERE id = ${acc.inviteId}`;
      return row!.due;
    }, 'limite das 72 h');

    // 3) No limite, a segunda conexão grava o vínculo enquanto a limpeza já escolheu a conta com o retrato antigo.
    const [house] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
    const releaseMember = await holdGate(async (tx) => {
      await tx`INSERT INTO memberships (account_id, household_id, role) VALUES (${acc.id}, ${house!.id}, 'titular')`;
    });
    const raceClean = cleanSignup(provSql);
    await waitUntil(gateWaiting, 'limpeza parada no portão (disputa)');
    await releaseMember();
    // Sem a releitura depois da trava, a conta seria apagada e o vínculo iria junto (ON DELETE CASCADE).
    expect(await raceClean).toBe(false);
    expect(await central`SELECT id FROM accounts WHERE id = ${acc.id}`).toHaveLength(1);
    expect(await central`SELECT account_id FROM memberships WHERE account_id = ${acc.id}`).toHaveLength(1);
    const [inv] = await central<{ signup_deleted_at: Date | null; used_by_account_id: string | null }[]>`
      SELECT signup_deleted_at, used_by_account_id FROM invites WHERE id = ${acc.inviteId}`;
    expect(inv).toEqual({ signup_deleted_at: null, used_by_account_id: acc.id });
    const audits = await central<{ detail: unknown }[]>`SELECT detail FROM admin_audit ORDER BY id`;
    expect(audits).toEqual([{ detail: { inviteId: control.inviteId } }]);
  }, 30_000);

  it('C12 e C13 · 8 situações como finah_admin, contagem de vagas sem duplicar, Cadastro apagado devolve vaga e 11ª é recusada', async () => {
    const insertInv = async (sqlExtra: {
      expiresHours?: number;
      revoked?: boolean;
      used?: boolean;
      deleted?: boolean;
      accountId?: string | null;
    }) => {
      const { tokenHash } = newInviteToken();
      const [row] = await central<{ id: string }[]>`
        INSERT INTO invites (token_hash, kind, expires_at, revoked_at, used_at, signup_deleted_at, used_by_account_id)
        VALUES (
          ${tokenHash},
          'titular',
          clock_timestamp() + make_interval(hours => ${sqlExtra.expiresHours ?? 24}),
          ${sqlExtra.revoked ? central`clock_timestamp()` : null},
          ${sqlExtra.used ? central`clock_timestamp() - interval '1 hour'` : null},
          ${sqlExtra.deleted ? central`clock_timestamp()` : null},
          ${sqlExtra.accountId ?? null}
        )
        RETURNING id`;
      return row!.id;
    };

    const idOpen = await insertInv({});
    const idExpired = await insertInv({ expiresHours: -2 });
    const idRevoked = await insertInv({ revoked: true });
    const idDeleted = await insertInv({ used: true, deleted: true });
    const idHistory = await insertInv({ used: true });
    const waitMfa = await seedSignup({ mfa: false, usedAgoHours: 1 });
    const waitHouse = await seedSignup({ mfa: true, usedAgoHours: 1 });
    const provAcc = await seedSignup({ mfa: true, usedAgoHours: 1 });
    const [hProv] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('provisioning') RETURNING id`;
    await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${provAcc.id}, ${hProv!.id}, 'titular')`;
    const activeAcc = await seedSignup({ mfa: true, usedAgoHours: 1 });
    const [hAct] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
    await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${activeAcc.id}, ${hAct!.id}, 'titular')`;
    const delHouseAcc = await seedSignup({ mfa: true, usedAgoHours: 1 });
    const [hDel] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('deleted') RETURNING id`;
    await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${delHouseAcc.id}, ${hDel!.id}, 'titular')`;

    // C12: leitura real como `finah_admin` em Postgres real.
    const { facts, adminSlots } = await asAdmin(async (tx) => ({
      facts: await signupFacts(tx),
      adminSlots: await occupiedSlots(tx),
    }));
    const byId = new Map(facts.map((f) => [f.id, f.stage.state]));
    expect(byId.get(idOpen)).toBe('open');
    expect(byId.get(idExpired)).toBe('expired');
    expect(byId.get(idRevoked)).toBe('revoked');
    expect(byId.get(idDeleted)).toBe('signup_deleted');
    expect(byId.get(idHistory)).toBe('used');
    expect(byId.get(waitMfa.inviteId!)).toBe('awaiting_mfa');
    expect(byId.get(waitHouse.inviteId!)).toBe('awaiting_household');
    expect(byId.get(provAcc.inviteId!)).toBe('awaiting_household');
    expect(byId.get(activeAcc.inviteId!)).toBe('with_household');
    expect(byId.get(delHouseAcc.inviteId!)).toBe('used');

    // C13: open(1) + waitMfa(1) + waitHouse(1) + hProv(1) + hAct(1) = 5; signup_deleted/expired/revoked/deleted = 0.
    expect(adminSlots).toBe(5);

    // Preenche até 10 Famílias ativas e tenta criar a 11ª -> 'full'.
    for (let i = 0; i < 6; i++) {
      await central`INSERT INTO households (status) VALUES ('active')`;
    }
    // Agora há 8 households não-deleted + 3 convites ocupando vaga = 11 -> 11ª recusada.
    expect(await occupiedSlots(provSql)).toBe(11);
    expect(await claimSignup(provSql)).toBe('full');
  });

  it('C16 · Tentar de novo: dois cliques juntos geram um pedido só, limites de 10 min e 3/dia, painel passa e outra Família é recusada', async () => {
    const acc = await seedSignup({ mfa: true });
    const other = await seedSignup({ mfa: true });
    const [h] = await central<{ id: string }[]>`
      INSERT INTO households (status, provision_failed_at)
      VALUES ('provisioning', clock_timestamp() - interval '20 minutes')
      RETURNING id`;
    const [hOther] = await central<{ id: string }[]>`
      INSERT INTO households (status, provision_failed_at)
      VALUES ('provisioning', clock_timestamp() - interval '20 minutes')
      RETURNING id`;
    await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${acc.id}, ${h!.id}, 'titular')`;
    await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${other.id}, ${hOther!.id}, 'titular')`;

    const ticket = parseTicket(
      'prepare',
      signTicket('prepare', { id: acc.id, sessionVersion: acc.sessionVersion }),
    )!;

    // Dois cliques ao mesmo tempo -> exatamente 1 linha em provision_retries.
    const [r1, r2] = await Promise.all([
      preparation(appDb(), ticket, true),
      preparation(appDb(), ticket, true),
    ]);
    expect(r1).toEqual({ situacao: 'preparando' });
    expect(r2).toEqual({ situacao: 'preparando' });
    let [cnt] = await central<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM provision_retries WHERE household_id = ${h!.id}`;
    expect(cnt!.n).toBe(1);

    // Falha logo em seguida: 2º clique em < 10 min é recusado (`aguarde`), sem criar linha.
    await central`UPDATE households SET provision_failed_at = clock_timestamp() + interval '1 second' WHERE id = ${h!.id}`;
    const waitRes = await preparation(appDb(), ticket, true);
    expect(waitRes?.situacao).toBe('aguarde');
    [cnt] = await central<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM provision_retries WHERE household_id = ${h!.id}`;
    expect(cnt!.n).toBe(1);

    // 4º do dia é recusado (`limite-do-dia`), mas pedido do painel passa!
    // Os dois extras ficam no início do dia de São Paulo: o teste não depende da hora em que roda.
    await central`
      WITH dia AS (
        SELECT date_trunc('day', clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')
          AT TIME ZONE 'America/Sao_Paulo' AS inicio)
      INSERT INTO provision_retries (household_id, requested_by_account_id, created_at)
      SELECT ${h!.id}, ${acc.id}, least(clock_timestamp(), dia.inicio + s * interval '1 second')
      FROM dia, (VALUES (0), (1)) AS v(s)`;
    expect(await preparation(appDb(), ticket, true)).toEqual({ situacao: 'limite-do-dia' });

    const [admin] = await central<{ id: string }[]>`
      INSERT INTO admin_users (email, password_hash) VALUES ('admin@example.com', 'x') RETURNING id`;
    await asAdmin(async (tx) => {
      await tx`
        INSERT INTO provision_retries (household_id, requested_by_admin_id)
        VALUES (${h!.id}, ${admin!.id})`;
    });

    // Conta só pede para a própria Família: tentar inserir para outra Família como `finah_app` falha no gatilho.
    await expect(
      appSql`INSERT INTO provision_retries (household_id, requested_by_account_id) VALUES (${hOther!.id}, ${acc.id})`,
    ).rejects.toThrow();
  });

  it('C21 e C24 · duas trocas ao mesmo tempo abrem uma sessão só; trocar senha no meio invalida o tíquete', async () => {
    const acc = await seedSignup({ mfa: true, password: 'quatro tijolos azuis' });
    const [h] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
    await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${acc.id}, ${h!.id}, 'titular')`;

    // C21: duas trocas simultâneas com o mesmo tíquete -> exatamente 1 vence.
    const t1 = parseTicket('prepare', signTicket('prepare', { id: acc.id, sessionVersion: 1 }))!;
    const [u1, u2] = await Promise.all([exchangeTicket(appDb(), t1), exchangeTicket(appDb(), t1)]);
    const winners = [u1, u2].filter(Boolean);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.sessionVersion).toBe(2);

    // C24: senha trocada entre o tíquete e a troca -> recusada.
    const t2 = parseTicket('prepare', signTicket('prepare', { id: acc.id, sessionVersion: 2 }))!;
    await changePassword(appDb(), acc.id, {
      current: 'quatro tijolos azuis',
      next: 'cinco pedras brancas',
      confirm: 'cinco pedras brancas',
    });
    expect(await exchangeTicket(appDb(), t2)).toBeNull();
  });

  it('C29 · aviso operacional real: falha, teto e espera > 10 min dão 503; exceções dão 200; sem PII', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'finah-c29-'));
    tempDirs.push(dir);
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const token = 'a'.repeat(MIN_OPS_HEALTH_TOKEN_LENGTH);
    const workerFile = join(dir, 'worker-heartbeat');
    await writeFile(workerFile, 'ok\n');
    await utimes(workerFile, new Date(nowMs - 30_000), new Date(nowMs - 30_000));
    const backupFile = join(dir, 'backup-status.json');
    await writeFile(backupFile, JSON.stringify({ status: 'ok', timestamp: nowSec - 60, offsite: 'ok' }));
    const provFile = join(dir, 'provisioner-status.json');

    const ask = () =>
      handleOpsHealthRequest(
        new Request('http://localhost:3000/api/health/ops', {
          headers: { authorization: `Bearer ${token}`, 'x-real-ip': '203.0.113.5' },
        }),
        {
          env: {
            OPS_HEALTH_TOKEN: token,
            WORKER_HEARTBEAT_FILE: workerFile,
            BACKUP_STATUS_FILE: backupFile,
            WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
            DRILL_STATUS_FILE: join(dir, 'restore-drill.json'),
            PROVISIONER_STATUS_FILE: provFile,
          },
          nowMs,
          limiter: new OpsHealthRateLimiter(),
        },
      );

    // Casos que NÃO devem alarmar (200): conta com left_at, conta blocked, Família blocked/deleting com falha antiga,
    // e pedido aceito há < 10 min com 2FA antigo (> 10 min).
    const secretName = 'Maria Sem Vazamento';
    const secretEmail = 'maria.sem.vazamento@example.com';
    const leftAcc = await seedSignup({ mfa: true, totpAgoMinutes: 20, name: secretName, email: secretEmail });
    const [hLeft] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
    await central`INSERT INTO memberships (account_id, household_id, role, left_at) VALUES (${leftAcc.id}, ${hLeft!.id}, 'titular', now())`;

    await seedSignup({ mfa: true, status: 'blocked', totpAgoMinutes: 20 });
    await central`INSERT INTO households (status, provision_failed_at) VALUES ('blocked', now() - interval '1 hour')`;
    await central`INSERT INTO households (status, provision_failed_at) VALUES ('deleting', now() - interval '1 hour')`;

    const retriedAcc = await seedSignup({ mfa: true, totpAgoMinutes: 30 });
    const [hRetried] = await central<
      { id: string }[]
    >`INSERT INTO households (status) VALUES ('provisioning') RETURNING id`;
    await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${retriedAcc.id}, ${hRetried!.id}, 'titular')`;
    await central`
      INSERT INTO provision_retries (household_id, requested_by_account_id, created_at)
      VALUES (${hRetried!.id}, ${retriedAcc.id}, now() - interval '2 minutes')`;

    await publishStatus(provSql, provFile, 0, nowMs);
    let res = await ask();
    expect(res.status).toBe(200);
    expect((await res.json()).provisioner).toMatchObject({ ok: true, status: 'ok' });

    // 1) Teto cheio -> 503 failed
    await publishStatus(provSql, provFile, 1, nowMs);
    res = await ask();
    expect(res.status).toBe(503);
    expect((await res.json()).provisioner).toMatchObject({ ok: false, status: 'failed' });

    // 2) Conta esperando > 10 min sem Família -> 503 failed
    const waitingAcc = await seedSignup({ mfa: true, totpAgoMinutes: 12 });
    await publishStatus(provSql, provFile, 0, nowMs);
    res = await ask();
    expect(res.status).toBe(503);
    const bodyText = await res.text();
    const fileText = await readFile(provFile, 'utf8');
    for (const text of [bodyText, fileText]) {
      expect(text).not.toContain(secretName);
      expect(text).not.toContain(secretEmail);
      expect(text).not.toContain(waitingAcc.id);
      expect(text).not.toContain(hRetried!.id);
    }

    // 3) Falha gravada em Família provisioning -> 503 failed
    await central`DELETE FROM accounts WHERE id = ${waitingAcc.id}`;
    await central`UPDATE households SET provision_failed_at = now() WHERE id = ${hRetried!.id}`;
    await publishStatus(provSql, provFile, 0, nowMs);
    res = await ask();
    expect(res.status).toBe(503);
    expect((await res.json()).provisioner).toMatchObject({ ok: false, status: 'failed' });
  });

  describe('EDU-202 · limpeza do "Guardei" vencido em Postgres real', () => {
    const PENDING = ['hash-ficticio-1', 'hash-ficticio-2'];

    /** Conta com 2FA ligado há `hours` horas e códigos pendentes (dados fictícios). */
    async function seedPending(hours: number, opts: Parameters<typeof seedSignup>[0] = {}) {
      const acc = await seedSignup({
        mfa: true,
        totpAgoMinutes: hours * 60,
        usedAgoHours: hours + 1,
        ...opts,
      });
      await central`UPDATE accounts SET pending_recovery_code_hashes = ${PENDING}::text[] WHERE id = ${acc.id}`;
      return acc;
    }

    async function auditAgo(accountId: string, mfa: string, hours: number) {
      await central`
        INSERT INTO account_audit (account_id, action, after, created_at)
        VALUES (${accountId}, 'UPDATE', ${central.json({ mfa })}, clock_timestamp() - make_interval(hours => ${hours}))`;
    }

    const accountIds = async () =>
      (await central<{ id: string }[]>`SELECT id FROM accounts`).map((r) => r.id);

    it('apaga só a conta vencida (72 h do 2FA ou da última troca), marca o convite e registra só o inviteId', async () => {
      const target = await seedPending(73);
      const inTime = await seedPending(71);
      const renewedInTime = await seedPending(90);
      await auditAgo(renewedInTime.id, 'recovery_codes_regenerated', 71);
      const otherMark = await seedPending(90);
      await auditAgo(otherMark.id, 'recovery_codes_saved', 1);
      await auditAgo(otherMark.id, 'enabled', 1);
      const neighbour = await seedPending(90);
      const saved = await seedSignup({ mfa: true, totpAgoMinutes: 90 * 60 });
      const noMfa = await seedSignup({ mfa: false, usedAgoHours: 1 });
      await central`UPDATE accounts SET pending_recovery_code_hashes = ${PENDING}::text[] WHERE id = ${noMfa.id}`;
      const blocked = await seedPending(90, { status: 'blocked' });
      const withMember = await seedPending(90);
      const [house] = await central<
        { id: string }[]
      >`INSERT INTO households (status) VALUES ('active') RETURNING id`;
      await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${withMember.id}, ${house!.id}, 'titular')`;

      // Vencidas: target, otherMark e neighbour; a ordem segue used_at, então cada chamada leva uma só.
      const results = [];
      for (let i = 0; i < 4; i++) results.push(await cleanUnsavedCodes(provSql));
      expect(results).toEqual([true, true, true, false]);

      const remaining = await accountIds();
      for (const gone of [target.id, otherMark.id, neighbour.id]) expect(remaining).not.toContain(gone);
      for (const kept of [inTime.id, renewedInTime.id, saved.id, noMfa.id, blocked.id, withMember.id]) {
        expect(remaining).toContain(kept);
      }

      const marked = await central<{ id: string; used_by_account_id: string | null }[]>`
        SELECT id, used_by_account_id FROM invites WHERE signup_deleted_at IS NOT NULL`;
      marked.sort((x, y) => x.id.localeCompare(y.id));
      const goneInvites = [target.inviteId!, otherMark.inviteId!, neighbour.inviteId!].sort((x, y) =>
        x.localeCompare(y),
      );
      expect(marked).toEqual(goneInvites.map((id) => ({ id, used_by_account_id: null })));

      const audits = await central<{ action: string; detail: unknown }[]>`
        SELECT action, detail FROM admin_audit`;
      audits.sort((x, y) => JSON.stringify(x.detail).localeCompare(JSON.stringify(y.detail)));
      expect(audits).toEqual(
        goneInvites.map((inviteId) => ({ action: 'signup_deleted', detail: { inviteId } })),
      );

      // A limpeza das 72 h sem 2FA não leva conta com 2FA; o pedido de Família não leva conta com códigos pendentes.
      expect(await cleanSignup(provSql)).toBe(false);
      expect(await claimSignup(provSql)).toBe('created');
      const [member] = await central<{ account_id: string }[]>`
        SELECT account_id FROM memberships WHERE account_id <> ${withMember.id}`;
      expect(member!.account_id).toBe(saved.id);
    });

    it('"Guardei" com a trava da conta vence a limpeza; a conta fica e a limpeza não volta a pegá-la', async () => {
      const acc = await seedPending(73);
      const holder = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });
      let release!: () => void;
      let ready!: () => void;
      const readyPromise = new Promise<void>((r) => {
        ready = r;
      });
      const holdDone = holder.begin(async (tx) => {
        await tx`
          UPDATE accounts
             SET recovery_code_hashes = pending_recovery_code_hashes, pending_recovery_code_hashes = '{}'
           WHERE id = ${acc.id}`;
        ready();
        await new Promise<void>((r) => {
          release = r;
        });
      });
      holds.push(async () => {
        release?.();
        await holdDone.catch(() => {});
        await holder.end({ timeout: 2 }).catch(() => {});
      });
      await readyPromise;

      expect(await cleanUnsavedCodes(provSql)).toBe(false);
      release();
      await holdDone;
      expect(await cleanUnsavedCodes(provSql)).toBe(false);
      expect(await accountIds()).toContain(acc.id);
      const [inv] = await central<{ signup_deleted_at: Date | null }[]>`
        SELECT signup_deleted_at FROM invites WHERE id = ${acc.inviteId}`;
      expect(inv!.signup_deleted_at).toBeNull();
      expect(await central`SELECT 1 FROM admin_audit`).toHaveLength(0);
    });

    it('estado do provisioner conta os "Guardei" pendentes, sem dado pessoal e sem mudar o resultado', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'finah-edu202-'));
      tempDirs.push(dir);
      const provFile = join(dir, 'provisioner-status.json');
      const nowMs = Date.now();
      const secretName = 'Rita Sem Vazamento';
      const secretEmail = 'rita.sem.vazamento@example.com';
      const pendingAcc = await seedPending(1, { name: secretName, email: secretEmail });
      await seedPending(80);
      await seedPending(80, { status: 'blocked' });
      await seedSignup({ mfa: true, totpAgoMinutes: 1 });

      await publishStatus(provSql, provFile, 0, nowMs);
      const text = await readFile(provFile, 'utf8');
      expect(JSON.parse(text)).toMatchObject({ unsaved: 2, failed: 0, full: 0 });
      for (const leak of [secretName, secretEmail, pendingAcc.id, pendingAcc.inviteId!]) {
        expect(text).not.toContain(leak);
      }

      expect(await cleanUnsavedCodes(provSql)).toBe(true);
      await publishStatus(provSql, provFile, 0, nowMs);
      expect(JSON.parse(await readFile(provFile, 'utf8'))).toMatchObject({ unsaved: 1 });
    });
  });
});
