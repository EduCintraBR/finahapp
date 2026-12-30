/**
 * Provas em Postgres real do resolvedor por Família (EDU-83, Famílias F1-4).
 * Usa `DATABASE_URL` (superusuário) só para criar bancos temporários; o resolvedor conecta como `finah_app`.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CENTRAL_POOL_MAX } from '@/db/central-client';
import {
  APP_CONNECTION_BUDGET,
  createHouseholdResolver,
  type HouseholdResolver,
  HouseholdMaintenanceError,
  HouseholdUnavailableError,
  MAX_HOUSEHOLD_POOLS,
} from '@/db/household-db';
import { applyRoles, ROLES } from '@/db/roles';
import { EXPECTED_SCHEMA_VERSION } from '@/db/schema-version';
import type { AnyDB } from '@/db/client';
import type { ValidSession } from '@/server/auth/session-check';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const FAMILIES = 30;
const DBS = Array.from({ length: FAMILIES }, (_, i) => `hh_resolver_test_${i + 1}`);
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

/** Linhas de um `execute` no banco da Família (o tipo genérico do Drizzle não traz as linhas). */
async function rowsOf<T>(db: AnyDB, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

function session(n: number, over: Partial<ValidSession> = {}): ValidSession {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    name: 'Teste',
    email: `t${n}@exemplo.test`,
    householdId: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    dbName: DBS[n - 1]!,
    householdStatus: 'active',
    schemaVersion: EXPECTED_SCHEMA_VERSION,
    ...over,
  };
}

