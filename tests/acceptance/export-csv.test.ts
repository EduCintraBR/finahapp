/**
 * EDU-30: os arquivos CSV pelas rotas de verdade. As linhas e os números são os das consultas da tela; sem sessão
 * válida não sai arquivo, e só a Família da sessão é lida.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { GET as getEvolution } from '@/app/api/exportar/evolucao/route';
import { GET as getCategories } from '@/app/api/exportar/gasto-por-categoria/route';
import { GET as getEntries } from '@/app/api/exportar/lancamentos/route';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, memberships } from '@/db/central-schema';
import type { AnyDB } from '@/db/client';
import { listEntries } from '@/db/queries/entries';
import { grossSpend, monthlySpend, total } from '@/db/queries/reports';
import { categories, transactions, users } from '@/db/schema';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { createCardPurchase } from '@/server/card-purchases';
import { createCard } from '@/server/cards';
import type { ServiceCtx } from '@/server/context';
import { confirmPayment, createEntry } from '@/server/entries';
import { readCsv } from '../read-csv';
import { copyUsersToCentral, freshCentralDb, freshDb, TEST_HOUSEHOLD_ID } from './helpers';

const h = vi.hoisted(() => ({
  session: null as unknown,
  central: null as unknown,
  databases: new Map<string, unknown>(),
}));
vi.mock('@/auth', () => ({ auth: async () => h.session }));
vi.mock('@/db/central-client', async (original) => ({
  ...(await original<object>()),
  getCentralDb: () => h.central as AnyCentralDB,
}));
vi.mock('@/db/household-db', async (original) => ({
  ...(await original<object>()),
  getHouseholdDb: async (user: { householdId: string }) => h.databases.get(user.householdId) as AnyDB,
}));

const ROUTES = { lancamentos: getEntries, 'gasto-por-categoria': getCategories, evolucao: getEvolution };
type Route = keyof typeof ROUTES;
const get = (route: Route, query = '') =>
  ROUTES[route](new Request(`http://finah.test/api/exportar/${route}${query}`));
const rowsOf = async (route: Route, query = '') => {
  const res = await get(route, query);
  expect(res.status).toBe(200);
  return readCsv(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer()));
};
const toCents = (v: string | undefined) => Number(v!.replace(',', ''));
const sumOf = (rows: string[][], column: number) => rows.reduce((s, r) => s + toCents(r[column]), 0);

let db: AnyDB;
let ctx: ServiceCtx;
let central: AnyCentralDB;
let biaId: string;
let session: { user: { id: string }; sessionVersion: number };
const cat: Record<string, string> = {};

const entry = (over: Partial<Parameters<typeof createEntry>[1]>) =>
  createEntry(ctx, {
    kind: 'EXPENSE',
    amount: 1_000,
    description: 'Teste',
    categoryId: cat['Mercado']!,
    paymentMethod: 'PIX',
    date: '2026-12-05',
    beneficiaryUserId: null,
    notes: null,
    ...over,
  } as Parameters<typeof createEntry>[1]);

// um banco por arquivo: os casos só leem (o único que grava é o último)
beforeAll(async () => {
  // só o relógio: o "hoje" da sessão é 10/12/2026
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T15:00:00Z') });
  ({ db } = await freshDb());
  ({ db: central } = await freshCentralDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Ana',
      SEED_USER1_EMAIL: 'ana@example.com',
      SEED_USER1_PASSWORD: 'senha-da-ana-1',
      SEED_USER2_NAME: 'Bia',
      SEED_USER2_EMAIL: 'bia@example.com',
      SEED_USER2_PASSWORD: 'senha-da-bia-1',
      SEED_OPENING_BALANCE: '1.000,00',
      SEED_OPENING_BALANCE_DATE: '2026-10-01',
    }),
  );
  await copyUsersToCentral(db, central);
  await central.update(accounts).set({ totpEnabledAt: new Date('2026-10-01T12:00:00Z') });
  for (const c of await db.select().from(categories)) cat[c.name] = c.id;
  const [ana] = await db.select().from(users).where(eq(users.name, 'Ana'));
  biaId = (await db.select().from(users).where(eq(users.name, 'Bia')))[0]!.id;
  ctx = { db, userId: ana!.id, householdId: TEST_HOUSEHOLD_ID, today: '2026-12-10' };
  const [account] = await central.select().from(accounts).where(eq(accounts.id, ana!.id));
  h.central = central;
  session = { user: { id: ana!.id }, sessionVersion: account!.sessionVersion };

  await entry({ description: '=SOMA(A1); "feira"', amount: 12_345, beneficiaryUserId: biaId });
  await entry({ kind: 'INCOME', description: 'Freela', amount: 500_000, categoryId: cat['Renda extra']! });
  await entry({
    description: 'Luz',
    amount: 20_000,
    date: '2026-12-20',
    paid: false,
    categoryId: cat['Moradia']!,
  });
  await entry({
    description: 'Água',
    amount: 7_001,
    date: '2026-11-10',
    paid: false,
    categoryId: cat['Moradia']!,
  });
  // vence em janeiro e foi paga em dezembro: vira o pagamento (dezembro) e a conta substituída (janeiro)
  const { id } = await entry({ description: 'Curso', amount: 30_000, date: '2027-01-15', paid: false });
  const [course] = await db.select().from(transactions).where(eq(transactions.id, id));
  await confirmPayment(ctx, id, course!.version, { amount: 27_000, date: '2026-12-08' } as never);
  // compra no cartão: bruto de dezembro, mensal de janeiro em diante
  const { id: cardId } = await createCard(ctx, {
    name: 'Cartão',
    issuer: null,
    last4: null,
    isAdditional: false,
    holderName: null,
    limitTotal: 1_000_000,
    closingDay: 3,
    dueDay: 10,
  });
  await createCardPurchase(ctx, {
    cardId,
    amount: 90_000,
    installments: 3,
    description: 'TV',
    categoryId: cat['Casa e manutenção']!,
    date: '2026-12-06',
    beneficiaryUserId: null,
    notes: null,
  });
});
beforeEach(() => {
  h.session = session;
  h.databases = new Map([[TEST_HOUSEHOLD_ID, db]]);
});
afterAll(() => void vi.useRealTimers());

describe('lançamentos do mês', () => {
  it('as linhas da tela, com o atrasado de antes em cima, situação e valor com sinal', async () => {
    const [header, ...rows] = await rowsOf('lancamentos', '?mes=2026-12');
    expect(header).toEqual([
      'Data',
      'Descrição',
      'Tipo',
      'Categoria',
      'Meio de pagamento',
      'De quem é',
      'Quem lançou',
      'Situação',
      'Valor',
    ]);
    expect(rows[0]).toEqual([
      '10/11/2026',
      'Água',
      'Despesa',
      'Moradia',
      'Pix',
      'Casal',
      'Ana',
      'Atrasada desde 10/11',
      '-70,01',
    ]);
    expect(Object.fromEntries(rows.map((r) => [r[1], [r[5], r[7], r[8]]]))).toEqual({
      Água: ['Casal', 'Atrasada desde 10/11', '-70,01'],
      Luz: ['Casal', 'A pagar', '-200,00'],
      Curso: ['Casal', 'Paga antes do vencimento', '-270,00'],
      Freela: ['Casal', 'Recebido', '5000,00'],
      '\'=SOMA(A1); "feira"': ['Bia', 'Pago', '-123,45'],
    });
    const screen = await listEntries(db, { month: '2026-12-01', overdueAsOf: ctx.today });
    expect(rows).toHaveLength(screen.length);
    expect(sumOf(rows, 8)).toBe(
      screen.reduce((s, e) => s + (e.kind === 'INCOME' ? e.amountCents : -e.amountCents), 0),
    );
  });

  it('a conta substituída fica no mês do vencimento, com o valor e a situação', async () => {
    const [, ...rows] = await rowsOf('lancamentos', '?mes=2027-01&q=curso');
    expect(rows.map((r) => [r[0], r[1], r[7], r[8]])).toEqual([
      ['15/01/2027', 'Curso', 'Substituída pelo pagamento', '-300,00'],
    ]);
  });

  it('segue os filtros da tela; só os pagos não traz o atrasado', async () => {
    const names = async (q: string) =>
      (await rowsOf('lancamentos', `?mes=2026-12&${q}`)).slice(1).map((r) => r[1]);
    expect(await names('tipo=INCOME')).toEqual(['Freela']);
    expect(await names('status=PENDING')).toEqual(['Água', 'Luz']);
    expect(await names('status=POSTED')).toHaveLength(3);
    expect(await names(`dequem=${biaId}`)).toEqual(['\'=SOMA(A1); "feira"']);
    expect(await names(`categoria=${cat['Moradia']}&q=luz`)).toEqual(['Luz']);
    expect(await names('q=nada-disso')).toEqual([]);
  });
});

describe('relatórios', () => {
  it('gasto por categoria: as duas visões somam os totais da tela; a categoria de uma só visão entra', async () => {
    const range = ['2026-12-01', '2026-12-31'] as const;
    const monthly = total(await monthlySpend(db, ...range, 'category'));
    const gross = total(await grossSpend(db, ...range, 'category'));
    for (const [view, percent] of [
      ['mensal', '% do Gasto Mensal'],
      ['bruto', '% do Gasto Bruto'],
    ] as const) {
      const [header, ...rows] = await rowsOf('gasto-por-categoria', `?mes=2026-12&visao=${view}`);
      expect(header).toEqual(['Categoria', 'Gasto Mensal', 'Gasto Bruto', percent]);
      expect(sumOf(rows, 1)).toBe(monthly);
      expect(sumOf(rows, 2)).toBe(gross);
      const home = rows.find((r) => r[0] === 'Casa e manutenção')!;
      expect([home[1], home[2]]).toEqual(['0,00', '900,00']);
      const open = rows.map((r) => toCents(r[view === 'bruto' ? 2 : 1]));
      expect(open).toEqual([...open].sort((a, b) => b - a));
    }
  });

  it('gasto por categoria segue os filtros', async () => {
    const [, ...rows] = await rowsOf('gasto-por-categoria', `?mes=2026-12&categoria=${cat['Mercado']}`);
    expect(rows.map((r) => r[0])).toEqual(['Mercado']);
  });

  it('evolução: 12 meses, vazia antes do histórico, com os totais de cada mês', async () => {
    const [header, ...rows] = await rowsOf('evolucao', '?mes=2026-12');
    expect(header).toEqual(['Mês', 'Gasto Mensal', 'Gasto Bruto']);
    expect(rows).toHaveLength(12);
    expect(rows[0]).toEqual(['01/2026', '', '']);
    expect(rows[10]!.slice(0, 2)).toEqual(['11/2026', '70,01']);
    const range = ['2026-12-01', '2026-12-31'] as const;
    expect([rows[11]![0], toCents(rows[11]![1]), toCents(rows[11]![2])]).toEqual([
      '12/2026',
      total(await monthlySpend(db, ...range, 'month')),
      total(await grossSpend(db, ...range, 'month')),
    ]);
  });
});

describe.each(Object.keys(ROUTES) as Route[])('rota %s', (route) => {
  it('é um arquivo, com nome do mês e sem cópia guardada', async () => {
    const res = await get(route, '?mes=2026-11');
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="finah-${route}-2026-11.csv"`);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('mês inválido ou repetido na URL: o mês atual, nunca um nome montado com a URL', async () => {
    for (const q of ['?mes=2026-13"%0d%0aX: y', '?mes=2026-11&mes=2026-10', ''])
      expect((await get(route, q)).headers.get('content-disposition')).toBe(
        `attachment; filename="finah-${route}-2026-12.csv"`,
      );
  });

  it('sem sessão ou com sessão revogada: 401 em JSON, sem arquivo', async () => {
    for (const bad of [null, { ...session, sessionVersion: session.sessionVersion + 1 }]) {
      h.session = bad;
      const res = await get(route, '?mes=2026-12');
      expect(res.status).toBe(401);
      expect(res.headers.get('content-disposition')).toBeNull();
      expect(await res.json()).toEqual({ ok: false, error: 'Sessão expirada.' });
    }
  });

  it('falha do banco: 500 com texto curto, e o log só leva o código', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.databases = new Map([
      [
        TEST_HOUSEHOLD_ID,
        {
          select: () => {
            throw new Error('detalhe interno: Feira 123,45');
          },
        },
      ],
    ]);
    const res = await get(route, '?mes=2026-12&q=segredo');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/interno|Feira|segredo/);
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls.flat().join(' ')).not.toMatch(/interno|Feira|segredo/);
    log.mockRestore();
  });

  it('lê só o banco da Família da sessão, mesmo com outra na URL', async () => {
    const other = '00000000-0000-4000-8000-000000000002';
    const read = vi.fn(() => {
      throw new Error('leu a outra Família');
    });
    h.databases.set(other, { select: read });
    expect((await get(route, `?mes=2026-12&householdId=${other}&familia=${other}`)).status).toBe(200);
    expect(read).not.toHaveBeenCalled();
  });
});

it('lançamentos com 1 pessoa: sem colunas de pessoa; com quem saiu, só o nome de quem saiu', async () => {
  await central.delete(memberships).where(eq(memberships.accountId, biaId));
  const [header, ...rows] = await rowsOf('lancamentos', '?mes=2026-12');
  expect(header!.slice(5, 7)).toEqual(['De quem é', 'Quem lançou']);
  expect(rows.map((r) => r[5]).filter(Boolean)).toEqual(['Bia (saiu da Família)']);
  expect(rows.map((r) => r[6]).filter(Boolean)).toEqual([]);

  await db.update(transactions).set({ beneficiaryUserId: null });
  await db.delete(users).where(eq(users.id, biaId));
  expect((await rowsOf('lancamentos', '?mes=2026-12'))[0]).not.toContain('De quem é');
});
