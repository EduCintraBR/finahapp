/**
 * Família vazia (EDU-106) contra Postgres real (PGlite). A fixture tem o que o desenho técnico prevê na Família nova:
 * 1 pessoa, conta principal com saldo 0 e categorias padrão. Dados fictícios.
 */
import type { PGlite } from '@electric-sql/pglite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { FirstStep } from '@/components/dashboard/first-step';
import type { AnyDB } from '@/db/client';
import { isHouseholdEmpty } from '@/db/queries/first-step';
import { bankAccounts, categories, transactions, users } from '@/db/schema';
import { seedCategories } from '@/db/seed-data';
import type { ServiceCtx } from '@/server/context';
import { createEntry, removeEntry } from '@/server/entries';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

const TODAY = '2026-12-17';

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let accountId: string;
let categoryId: string;

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  const [person] = await db
    .insert(users)
    .values({ name: 'Pessoa Um', email: 'pessoa.um@example.com', passwordHash: 'x' })
    .returning();
  const [account] = await db
    .insert(bankAccounts)
    .values({ name: 'Conta principal', isPrimary: true, openingBalanceDate: TODAY })
    .returning();
  const created = await db
    .insert(categories)
    .values(
      (['EXPENSE', 'INCOME'] as const).flatMap((kind) =>
        seedCategories[kind].map(({ name, icon, aliases }) => ({ name, kind, icon, aliases: [...aliases] })),
      ),
    )
    .returning();
  accountId = account!.id;
  categoryId = created.find((c) => c.name === 'Mercado')!.id;
  ctx = { db, userId: person!.id, householdId: TEST_HOUSEHOLD_ID, today: TODAY };
});

const launch = () =>
  createEntry(ctx, {
    kind: 'EXPENSE',
    amount: 1_000,
    description: 'Compra',
    categoryId,
    paymentMethod: 'BOLETO',
    date: TODAY,
    beneficiaryUserId: null,
    notes: null,
    paid: false, // a conta nova tem saldo 0: despesa já paga pediria aporte
  });

const insertFrom = (source: 'BOT' | 'IMPORT' | 'RECURRING' | 'SYSTEM' | 'ONBOARDING') =>
  db.insert(transactions).values({
    kind: 'EXPENSE',
    description: 'Lançamento',
    amountCents: 1_000,
    paymentMethod: 'PIX',
    bankAccountId: accountId,
    categoryId,
    transactionDate: TODAY,
    postedDate: TODAY,
    createdByUserId: ctx.userId,
    source,
  });

describe('Família vazia', () => {
  it('só com conta e categorias padrão, está vazia', async () => {
    expect(await isHouseholdEmpty(db)).toBe(true);
  });

  it.each(['RECURRING', 'SYSTEM', 'ONBOARDING'] as const)('%s não tira do primeiro passo', async (source) => {
    await insertFrom(source);
    expect(await isHouseholdEmpty(db)).toBe(true);
  });

  it.each(['IMPORT', 'BOT'] as const)('%s conta como lançamento de pessoa', async (source) => {
    await insertFrom(source);
    expect(await isHouseholdEmpty(db)).toBe(false);
  });

  it('o primeiro lançamento encerra, e apagar não traz de volta', async () => {
    await launch();
    expect(await isHouseholdEmpty(db)).toBe(false);
    const { rows } = await pg.query<{ id: string; version: number }>(`select id, version from transactions`);
    await removeEntry(ctx, rows[0]!.id, rows[0]!.version);
    const left = await pg.query(`select 1 from transactions where deleted_at is null`);
    expect(left.rows).toHaveLength(0);
    expect(await isHouseholdEmpty(db)).toBe(false);
  });
});

it('o lugar do primeiro passo ainda não mostra nada', () => {
  expect(renderToStaticMarkup(createElement(FirstStep))).toBe(
    '<div data-testid="first-step" hidden=""></div>',
  );
});