describe('resolvedor por Família em Postgres real (EDU-83)', () => {
  let admin: postgres.Sql;
  const resolvers: HouseholdResolver[] = [];
  const appBase = () => urlFor('postgres', ROLES.app, APP_PASS);

  function resolver(maxPools?: number): HouseholdResolver {
    const r = createHouseholdResolver({ baseUrl: appBase(), maxPools, log: () => {} });
    resolvers.push(r);
    return r;
  }

  /** Conexões do finah_app abertas em cada banco de teste. */
  async function appConnections(): Promise<Map<string, number>> {
    const rows = await admin<{ datname: string; n: number }[]>`
      SELECT datname, count(*)::int AS n FROM pg_stat_activity
       WHERE usename = ${ROLES.app} AND datname IN ${admin(DBS)}
       GROUP BY datname
    `;
    return new Map(rows.map((r) => [r.datname, r.n]));
  }

  async function waitFor(check: () => Promise<boolean>, ms = 8000): Promise<void> {
    const until = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > until) throw new Error('tempo esgotado esperando o Postgres');
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of DBS) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${db}`);
    }
    const first = postgres(urlFor(DBS[0]!), { max: 1, onnotice: () => {} });
    try {
      await applyRoles(first, { appPassword: APP_PASS, provisionerPassword: PROV_PASS });
    } finally {
      await first.end();
    }
  });

  afterAll(async () => {
    for (const r of resolvers) await r.closeAll().catch(() => {});
    if (admin) {
      for (const db of DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
      await admin.end({ timeout: 5 }).catch(() => {});
    }
  });

  it('C3/C4 · conecta como finah_app no banco da Família, sem SET de sessão', async () => {
    const r = resolver();
    const db = await r.getHouseholdDb(session(1));
    const [row] = await rowsOf<{ db: string; usr: string; role: string }>(
      db,
      sql`select current_database() as db, current_user as usr, current_setting('role') as role`,
    );
    expect(row).toEqual({ db: DBS[0], usr: ROLES.app, role: 'none' });
    await r.closeAll();
  });

  it('C5 · 10 requisições paralelas da mesma Família: 1 pool, no máximo 2 conexões', async () => {
    const r = resolver();
    const dbs = await Promise.all(Array.from({ length: 10 }, () => r.getHouseholdDb(session(2))));
    expect(new Set(dbs).size).toBe(1);
    await Promise.all(dbs.map((db) => db.execute(sql`select pg_sleep(0.05)`)));
    expect((await appConnections()).get(DBS[1]!)).toBeLessThanOrEqual(2);
    expect(r.size()).toBe(1);
    await r.closeAll();
  });

  it('C2 · Família blocked com cache quente: recusada, sem consulta nova e conexões fechadas', async () => {
    const r = resolver();
    const db = await r.getHouseholdDb(session(3));
    await db.execute(sql`select 1`);
    expect((await appConnections()).get(DBS[2]!)).toBeGreaterThan(0);

    await expect(r.getHouseholdDb(session(3, { householdStatus: 'blocked' }))).rejects.toBeInstanceOf(
      HouseholdUnavailableError,
    );
    expect(r.size()).toBe(0);
    await waitFor(async () => !(await appConnections()).has(DBS[2]!));
  });

  it('C4 · remover o pool com consulta em andamento: ela termina no próprio banco, nunca em outro', async () => {
    const r = resolver(1);
    const dbA = await r.getHouseholdDb(session(4));
    const running = rowsOf<{ db: string }>(dbA, sql`select pg_sleep(0.5), current_database() as db`);
    await new Promise((res) => setTimeout(res, 100));

    // A 2ª Família tira a 1ª do cache (teto 1) enquanto a consulta roda.
    const dbB = await r.getHouseholdDb(session(5));
    expect(dbB).not.toBe(dbA);
    const outcome = await running.then(
      (rows) => rows[0]!.db,
      () => 'erro',
    );
    expect([DBS[3], 'erro']).toContain(outcome);
    const [b] = await rowsOf<{ db: string }>(dbB, sql`select current_database() as db`);
    expect(b!.db).toBe(DBS[4]);
    await waitFor(async () => !(await appConnections()).has(DBS[3]!));
    await r.closeAll();
  });

  it('M3 · Família atrasada (ou sem versão) não recebe consulta no banco dela; a atualizada funciona', async () => {
    const r = resolver();
    const late = [session(6, { schemaVersion: null }), session(7, { schemaVersion: '0000_versao_antiga' })];
    for (const s of late) {
      await expect(r.getHouseholdDb(s)).rejects.toBeInstanceOf(HouseholdMaintenanceError);
    }
    const db = await r.getHouseholdDb(session(8));
    const [row] = await rowsOf<{ db: string }>(db, sql`select current_database() as db`);
    expect(row!.db).toBe(DBS[7]);
    const conns = await appConnections();
    expect(conns.has(DBS[5]!)).toBe(false);
    expect(conns.has(DBS[6]!)).toBe(false);
    expect(r.size()).toBe(1);

    // Cache quente: a Família que fica atrasada é recusada e as conexões dela fecham.
    await expect(r.getHouseholdDb(session(8, { schemaVersion: null }))).rejects.toBeInstanceOf(
      HouseholdMaintenanceError,
    );
    expect(r.size()).toBe(0);
    await waitFor(async () => !(await appConnections()).has(DBS[7]!));
    await r.closeAll();
  });

  it('teto: 30 Famílias em sequência não passam de 40 conexões do app; a mais antiga fecha', async () => {
    const r = resolver();
    for (let n = 1; n <= FAMILIES; n++) {
      const db = await r.getHouseholdDb(session(n));
      // Usa as 2 conexões do pool de uma vez: o pior caso do teto.
      await Promise.all([db.execute(sql`select pg_sleep(0.01)`), db.execute(sql`select pg_sleep(0.01)`)]);
    }
    expect(r.size()).toBe(MAX_HOUSEHOLD_POOLS);
    await waitFor(async () => {
      const conns = await appConnections();
      return !conns.has(DBS[0]!) && conns.size <= MAX_HOUSEHOLD_POOLS;
    });
    const total = [...(await appConnections()).values()].reduce((a, b) => a + b, 0);
    expect(total + CENTRAL_POOL_MAX).toBeLessThanOrEqual(APP_CONNECTION_BUDGET);
    expect((await appConnections()).has(DBS[FAMILIES - 1]!)).toBe(true);
    await r.closeAll();
  });
});
