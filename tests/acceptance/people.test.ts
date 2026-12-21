/**
 * EDU-107 — o app funciona com uma pessoa só. As pessoas vêm do vínculo no central pela Família da sessão,
 * nunca de um id enviado pelo navegador; o servidor só aceita pessoa ativa (ou o valor que já estava gravado).
 */
import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, households, memberships } from '@/db/central-schema';
import type { AnyDB } from '@/db/client';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { createBenefitCard, createBenefitSpend, updateBenefitSpend } from '@/server/benefits';
import { createCardPurchase, createOnboardingPlan, updateCardPurchase } from '@/server/card-purchases';
import { createCard } from '@/server/cards';
import type { ServiceCtx } from '@/server/context';
import { createEntry, updateEntry } from '@/server/entries';
import { checkPerson, loadPeople } from '@/server/people';
import { changeTemplateFrom, clearLeftPerson, createTemplate, endTemplate } from '@/server/recurring';
import type { EntryInput, TemplateInput } from '@/server/schemas';
import { createSuggestedStockPeople } from '@/server/stock';
import { copyUsersToCentral, freshCentralDb, freshDb, TEST_HOUSEHOLD_ID } from './helpers';

const env = {
  SEED_USER1_NAME: 'Eduardo',
  SEED_USER1_EMAIL: 'eduardo@example.com',
  SEED_USER1_PASSWORD: 'senha-do-eduardo',
  SEED_USER2_NAME: 'Viviane',
  SEED_USER2_EMAIL: 'viviane@example.com',
  SEED_USER2_PASSWORD: 'senha-da-viviane',
  SEED_OPENING_BALANCE: '5.000,00',
  SEED_OPENING_BALANCE_DATE: '2026-10-01',
};

const OTHER_HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000002';
const STRANGER_ID = '00000000-0000-4000-8000-0000000000aa';

let pg: PGlite;
let db: AnyDB;
let central: AnyCentralDB;
let ctx: ServiceCtx;
let eduardo: string;
let viviane: string;
let mercado: string;

const q = async <T>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;

const expense = (over: Partial<EntryInput> = {}): EntryInput => ({
  kind: 'EXPENSE',
  amount: 12_345,
  description: 'Mercado',
  categoryId: mercado,
  paymentMethod: 'PIX',
  date: '2026-10-16',
  beneficiaryUserId: null,
  notes: null,
  ...over,
});

const template = (over: Partial<TemplateInput> = {}): TemplateInput => ({
  type: 'FIXED',
  direction: 'EXPENSE',
  description: 'Academia',
  categoryId: mercado,
  amount: 10_000,
  dayOfMonth: 10,
  paymentMethod: 'PIX',
  creditCardId: null,
  startMonth: '2026-10-01',
  endMonth: null,
  beneficiaryUserId: null,
  ...over,
});

const mfaOn = (id: string) =>
  central
    .update(accounts)
    .set({ totpEnabledAt: new Date('2026-10-01T12:00:00Z') })
    .where(eq(accounts.id, id));
const leave = (id: string) =>
  central
    .update(memberships)
    .set({ leftAt: new Date('2026-10-10T12:00:00Z') })
    .where(eq(memberships.accountId, id));
const ids = (list: { id: string }[]) => list.map((u) => u.id).sort();
const version = async (id: string) =>
  (await q<{ version: number }>(`select version from transactions where id = $1`, [id]))[0]!.version;

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  ({ db: central } = await freshCentralDb());
  await seed(db, seedConfigFromEnv(env));
  await copyUsersToCentral(db, central);
  eduardo = (await q<{ id: string }>(`select id from users where name = 'Eduardo'`))[0]!.id;
  viviane = (await q<{ id: string }>(`select id from users where name = 'Viviane'`))[0]!.id;
  mercado = (await q<{ id: string }>(`select id from categories where name = 'Mercado'`))[0]!.id;
  await mfaOn(eduardo);
  await mfaOn(viviane);
  // Outra Família no mesmo central, com uma pessoa ativa que não existe no banco desta Família
  await central
    .insert(households)
    .values({ id: OTHER_HOUSEHOLD_ID, dbName: 'finah_outra', status: 'active' });
  await central.insert(accounts).values({
    id: STRANGER_ID,
    email: 'outra@example.com',
    name: 'Outra',
    passwordHash: 'x',
    totpEnabledAt: new Date('2026-10-01T12:00:00Z'),
  });
  await central
    .insert(memberships)
    .values({ accountId: STRANGER_ID, householdId: OTHER_HOUSEHOLD_ID, role: 'titular' });
  ctx = {
    db,
    userId: eduardo,
    householdId: TEST_HOUSEHOLD_ID,
    today: '2026-10-17',
    people: (tx) => loadPeople(central, tx ?? db, TEST_HOUSEHOLD_ID),
  };
});

