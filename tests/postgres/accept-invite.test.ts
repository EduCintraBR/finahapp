/**
 * Corridas do aceite do convite de titular (EDU-104, provas B2 e B10) em Postgres real, com o app como `finah_app` e as
 * permissões e gatilhos de verdade. Usa `DATABASE_URL` (superusuário) e bancos temporários próprios, apagados no fim.
 */
import { randomBytes } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_DATABASES } from '@/db/central';
import * as centralSchema from '@/db/central-schema';
import { runCentralStep } from '@/db/central-setup';
import { applyRoles, ROLES } from '@/db/roles';
import { acceptInvite } from '@/server/auth/accept-invite';
import { LoginRateLimiter } from '@/server/auth/rate-limit';
import { newInviteToken, VACANCY_LOCK_KEY } from '@/server/titular-invites';

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_convite_central_test';
const FAMILY = 'finah_convite_family_test';
const TEST_DBS = [CENTRAL, FAMILY];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const PASSWORD = 'quatro tijolos azuis';
const MAX_VACANCIES = 10;
const REFUSED = { ok: false, reason: 'refused' };

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

describe('corridas do aceite do convite de titular (EDU-104)', () => {
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let app: postgres.Sql;
  let systemDbsToRestore: string[] = [];
  let n = 0;
  let holds: (() => Promise<void>)[] = [];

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
    await runCentralStep('prepare', urlFor(FAMILY), { dbName: CENTRAL });
    await runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PROV_PASS), { dbName: CENTRAL });
    await runCentralStep('grants', urlFor(FAMILY), { dbName: CENTRAL });
    central = postgres(urlFor(CENTRAL), { max: 4, onnotice: () => {} });
    app = postgres(urlFor(CENTRAL, ROLES.app, APP_PASS), { max: 4, onnotice: () => {} });
  });

  beforeEach(async () => {
    await central.unsafe('TRUNCATE invites, memberships, households, accounts, account_audit CASCADE');
  });

  // Teste que falha no meio solta a própria trava: sem isto o TRUNCATE seguinte esperaria para sempre.
  afterEach(async () => {
    for (const release of holds) await release();
    holds = [];
  });

  afterAll(async () => {
    await app?.end({ timeout: 5 }).catch(() => {});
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

  const accept = (token: string) =>
    acceptInvite(
      drizzle(app, { schema: centralSchema }),
      new LoginRateLimiter(),
      {
        token,
        name: 'Pessoa Fictícia',
        email: `corrida${++n}@example.com`,
        password: PASSWORD,
        passwordRepeat: PASSWORD,
        ip: '127.0.0.1',
      },
      randomBytes(32),
    );

  async function invite(seconds: number) {
    const { token, tokenHash } = newInviteToken();
    await central`
      INSERT INTO invites (token_hash, kind, expires_at)
      VALUES (${tokenHash}, 'titular', clock_timestamp() + make_interval(secs => ${seconds}))
    `;
    return { token, tokenHash };
  }

  const lockVacancies = (tx: postgres.TransactionSql) =>
    tx`SELECT pg_advisory_xact_lock(${VACANCY_LOCK_KEY[0]}::int4, ${VACANCY_LOCK_KEY[1]}::int4)`;

  /** Espera `count` conexões paradas numa trava do tipo pedido. */
  const waiting = (locktype: 'advisory' | 'relation', count: number) =>
    vi.waitFor(
      async () => {
        const [row] = await central<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks l
           WHERE NOT l.granted AND l.locktype = ${locktype}
             AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
        `;
        expect(row!.n).toBe(count);
      },
      { timeout: 10_000, interval: 20 },
    );

  /** Segura uma trava em outra conexão até `release()`. */
  async function hold(take: (tx: postgres.TransactionSql) => Promise<unknown>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const ready = new Promise<void>((resolve) => (taken = resolve));
    const done = central.begin(async (tx) => {
      await take(tx);
      taken();
      await gate;
    });
    await Promise.race([ready, done]);
    const letGo = async () => {
      release();
      await done;
    };
    holds.push(letGo);
    return letGo;
  }

  const countVacancies = async (sql: postgres.Sql | postgres.TransactionSql) =>
    (
      await sql<{ n: number }[]>`
        SELECT ((SELECT count(*) FROM households WHERE status <> 'deleted')
              + (SELECT count(*) FROM invites i
                  WHERE i.kind = 'titular'
                    AND ((i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > clock_timestamp())
                      OR (i.used_by_account_id IS NOT NULL
                          AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.account_id = i.used_by_account_id))))
               )::int AS n
      `
    )[0]!.n;

  /** Faz o papel do painel (EDU-99): trava das vagas, conta e só então cria. Devolve se criou. */
  const panelCreates = () =>
    central.begin(async (tx) => {
      await lockVacancies(tx);
      if ((await countVacancies(tx)) >= MAX_VACANCIES) return false;
      await tx`
        INSERT INTO invites (token_hash, kind, expires_at)
        VALUES (${newInviteToken().tokenHash}, 'titular', clock_timestamp() + interval '1 day')
      `;
      return true;
    });

  it('B2 · dois aceites ao mesmo tempo com o mesmo convite: uma conta só', async () => {
    const { token } = await invite(60);
    // Os dois passam da primeira conferência e param juntos na trava das vagas.
    const release = await hold(lockVacancies);
    const both = Promise.all([accept(token), accept(token)]);
    await waiting('advisory', 2);
    await release();

    const results = await both;
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([REFUSED]);
    const [row] = await central<{ accounts: number; audit: number; used: number }[]>`
      SELECT (SELECT count(*)::int FROM accounts) AS accounts,
             (SELECT count(*)::int FROM account_audit) AS audit,
             (SELECT count(*)::int FROM invites WHERE used_by_account_id IS NOT NULL) AS used
    `;
    expect({ ...row }).toEqual({ accounts: 1, audit: 1, used: 1 });
  });

  describe('B10 · com 9 vagas ocupadas, aceite no limite da validade contra convite novo no painel', () => {
    beforeEach(async () => {
      await central`INSERT INTO households (status) SELECT 'active'::household_status FROM generate_series(1, 9)`;
    });

    it('aceite primeiro: o painel espera, vê a vaga usada e não cria', async () => {
      const { token, tokenHash } = await invite(3);
      // O aceite para na auditoria, já com o convite usado e ainda sem confirmar.
      const release = await hold((tx) => tx`LOCK TABLE account_audit IN SHARE MODE`);
      const accepted = accept(token);
      await waiting('relation', 1);
      await vi.waitFor(
        async () => {
          const [row] = await central<{ expired: boolean }[]>`
            SELECT expires_at <= clock_timestamp() AS expired FROM invites WHERE token_hash = ${tokenHash}
          `;
          expect(row!.expired).toBe(true);
        },
        { timeout: 10_000, interval: 100 },
      );
      const created = panelCreates();
      await Promise.race([waiting('advisory', 1), created]);
      await release();

      expect(await accepted).toMatchObject({ ok: true });
      expect(await created).toBe(false);
      expect(await countVacancies(central)).toBe(MAX_VACANCIES);
    });

    it('painel primeiro: o convite vence enquanto o aceite espera, e o aceite é recusado', async () => {
      const { token, tokenHash } = await invite(60);
      const release = await hold(lockVacancies);
      const accepted = accept(token);
      await waiting('advisory', 1);
      // Vence agora: depois do começo da transação do aceite, antes de ela usar o convite.
      await central`UPDATE invites SET expires_at = clock_timestamp() WHERE token_hash = ${tokenHash}`;
      expect(await countVacancies(central)).toBe(9);
      await central`
        INSERT INTO invites (token_hash, kind, expires_at)
        VALUES (${newInviteToken().tokenHash}, 'titular', clock_timestamp() + interval '1 day')
      `;
      await release();

      expect(await accepted).toEqual(REFUSED);
      expect(await countVacancies(central)).toBe(MAX_VACANCIES);
      const [row] = await central<{ n: number }[]>`SELECT count(*)::int AS n FROM accounts`;
      expect(row!.n).toBe(0);
    });
  });
});
