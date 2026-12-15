import { chromium } from '@playwright/test';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { FOUNDING_HOUSEHOLD_ID } from '../../src/db/backfill-central';
import { createCentralDb } from '../../src/db/central-client';
import { accounts, households, memberships } from '../../src/db/central-schema';
import { createDb } from '../../src/db/client';
import { seed, seedConfigFromEnv } from '../../src/db/seed';
import { monthStart, today } from '../../src/domain/dates';
import { users } from '../../src/db/schema';
import { EXPECTED_SCHEMA_VERSION } from '../../src/db/schema-version';
import { hashRecoveryCode } from '../../src/server/auth/recovery-codes';
import { deriveKey, deriveRecoveryKey, seal } from '../../src/server/auth/secret-box';
import { totpCode, totpStep } from '../../src/server/auth/totp';
import { asc } from 'drizzle-orm';
import { E2E_CENTRAL_DB, E2E_DB, e2eEnv } from './env';
import { E2E_TOTP_SECRET, RECOVERY_POOL, resetLoginCounter } from './login';

/** Recria os bancos finah_e2e e finah_e2e_central do zero: migrações + seed com os usuários de teste. */
export default async function globalSetup() {
  const admin = postgres(e2eEnv.adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${E2E_DB} with (force)`);
  await admin.unsafe(`drop database if exists ${E2E_CENTRAL_DB} with (force)`);
  await admin.unsafe(`create database ${E2E_DB}`);
  await admin.unsafe(`create database ${E2E_CENTRAL_DB}`);
  await admin.end();

  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  const { db: centralDb, client: centralClient } = createCentralDb(e2eEnv.centralDatabaseUrl, { max: 1 });
  try {
    await migrate(db, { migrationsFolder: 'drizzle' });
    await migrate(centralDb, { migrationsFolder: 'drizzle-central' });
    const { eduardo, viviane } = e2eEnv.users;
    // O Playwright não define NODE_ENV, e o seed só roda com development ou test (EDU-113).
    Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? 'test' });
    await seed(
      db,
      seedConfigFromEnv({
        SEED_USER1_NAME: eduardo.name,
        SEED_USER1_EMAIL: eduardo.email,
        SEED_USER1_PASSWORD: eduardo.password,
        SEED_USER1_COLOR: '#2563eb',
        SEED_USER2_NAME: viviane.name,
        SEED_USER2_EMAIL: viviane.email,
        SEED_USER2_PASSWORD: viviane.password,
        SEED_USER2_COLOR: '#db2777',
        SEED_OPENING_BALANCE: e2eEnv.openingBalance,
        SEED_OPENING_BALANCE_DATE: monthStart(today()),
      }),
    );

    const seededUsers = await db.select().from(users).orderBy(asc(users.createdAt), asc(users.id));
    await centralDb.insert(households).values({
      id: FOUNDING_HOUSEHOLD_ID,
      dbName: E2E_DB,
      status: 'active',
      schemaVersion: EXPECTED_SCHEMA_VERSION,
    });

    // Eduardo já com o autenticador ativo no central; Viviane cadastra o dela pela tela (fase2)
    for (const [idx, u] of seededUsers.entries()) {
      const isEduardo = u.email === eduardo.email;
      await centralDb.insert(accounts).values({
        id: u.id,
        email: u.email.toLowerCase(),
        name: u.name,
        passwordHash: u.passwordHash,
        totpSecret: isEduardo ? seal(E2E_TOTP_SECRET, deriveKey(e2eEnv.authSecret)) : null,
        totpEnabledAt: isEduardo ? new Date() : null,
        recoveryCodeHashes: isEduardo
          ? RECOVERY_POOL.map((c) => hashRecoveryCode(c, deriveRecoveryKey(e2eEnv.authSecret)))
          : [],
        sessionVersion: u.sessionVersion,
        createdAt: u.createdAt,
      });
      await centralDb.insert(memberships).values({
        accountId: u.id,
        householdId: FOUNDING_HOUSEHOLD_ID,
        role: idx === 0 ? 'titular' : 'conjuge',
        joinedAt: u.createdAt,
      });
    }
  } finally {
    await Promise.all([client.end(), centralClient.end()]);
  }
  resetLoginCounter();
  await warmUp();
}

/**
 * O `next dev` compila cada rota na primeira visita (o Início, com os gráficos, leva vários segundos num CI frio),
 * o que estourava o tempo do 1º teste. Entra e abre as telas uma vez antes de começar.
 */
const WARM_ROUTES = [
  '/lancamentos',
  '/lancamentos/novo',
  '/lancamentos/importar',
  '/cartoes',
  '/cartoes/novo',
  '/fixos',
  '/fixos/novo',
  '/conta/conferencia',
  '/relatorios',
  '/relatorios/projecao',
  '/ajustes',
  '/categorias',
  '/categorias/subcategorias',
  '/casa',
  '/casa/estoque',
  '/casa/entrada',
  '/casa/produtos/novo',
  '/casa/buscar',
  '/casa/locais',
  '/casa/mais',
];

async function warmUp() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL: e2eEnv.baseURL });
    await page.goto('/login');
    await page.getByLabel('Email').fill(e2eEnv.users.eduardo.email);
    await page.getByLabel('Senha').fill(e2eEnv.users.eduardo.password);
    await page.getByRole('button', { name: 'Continuar' }).click();
    const code = page.getByLabel('Código');
    await code.waitFor({ timeout: 90_000 });
    await code.fill(totpCode(E2E_TOTP_SECRET, totpStep(Date.now())));
    await page.getByRole('button', { name: 'Entrar' }).click();
    await page.getByRole('heading', { name: 'Início', exact: true }).waitFor({ timeout: 90_000 });
    for (const path of WARM_ROUTES) await page.goto(path);
  } finally {
    await browser.close();
  }
}