describe('quem é da Família', () => {
  it('dois: os dois vínculos ativos com 2FA; a pessoa de outra Família fica de fora', async () => {
    const p = await loadPeople(central, db, TEST_HOUSEHOLD_ID);
    expect(ids(p.active)).toEqual([eduardo, viviane].sort());
    expect(p.left).toEqual([]);
    expect(p.others).toEqual([]);
  });

  it('ficou só: quem tem `left_at` vira "saiu"; quem não tem vínculo nesta Família também', async () => {
    await leave(viviane);
    let p = await loadPeople(central, db, TEST_HOUSEHOLD_ID);
    expect(ids(p.active)).toEqual([eduardo]);
    expect(ids(p.left)).toEqual([viviane]);

    // Vínculo apagado ou movido para outra Família: o nome no banco desta Família é de quem saiu
    await central
      .update(memberships)
      .set({ householdId: OTHER_HOUSEHOLD_ID, leftAt: null })
      .where(eq(memberships.accountId, viviane));
    p = await loadPeople(central, db, TEST_HOUSEHOLD_ID);
    expect(ids(p.left)).toEqual([viviane]);
  });

  it('quem espera confirmação (sem 2FA) não conta como pessoa', async () => {
    await central.update(accounts).set({ totpEnabledAt: null }).where(eq(accounts.id, viviane));
    const p = await loadPeople(central, db, TEST_HOUSEHOLD_ID);
    expect(ids(p.active)).toEqual([eduardo]);
    expect(ids(p.others ?? [])).toEqual([viviane]);
    await expect(createEntry(ctx, expense({ beneficiaryUserId: viviane }))).rejects.toThrow(
      'Pessoa não encontrada.',
    );
  });

  it('a Família vem do vínculo, não do id: a outra Família não enxerga estas pessoas', async () => {
    const other = await loadPeople(central, db, OTHER_HOUSEHOLD_ID);
    expect(other.active).toEqual([]); // a pessoa ativa de lá não tem nome neste banco
    expect(ids(other.left)).toEqual([eduardo, viviane].sort());
  });
});

describe('o servidor só aceita pessoa da Família da sessão', () => {
  it('dois: aceita as duas pessoas e Casal', async () => {
    await createEntry(ctx, expense({ beneficiaryUserId: viviane }));
    await createEntry(ctx, expense({ beneficiaryUserId: null }));
  });

  it('recusa id de outra Família e id inventado', async () => {
    await expect(createEntry(ctx, expense({ beneficiaryUserId: STRANGER_ID }))).rejects.toThrow(
      'Pessoa não encontrada.',
    );
    await expect(
      createEntry(ctx, expense({ beneficiaryUserId: '00000000-0000-4000-8000-0000000000bb' })),
    ).rejects.toThrow('Pessoa não encontrada.');
  });

  it('ficou só: quem saiu não é escolha nova', async () => {
    await leave(viviane);
    await expect(createEntry(ctx, expense({ beneficiaryUserId: viviane }))).rejects.toThrow(
      'Pessoa não encontrada.',
    );
    await expect(createTemplate(ctx, template({ beneficiaryUserId: viviane }))).rejects.toThrow(
      'Pessoa não encontrada.',
    );
  });

  it('editar um lançamento antigo de quem saiu mantém o "de quem é"', async () => {
    const { id } = await createEntry(ctx, expense({ beneficiaryUserId: viviane }));
    await leave(viviane);
    await updateEntry(
      ctx,
      id,
      await version(id),
      expense({ beneficiaryUserId: viviane, description: 'Feira' }),
    );
    const [row] = await q<{ beneficiary_user_id: string; description: string }>(
      `select beneficiary_user_id, description from transactions where id = $1`,
      [id],
    );
    expect(row).toEqual({ beneficiary_user_id: viviane, description: 'Feira' });
    // Trocar para outra pessoa que saiu (ou de fora) continua recusado
    await expect(
      updateEntry(ctx, id, await version(id), expense({ beneficiaryUserId: STRANGER_ID })),
    ).rejects.toThrow('Pessoa não encontrada.');
  });

  it('checkPerson: o valor anterior só vale se for igual', async () => {
    await leave(viviane);
    await db.transaction(async (tx) => {
      await checkPerson(ctx, tx, viviane, viviane);
      await checkPerson(ctx, tx, null, viviane);
      await checkPerson(ctx, tx, eduardo, viviane);
      await expect(checkPerson(ctx, tx, viviane, null)).rejects.toThrow('Pessoa não encontrada.');
    });
  });
});

