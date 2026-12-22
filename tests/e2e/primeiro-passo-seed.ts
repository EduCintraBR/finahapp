/**
 * Massa do EDU-106: uma segunda Família, com banco próprio, do jeito que o desenho técnico a entrega pronta (uma
 * pessoa, conta principal com saldo 0 e categorias padrão). Nomes inventados. `dropNewHousehold` apaga tudo.
 */
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { createCentralDb } from '../../src/db/central-client';
import { accounts, households, memberships } from '../../src/db/central-schema';
import { createDb } from '../../src/db/client';
import { auditLog, bankAccounts, categories, creditCards, transactions, users } from '../../src/db/schema';
import { seedCategories } from '../../src/db/seed-data';
import { today } from '../../src/domain/dates';
import { hashPassword } from '../../src/server/auth/password';
import { hashRecoveryCode } from '../../src/server/auth/recovery-codes';
import { deriveKey, deriveRecoveryKey, seal } from '../../src/server/auth/secret-box';
import { E2E_SCHEMA_VERSION, e2eEnv } from './env';
import { E2E_TOTP_SECRET, RECOVERY_POOL } from './login';

const DB_NAME = 'finah_e2e_nova';
const HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000106';

export const newPerson = { name: 'Pessoa Nova', email: 'pessoa.nova@e2e.test', password: 'senha-e2e-nova' };

const householdUrl = () => {
  const url = new URL(e2eEnv.databaseUrl);
  url.pathname = `/${DB_NAME}`;
  return url.toString();
};

async function withAdmin(run: (sql: postgres.Sql) => Promise<unknown>) {
  const sql = postgres(e2eEnv.adminUrl, { max: 1, onnotice: () => {} });
  try {
    await run(sql);
  } finally {
    await sql.end();
  }
}

async function withCentral(run: (db: ReturnType<typeof createCentralDb>['db']) => Promise<unknown>) {
  const { db, client } = createCentralDb(e2eEnv.centralDatabaseUrl, { max: 1 });
  try {
    await run(db);
  } finally {
    await client.end();
  }
}

async function withNewHousehold<T>(run: (db: ReturnType<typeof createDb>['db']) => Promise<T>): Promise<T> {
  const { db, client } = createDb(householdUrl(), { max: 1 });
  try {
    return await run(db);
  } finally {
    await client.end();
  }
}

/** Família nova com a pessoa que já viu o tour guiado (EDU-162): o tour não abre por cima deste e2e. */
export const createNewHousehold = () => createHousehold(false);

/** Família nova com a pessoa que ainda não viu o tour guiado (EDU-162). Só para os e2e do tour. */
export const createNewHouseholdTourPending = () => createHousehold(true);

async function createHousehold(tourPending: boolean) {
  await dropNewHousehold();
  await withAdmin((sql) => sql.unsafe(`create database ${DB_NAME}`));
  const passwordHash = await hashPassword(newPerson.password);
  const personId = await withNewHousehold(async (db) => {
    await migrate(db, { migrationsFolder: 'drizzle' });
    const [person] = await db
      .insert(users)
      .values({
        name: newPerson.name,
        email: newPerson.email,
        passwordHash,
        tourVistoEm: tourPending ? null : new Date(),
      })
      .returning();
    await db
      .insert(bankAccounts)
      .values({ name: 'Conta principal', isPrimary: true, openingBalanceDate: today() });
    await db.insert(categories).values(
      (['EXPENSE', 'INCOME'] as const).flatMap((kind) =>
        seedCategories[kind].map(({ name, icon, aliases }) => ({
          name,
          kind,
          icon,
          aliases: [...aliases],
        })),
      ),
    );
    return person!.id;
  });
  await withCentral(async (db) => {
    // Versão da imagem: nula ou diferente abre "Em manutenção" (EDU-128), não o primeiro acesso
    await db
      .insert(households)
      .values({ id: HOUSEHOLD_ID, dbName: DB_NAME, status: 'active', schemaVersion: E2E_SCHEMA_VERSION });
    await db.insert(accounts).values({
      id: personId,
      email: newPerson.email,
      name: newPerson.name,
      passwordHash,
      totpSecret: seal(E2E_TOTP_SECRET, deriveKey(e2eEnv.authSecret)),
      totpEnabledAt: new Date(),
      recoveryCodeHashes: RECOVERY_POOL.map((c) => hashRecoveryCode(c, deriveRecoveryKey(e2eEnv.authSecret))),
    });
    await db.insert(memberships).values({ accountId: personId, householdId: HOUSEHOLD_ID, role: 'titular' });
  });
}

/** Volta ao primeiro acesso: sem lançamento, sem cartão e sem saldo informado. */
export const resetNewHousehold = () =>
  withNewHousehold(async (db) => {
    await db.delete(transactions);
    await db.delete(creditCards);
    await db.delete(auditLog);
    await db.update(bankAccounts).set({ openingBalanceCents: 0, openingBalanceDate: today() });
  });

export const openingBalance = () =>
  withNewHousehold(async (db) => {
    const [a] = await db.select().from(bankAccounts);
    return { cents: a!.openingBalanceCents, date: a!.openingBalanceDate };
  });

export async function dropNewHousehold() {
  await withCentral(async (db) => {
    await db.delete(accounts).where(eq(accounts.email, newPerson.email)); // o vínculo cai junto
    await db.delete(households).where(eq(households.id, HOUSEHOLD_ID));
  });
  await withAdmin((sql) => sql.unsafe(`drop database if exists ${DB_NAME} with (force)`));
}
