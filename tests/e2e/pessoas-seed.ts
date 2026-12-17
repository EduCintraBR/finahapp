/**
 * Massa do EDU-107 (uma ou duas pessoas): muda a situação da Viviane no central e cria "quem saiu" só no banco da
 * Família (sem vínculo no central). Nomes inventados. `restore` devolve tudo, para as specs seguintes não mudarem.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { FOUNDING_HOUSEHOLD_ID } from '../../src/db/backfill-central';
import { createCentralDb } from '../../src/db/central-client';
import { accounts } from '../../src/db/central-schema';
import { createDb } from '../../src/db/client';
import { categories, recurringTemplates, transactions, users } from '../../src/db/schema';
import { addMonths, monthStart, today } from '../../src/domain/dates';
import { createEntry, removeEntry } from '../../src/server/entries';
import { createTemplate, deleteTemplate } from '../../src/server/recurring';
import * as S from '../../src/server/schemas';
import { e2eEnv } from './env';

/** Nome comprido: prova que ele quebra linha em vez de ser cortado. */
export const LEFT_NAME = 'Ana Carolina de Albuquerque Vasconcelos';
const LEFT_EMAIL = 'ana.saiu@e2e.test';

async function withCentral<T>(run: (db: ReturnType<typeof createCentralDb>['db']) => Promise<T>): Promise<T> {
  const { db, client } = createCentralDb(e2eEnv.centralDatabaseUrl, { max: 1 });
  try {
    return await run(db);
  } finally {
    await client.end();
  }
}

async function withHousehold<T>(run: (db: ReturnType<typeof createDb>['db']) => Promise<T>): Promise<T> {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  try {
    return await run(db);
  } finally {
    await client.end();
  }
}

const vivianeAccount = eq(accounts.email, e2eEnv.users.viviane.email);

export const secondPersonSince = () =>
  withCentral(async (db) => {
    const [a] = await db.select({ at: accounts.totpEnabledAt }).from(accounts).where(vivianeAccount);
    return a!.at;
  });

/** Data: a Viviane é a 2ª pessoa ativa. Nulo: ela ainda espera confirmação e o app fica com uma pessoa só. */
export const setSecondPerson = (since: Date | null) =>
  withCentral((db) => db.update(accounts).set({ totpEnabledAt: since }).where(vivianeAccount));

export type LeftSeed = { personId: string; entryId: string; templateId: string };

async function context(db: ReturnType<typeof createDb>['db']) {
  const [user] = await db.select().from(users).where(eq(users.email, e2eEnv.users.eduardo.email));
  return { db, userId: user!.id, householdId: FOUNDING_HOUSEHOLD_ID, today: today() };
}

export const createLeftPerson = (): Promise<LeftSeed> =>
  withHousehold(async (db) => {
    const ctx = await context(db);
    const [cat] = await db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.name, 'Contas da casa'),
          eq(categories.kind, 'EXPENSE'),
          isNull(categories.parentId),
        ),
      );
    const [person] = await db
      .insert(users)
      .values({ name: LEFT_NAME, email: LEFT_EMAIL, passwordHash: 'sem-acesso', tourVistoEm: new Date() })
      .returning();
    const common = { categoryId: cat!.id, paymentMethod: 'PIX', beneficiaryUserId: person!.id };
    const entry = await createEntry(
      ctx,
      S.entryInput.parse({
        ...common,
        kind: 'EXPENSE',
        paid: 'false',
        amount: '12,34',
        description: 'Pessoas conta',
        date: today(),
      }),
    );
    const template = await createTemplate(
      ctx,
      S.templateInput.parse({
        ...common,
        type: 'FIXED',
        direction: 'EXPENSE',
        description: 'Pessoas fixo',
        amount: '56,78',
        dayOfMonth: '15',
        // começa no mês que vem: não mexe nos números do mês atual
        startMonth: addMonths(monthStart(today()), 1),
      }),
    );
    return { personId: person!.id, entryId: entry.id, templateId: template.id };
  });

export const entryPerson = (id: string) =>
  withHousehold(async (db) => {
    const [t] = await db
      .select({ description: transactions.description, beneficiaryId: transactions.beneficiaryUserId })
      .from(transactions)
      .where(eq(transactions.id, id));
    return t!;
  });

/** O "de quem é" gravado em cada fixo com a descrição (mudar a partir de um mês pode criar outro). */
export const templatePeople = () =>
  withHousehold(async (db) =>
    (
      await db
        .select({ beneficiaryId: recurringTemplates.beneficiaryUserId })
        .from(recurringTemplates)
        .where(eq(recurringTemplates.description, 'Pessoas fixo'))
    ).map((t) => t.beneficiaryId),
  );

export const removeLeftPerson = () =>
  withHousehold(async (db) => {
    const ctx = await context(db);
    const [person] = await db.select().from(users).where(eq(users.email, LEFT_EMAIL));
    if (!person) return;
    for (const t of await db
      .select()
      .from(recurringTemplates)
      .where(eq(recurringTemplates.description, 'Pessoas fixo')))
      await deleteTemplate(ctx, t.id);
    for (const t of await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.beneficiaryUserId, person.id), isNull(transactions.deletedAt))))
      await removeEntry(ctx, t.id, t.version);
    // os excluídos ainda apontam para a pessoa
    await db
      .update(transactions)
      .set({ beneficiaryUserId: null })
      .where(eq(transactions.beneficiaryUserId, person.id));
    await db.delete(users).where(eq(users.id, person.id));
  });