/**
 * Cada gravação com "de quem é" confere a pessoa: recusa quem é de outra Família e quem saiu como escolha nova;
 * na edição, o valor de quem saiu que já estava gravado continua.
 */
describe('cartão, benefício e "alterar a partir de" também conferem a pessoa', () => {
  type Save = (person: string | null) => Promise<unknown>;

  const refuses = async (save: Save) => {
    await expect(save(STRANGER_ID)).rejects.toThrow('Pessoa não encontrada.');
    await leave(viviane);
    await expect(save(viviane)).rejects.toThrow('Pessoa não encontrada.');
  };
  const personOf = async (id: string) =>
    (
      await q<{ p: string | null }>(`select beneficiary_user_id as p from transactions where id = $1`, [id])
    )[0]!.p;

  const card = async () =>
    (
      await createCard(ctx, {
        name: 'Cartão',
        issuer: null,
        last4: null,
        isAdditional: false,
        holderName: null,
        limitTotal: 500_000,
        closingDay: 3,
        dueDay: 10,
      })
    ).id;
  const purchase = (cardId: string, person: string | null) =>
    createCardPurchase(ctx, {
      cardId,
      amount: 30_000,
      installments: 3,
      description: 'Geladeira',
      categoryId: mercado,
      date: '2026-10-05',
      beneficiaryUserId: person,
      notes: null,
    });
  const planTransaction = async (planId: string) =>
    (
      await q<{ id: string }>(`select transaction_id as id from installment_plans where id = $1`, [planId])
    )[0]!.id;

  const wallet = async () => {
    await createBenefitCard(ctx, {
      name: 'Vale',
      issuer: null,
      last4: null,
      creditRule: 'LAST_BUSINESS_DAY',
      creditDay: null,
      startMonth: '2026-10-01',
      wallets: [{ name: 'Refeição', monthlyCredit: 10_000, openingBalance: 50_000 }],
    });
    return (await q<{ id: string }>(`select id from benefit_wallets`))[0]!.id;
  };
  const spend = (walletId: string, person: string | null) => ({
    walletId,
    amount: 2_000,
    description: 'Almoço',
    categoryId: mercado,
    date: '2026-10-16',
    beneficiaryUserId: person,
    notes: null,
  });

  it('compra no cartão', async () => {
    const cardId = await card();
    await refuses((person) => purchase(cardId, person));
  });

  it('parcelamento em andamento', async () => {
    const cardId = await card();
    await refuses((person) =>
      createOnboardingPlan(ctx, {
        cardId,
        description: 'Sofá',
        total: 100_000,
        installments: 10,
        currentInstallment: 9,
        purchaseDate: '2026-03-05',
        currentInvoiceMonth: '2026-11-01',
        categoryId: mercado,
        beneficiaryUserId: person,
      }),
    );
  });

  it('editar compra no cartão', async () => {
    const cardId = await card();
    const edit = (planId: string, person: string | null) =>
      updateCardPurchase(ctx, planId, {
        description: 'Geladeira nova',
        categoryId: mercado,
        beneficiaryUserId: person,
        notes: null,
      });
    const hers = await purchase(cardId, viviane);
    const couple = await purchase(cardId, null);
    await refuses((person) => edit(couple.planId, person));
    await edit(hers.planId, viviane);
    expect(await personOf(await planTransaction(hers.planId))).toBe(viviane);
  });

  it('gasto no benefício', async () => {
    const walletId = await wallet();
    await refuses((person) => createBenefitSpend(ctx, spend(walletId, person)));
  });

  it('editar gasto no benefício', async () => {
    const walletId = await wallet();
    const edit = async (id: string, person: string | null) =>
      updateBenefitSpend(ctx, id, await version(id), spend(walletId, person));
    const hers = await createBenefitSpend(ctx, spend(walletId, viviane));
    const couple = await createBenefitSpend(ctx, spend(walletId, null));
    await refuses((person) => edit(couple.transactionId, person));
    await edit(hers.transactionId, viviane);
    expect(await personOf(hers.transactionId)).toBe(viviane);
  });

  it('"alterar a partir de" de um fixo', async () => {
    const change = (id: string, person: string | null) =>
      changeTemplateFrom(ctx, id, {
        ...template({ beneficiaryUserId: person }),
        amount: 12_000,
        effectiveMonth: '2026-11-01',
      });
    const hers = await createTemplate(ctx, template({ beneficiaryUserId: viviane }));
    const couple = await createTemplate(ctx, template());
    await refuses((person) => change(couple.id, person));
    const { id } = await change(hers.id, viviane);
    const [row] = await q<{ p: string | null }>(
      `select beneficiary_user_id as p from recurring_templates where id = $1`,
      [id],
    );
    expect(row!.p).toBe(viviane);
  });
});

