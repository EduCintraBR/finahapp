/**
 * Worker em bancos reais de Famílias (EDU-85): só gera na Família com a versão do esquema que esta imagem espera.
 * Sem versão ou atrás é manutenção: nada é gravado nela, e as outras geram. Bloqueada em dia continua gerando.
 * Usa `DATABASE_URL` (superusuário) e bancos temporários próprios, apagados ao terminar. Dados fictícios.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRestrictedDatabase, SYSTEM_DATABASES } from '@/db/central';
import * as centralSchema from '@/db/central-schema';
import { runCentralStep } from '@/db/central-setup';
import { applyAllHouseholdGrants, migrateAllHouseholds } from '@/db/household-migrate';
import { applyRoles, ROLES } from '@/db/roles';
import * as schema from '@/db/schema';
import { EXPECTED_SCHEMA_VERSION } from '@/db/schema-version';
import { generateOccurrences } from '@/server/recurring';
import { forEachHousehold, listWorkerHouseholds, readWorkerHousehold } from '@/worker/household-dbs';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const CENTRAL = 'finah_wfam_central_test';
const ACTIVE = 'hh_wfamtest0000a';
const BLOCKED = 'hh_wfamtest0000b';
const NO_VERSION = 'hh_wfamtest0000c';
const BEHIND = 'hh_wfamtest0000d';
const FAMILIES = [ACTIVE, BLOCKED, NO_VERSION, BEHIND];
const TEST_DBS = [CENTRAL, ...FAMILIES];
const APP_PASS = randomBytes(16).toString('hex');
const PROV_PASS = randomBytes(16).toString('hex');
const TODAY = '2026-12-18';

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

/** Um fixo mensal fictício, o bastante para a geração criar 1 ocorrência no mês. */
async function seedRecurring(dbName: string): Promise<void> {
  await withDb(dbName, async (sql) => {
    const db = drizzle(sql, { schema });
    const [user] = await db
      .insert(schema.users)
      .values({ name: 'Ana', email: `ana@${dbName.replaceAll('_', '-')}.test`, passwordHash: 'x' })
      .returning({ id: schema.users.id });
    const [account] = await db
      .insert(schema.bankAccounts)
      .values({ name: 'Conta', isPrimary: true, openingBalanceDate: '2026-12-01' })
      .returning({ id: schema.bankAccounts.id });
    const [category] = await db
      .insert(schema.categories)
      .values({ name: 'Moradia de teste', kind: 'EXPENSE' })
      .returning({ id: schema.categories.id });
    await db.insert(schema.recurringTemplates).values({
      type: 'FIXED',
      direction: 'EXPENSE',
      description: 'Aluguel',
      categoryId: category!.id,
      expectedAmountCents: 100_000,
      dayOfMonth: 20,
      paymentMethod: 'PIX',
      bankAccountId: account!.id,
      startMonth: '2026-12-01',
      createdByUserId: user!.id,
    });
  });
}

const occurrences = (dbName: string) =>
  withDb(dbName, async (sql) => {
    const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM transactions`;
    return r!.n;
  });

describe('worker em bancos reais: versão do esquema (EDU-85)', () => {
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let appDb: postgres.Sql;
  let systemDbsToRestore: string[] = [];
  const idOf = new Map<string, string>();

  beforeAll(async () => {
    admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
    for (const db of TEST_DBS) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    // O passo `prepare` tira o CONNECT de PUBLIC dos bancos do sistema: o afterAll devolve.
    const open = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${admin([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')
    `;
    systemDbsToRestore = open.map((r) => r.datname);

    for (const db of FAMILIES) {
      await createRestrictedDatabase(admin, db);
      await withDb(db, (sql) => applyRoles(sql, { appPassword: APP_PASS, provisionerPassword: PROV_PASS }));
    }
    // Como no deploy, pelo banco da Família: o `prepare` fecha o `postgres` para quem não é superusuário.
    const provisionerUrl = urlFor(ACTIVE, ROLES.provisioner, PROV_PASS);
    await runCentralStep('prepare', urlFor('postgres'), { dbName: CENTRAL });
    await runCentralStep('migrate', provisionerUrl, { dbName: CENTRAL });
    await runCentralStep('grants', urlFor('postgres'), { dbName: CENTRAL });
    central = postgres(urlFor(CENTRAL), { max: 1, onnotice: () => {} });
    for (const db of FAMILIES) {
      const [row] = await central<{ id: string }[]>`
        INSERT INTO households (db_name, status) VALUES (${db}, ${db === BLOCKED ? 'blocked' : 'active'})
        RETURNING id
      `;
      idOf.set(db, row!.id);
    }

    // Quem grava a versão é o mesmo passo da publicação; depois, duas Famílias ficam fora de dia.
    const log = () => {};
    expect((await migrateAllHouseholds(provisionerUrl, { centralDb: CENTRAL, log })).failed).toEqual([]);
    expect((await applyAllHouseholdGrants(urlFor('postgres'), { centralDb: CENTRAL, log })).failed).toEqual(
      [],
    );
    for (const db of FAMILIES) await seedRecurring(db);
    await central`UPDATE households SET schema_version = NULL WHERE db_name = ${NO_VERSION}`;
    await central`UPDATE households SET schema_version = '0000_versao_antiga' WHERE db_name = ${BEHIND}`;
    appDb = postgres(urlFor(CENTRAL, ROLES.app, APP_PASS), { max: 1, onnotice: () => {} });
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

  it('gera na ativa e na bloqueada em dia; sem versão e atrás não ganham ocorrência', async () => {
    const centralAsApp = drizzle(appDb, { schema: centralSchema }) as never;
    const households = await listWorkerHouseholds(centralAsApp);
    // As quatro aparecem na lista: Família fora de dia não pode sumir sem aviso.
    expect(households.map((h) => [h.dbName, h.schemaVersion]).sort()).toEqual([
      [ACTIVE, EXPECTED_SCHEMA_VERSION],
      [BLOCKED, EXPECTED_SCHEMA_VERSION],
      [NO_VERSION, null],
      [BEHIND, '0000_versao_antiga'],
    ]);

    const lines: string[] = [];
    const runs = await forEachHousehold({
      households,
      reload: (id) => readWorkerHousehold(centralAsApp, id),
      baseUrl: urlFor(CENTRAL, ROLES.app, APP_PASS),
      run: (db) => generateOccurrences(db, TODAY),
      log: (l) => lines.push(l),
    });

    const byId = new Map(runs.map((r) => [r.householdId, r]));
    const ok = { ok: true, value: { created: 1, failed: 0 } };
    expect(byId.get(idOf.get(ACTIVE)!)).toMatchObject(ok);
    expect(byId.get(idOf.get(BLOCKED)!)).toMatchObject(ok);
    expect(byId.get(idOf.get(NO_VERSION)!)).toEqual({ householdId: idOf.get(NO_VERSION), ok: false });
    expect(byId.get(idOf.get(BEHIND)!)).toEqual({ householdId: idOf.get(BEHIND), ok: false });

    expect(await occurrences(ACTIVE)).toBe(1);
    expect(await occurrences(BLOCKED)).toBe(1);
    expect(await occurrences(NO_VERSION)).toBe(0);
    expect(await occurrences(BEHIND)).toBe(0);
    expect(lines.sort()).toEqual(
      [NO_VERSION, BEHIND].map((db) => `[worker] Família ${idOf.get(db)} em manutenção: pulada`).sort(),
    );
  });
});
