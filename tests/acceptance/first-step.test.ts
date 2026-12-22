/**
 * Família nova e primeiro passo (EDU-106) contra Postgres real (PGlite). A fixture tem o que o desenho técnico prevê na Família nova:
 * 1 pessoa, conta principal com saldo 0 e categorias padrão. Dados fictícios.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AnyDB } from '@/db/client';
import { firstStepFacts } from '@/db/queries/first-step';
import { bankAccounts, categories, transactions, users } from '@/db/schema';
import { seedCategories } from '@/db/seed-data';
import { updateOpeningBalance } from '@/server/account-settings';
import { createCard } from '@/server/cards';
import { runAction, type ServiceCtx } from '@/server/context';
import { createEntry, removeEntry } from '@/server/entries';
import { createTemplate } from '@/server/recurring';
import * as S from '@/server/schemas';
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

const launch = (date = TODAY, paid = false, on = ctx) =>
  createEntry(on, {
    kind: 'EXPENSE',
    amount: 1_000,
    description: 'Compra',
    categoryId,
    paymentMethod: 'BOLETO',
    date,
    beneficiaryUserId: null,
    notes: null,
    paid, // a conta nova tem saldo 0: despesa já paga pede aporte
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

const facts = () => firstStepFacts(db);

describe('Família vazia', () => {
  it('só com conta e categorias padrão, nada foi feito ainda', async () => {
    expect(await facts()).toEqual({
      empty: true,
      balanceConfirmed: false,
      hasCard: false,
      hasRecurring: false,
    });
  });

  it.each(['RECURRING', 'SYSTEM', 'ONBOARDING'] as const)('%s não tira do primeiro passo', async (source) => {
    await insertFrom(source);
    expect((await facts()).empty).toBe(true);
  });

  it.each(['IMPORT', 'BOT'] as const)('%s conta como lançamento de pessoa', async (source) => {
    await insertFrom(source);
    expect((await facts()).empty).toBe(false);
  });

  it('o primeiro lançamento encerra, e apagar não traz de volta', async () => {
    await launch();
    expect((await facts()).empty).toBe(false);
    const { rows } = await pg.query<{ id: string; version: number }>(`select id, version from transactions`);
    await removeEntry(ctx, rows[0]!.id, rows[0]!.version);
    const left = await pg.query(`select 1 from transactions where deleted_at is null`);
    expect(left.rows).toHaveLength(0);
    expect((await facts()).empty).toBe(false);
  });

  it('cartão e fixo cadastrados marcam os passos, e a Família segue vazia', async () => {
    await createCard(
      ctx,
      S.cardInput.parse({ name: 'Cartão teste', closingDay: '5', dueDay: '15', limitTotal: '1.000,00' }),
    );
    await createTemplate(
      ctx,
      S.templateInput.parse({
        type: 'FIXED',
        direction: 'EXPENSE',
        description: 'Fixo teste',
        categoryId,
        amount: '100,00',
        dayOfMonth: '10',
        paymentMethod: 'PIX',
        startMonth: '2026-12',
      }),
    );
    expect(await facts()).toEqual({
      empty: true,
      balanceConfirmed: false,
      hasCard: true,
      hasRecurring: true,
    });
  });
});

describe('"Vamos começar": salvar o saldo', () => {
  const parse = (fd: Record<string, string>) => S.firstBalanceInput(TODAY).safeParse(fd);
  const opening = async () => {
    const [a] = await db.select().from(bankAccounts);
    return { cents: a!.openingBalanceCents, date: a!.openingBalanceDate };
  };
  const save = async (fd: Record<string, string>) => {
    const r = parse(fd);
    if (!r.success) throw new Error('entrada recusada');
    await updateOpeningBalance(ctx, r.data);
  };

  it.each([
    ['valor', { amount: '2.350,00' }, 235_000],
    ['zero', { amount: '0,00' }, 0],
    ['negativo pela caixa', { amount: '120,00', negative: 'on' }, -12_000],
    ['negativo digitado e com a caixa', { amount: '-120,00', negative: 'on' }, -12_000],
    ['zero com a caixa', { amount: '0,00', negative: 'on' }, 0],
  ])('%s fica confirmado', async (_nome, fd, cents) => {
    await save({ ...fd, date: '2026-12-01' } as Record<string, string>);
    expect(await opening()).toEqual({ cents, date: '2026-12-01' });
    expect(Object.is((await opening()).cents, -0)).toBe(false);
    expect((await facts()).balanceConfirmed).toBe(true);
  });

  it('vazio e data futura: cada erro no seu campo, com o texto do desenho', () => {
    const r = parse({ amount: '', date: '2026-12-18' });
    expect(r.success).toBe(false);
    expect(z.flattenError(r.error!).fieldErrors).toEqual({
      amount: ['Informe o saldo. Se a conta está zerada, digite 0,00.'],
      date: ['Escolha hoje ou um dia que já passou.'],
    });
    expect(parse({ amount: '1,00', date: TODAY }).success).toBe(true);
  });

  it.each([
    ['negativo pela caixa', { amount: '120,00', negative: 'on' }, -12_000],
    ['negativo digitado e com a caixa', { amount: '-120,00', negative: 'on' }, -12_000],
    ['positivo sem a caixa', { amount: '120,00' }, 12_000],
    ['zero com a caixa', { amount: '0,00', negative: 'on' }, 0],
  ])('Ajustes tem a mesma caixa: %s', async (_nome, fd, cents) => {
    const r = S.openingBalanceInput.safeParse({ ...fd, date: '2026-12-01' });
    if (!r.success) throw new Error('entrada recusada');
    expect(Object.is(r.data.amount, cents)).toBe(true);
    await updateOpeningBalance(ctx, r.data);
    expect(await opening()).toEqual({ cents, date: '2026-12-01' });
  });

  it('a data futura também é recusada em Ajustes, sem gravar nada', async () => {
    const before = await opening();
    await expect(updateOpeningBalance(ctx, { amount: 1_000, date: '2026-12-18' })).rejects.toThrow(
      'Escolha hoje ou um dia que já passou.',
    );
    expect(await opening()).toEqual(before);
    expect((await facts()).balanceConfirmed).toBe(false);
  });
});

it('lançar antes do início diz onde mudar o início', async () => {
  await expect(launch('2026-12-16')).rejects.toThrow(
    'A data não pode ser anterior ao início do controle (17/12/2026). Para mudar o início, vá em Ajustes, em Conta principal.',
  );
});

describe('aporte com o saldo inicial nunca informado', () => {
  const newHousehold = () => ({ ...ctx, householdId: '00000000-0000-4000-8000-000000000106' });
  const shortage = async (on: ServiceCtx) => {
    const r = await runAction(() => launch(TODAY, true, on));
    if (r.ok) throw new Error('pagou sem aporte');
    return r;
  };

  it('Família nova: o aporte segue exigido e a tela ganha o aviso do saldo inicial', async () => {
    const r = await shortage(newHousehold());
    expect(r.details).toEqual({ fundingShortCents: 1_000, openingUnknown: 1 });
    expect(r.error).toContain('faltam R$');
  });

  it('depois de informar o saldo, mesmo 0,00, só o aporte', async () => {
    await updateOpeningBalance(newHousehold(), { amount: 0, date: TODAY });
    expect((await shortage(newHousehold())).details).toEqual({ fundingShortCents: 1_000 });
  });

  it('Família 1 não muda', async () => {
    expect((await shortage(ctx)).details).toEqual({ fundingShortCents: 1_000 });
  });
});