describe('Tirar o nome de um fixo de quem saiu', () => {
  it('tira o nome das próximas contas; repetir não faz nada', async () => {
    const { id } = await createTemplate(ctx, template({ beneficiaryUserId: viviane }));
    await leave(viviane);
    await clearLeftPerson(ctx, id);
    const [row] = await q<{ beneficiary_user_id: string | null }>(
      `select beneficiary_user_id from recurring_templates where id = $1`,
      [id],
    );
    expect(row!.beneficiary_user_id).toBeNull();
    await clearLeftPerson(ctx, id); // dois toques / outra aba
    const audits = await q<{ n: string }>(
      `select count(*)::text as n from audit_log where entity = 'recurring_templates' and entity_id = $1 and action = 'UPDATE'`,
      [id],
    );
    expect(audits[0]!.n).toBe('1');
  });

  it('recusa fixo de quem está na Família e fixo encerrado', async () => {
    const mine = await createTemplate(ctx, template({ beneficiaryUserId: eduardo }));
    await expect(clearLeftPerson(ctx, mine.id)).rejects.toThrow('não é de quem saiu');
    const old = await createTemplate(ctx, template({ beneficiaryUserId: viviane }));
    await endTemplate(ctx, old.id, '2026-09-01');
    await leave(viviane);
    await expect(clearLeftPerson(ctx, old.id)).rejects.toThrow('está encerrado');
  });
});

describe('Casa: "Usar os sugeridos"', () => {
  it('quem saiu não vira sugestão', async () => {
    await leave(viviane);
    await createSuggestedStockPeople(ctx);
    const names = (await q<{ name: string }>(`select name from stock_people`)).map((r) => r.name);
    expect(names).toContain('Eduardo');
    expect(names).not.toContain('Viviane');
  });

  it('quem espera confirmação (sem 2FA) vira sugestão: ainda é da Família', async () => {
    await central.update(accounts).set({ totpEnabledAt: null }).where(eq(accounts.id, viviane));
    await createSuggestedStockPeople(ctx);
    const names = (await q<{ name: string }>(`select name from stock_people`)).map((r) => r.name);
    expect(names.sort()).toEqual(['Eduardo', 'Viviane']);
  });
});
