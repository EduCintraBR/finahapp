/**
 * D99 — Lançar compra de dentro da fatura atual em aberto (C2), contra Postgres real (PGlite) e sem datas fixas:
 *  - compra à vista (1x) e parcelada (3x) com expectedInvoiceId: 1ª parcela na fatura alvo, 2ª/3ª nas seguintes,
 *    atualizando limite disponível, detalhe da fatura, Previsto e Projeção;
 *  - bordas exatas da janela [prevClosingDate, closingDate) + limite de openingBalanceDate;
 *  - recusas de fatura fechada (today === closingDate e > closingDate), fatura futura, fatura de outro cartão,
 *    UUID inexistente, cartão arquivado e corrida de antecipação de fechamento via updateInvoiceDates;
 *  - crediário (STORE_CREDIT) com ciclo ativo (inclusive prazo longo 90d) e sem ciclo ativo.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyDB } from '@/db/client';
import { getInvoiceDetail, getPurchaseTarget, listCardSummaries } from '@/db/queries/cards';
import { cashForecast } from '@/db/queries/cash-forecast';
import { projection } from '@/db/queries/reports';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { addDays, addMonths, monthEnd, monthStart, today as getToday, type ISODate } from '@/domain/dates';
import { createCardPurchase } from '@/server/card-purchases';
import { createCard, updateInvoiceDates } from '@/server/cards';
import type { ServiceCtx } from '@/server/context';
import { payInvoice } from '@/server/invoice-ops';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

const TODAY = getToday();
const OPENING = addDays(TODAY, -120);
const CURRENT_MONTH = monthStart(TODAY);
const NEXT_MONTH = addMonths(CURRENT_MONTH, 1);

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let mercado: string;

const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;
const at = (d: ISODate): ServiceCtx => ({ ...ctx, today: d });

/** Cartão closingDay=1, dueDay=8: em qualquer dia do mês (1..31), a fatura atual aberta é NEXT_MONTH (fecha dia 1, vence dia 8) e a janela é [CURRENT_MONTH, monthEnd(TODAY)]. */
async function createStandardCard(name = 'Nubank C2') {
  return createCard(ctx, {
    name,
    issuer: 'Nubank',
    last4: '4321',
    isAdditional: false,
    holderName: null,
    limitTotal: 500_000,
    closingDay: 1,
    dueDay: 8,
  });
}

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Rodrigo',
      SEED_USER1_EMAIL: 'rodrigo@example.com',
      SEED_USER1_PASSWORD: 'senha-do-rodrigo',
      SEED_USER2_NAME: 'Tatiane',
      SEED_USER2_EMAIL: 'tatiane@example.com',
      SEED_USER2_PASSWORD: 'senha-da-tatiane',
      SEED_OPENING_BALANCE: '2000,00',
      SEED_OPENING_BALANCE_DATE: OPENING,
    }),
  );
  mercado = (await q<{ id: string }>(`select id from categories where name = 'Mercado'`))[0]!.id;
  const rodrigo = (await q<{ id: string }>(`select id from users where name = 'Rodrigo'`))[0]!.id;
  ctx = { db, userId: rodrigo, householdId: TEST_HOUSEHOLD_ID, today: TODAY };
});

describe('D99: compra à vista e parcelada com expectedInvoiceId', () => {
  it('à vista (1x) e parcelada (3x) caem na fatura esperada, distribuem parcelas seguintes e atualizam limite/projeção', async () => {
    const { id: cardId } = await createStandardCard();
    // Materializa a fatura atual aberta com uma compra inicial
    const { invoiceId: currentInvId } = await createCardPurchase(ctx, {
      cardId,
      amount: 5_000,
      installments: 1,
      description: 'Compra inicial',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });

    const target = await getPurchaseTarget(db, cardId, currentInvId, TODAY, OPENING);
    expect(target).not.toBeNull();
    expect(target!.invoiceId).toBe(currentInvId);

    const month3 = addMonths(NEXT_MONTH, 2);
    const baseProj = await projection(db, TODAY, month3);
    const baseFc = (await cashForecast(db, TODAY, CURRENT_MONTH, monthEnd(month3)))!;

    // 1) Compra à vista (1x) com expectedInvoiceId
    const cashRes = await createCardPurchase(ctx, {
      cardId,
      amount: 12_000,
      installments: 1,
      description: 'Farmácia à vista',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
      expectedInvoiceId: currentInvId,
    });
    expect(cashRes.invoiceId).toBe(currentInvId);

    // 2) Compra parcelada (3x) com expectedInvoiceId: R$ 100,00 → 33,34 + 33,33 + 33,33
    const instRes = await createCardPurchase(ctx, {
      cardId,
      amount: 10_000,
      installments: 3,
      description: 'Tênis 3x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
      expectedInvoiceId: currentInvId,
    });
    expect(instRes.invoiceId).toBe(currentInvId);

    const instItems = await q<{
      invoice_id: string;
      ref: string;
      num: number;
      amount: string;
    }>(
      `select i.invoice_id, v.reference_month::text as ref, i.installment_number as num, i.amount_cents::text as amount
       from invoice_items i join invoices v on v.id = i.invoice_id
       where i.installment_plan_id = $1 order by i.installment_number`,
      [instRes.planId],
    );
    expect(instItems).toEqual([
      { invoice_id: currentInvId, ref: NEXT_MONTH, num: 1, amount: '3334' },
      { invoice_id: expect.any(String), ref: addMonths(NEXT_MONTH, 1), num: 2, amount: '3333' },
      { invoice_id: expect.any(String), ref: addMonths(NEXT_MONTH, 2), num: 3, amount: '3333' },
    ]);

    // Detalhe da fatura, limite disponível, projeção e Previsto atualizados exatamente
    const detail = (await getInvoiceDetail(db, currentInvId, TODAY))!;
    expect(detail.isCurrentOpenInvoice).toBe(true);
    expect(detail.summary.totalCents).toBe(5_000 + 12_000 + 3_334);

    const [summary] = await listCardSummaries(db, TODAY, { cardId });
    expect(summary!.availableCents).toBe(500_000 - (5_000 + 12_000 + 10_000));

    const afterProj = await projection(db, TODAY, month3);
    expect(afterProj[0]!.invoicesCents).toBe(baseProj[0]!.invoicesCents + 12_000 + 3_334);
    expect(afterProj[1]!.invoicesCents).toBe(baseProj[1]!.invoicesCents + 3_333);
    expect(afterProj[2]!.invoicesCents).toBe(baseProj[2]!.invoicesCents + 3_333);
    expect(afterProj[2]!.estimatedBalanceCents).toBe(baseProj[2]!.estimatedBalanceCents - 22_000);

    const afterFc = (await cashForecast(db, TODAY, CURRENT_MONTH, monthEnd(month3)))!;
    expect(afterFc.days.at(-1)!.closingCents).toBe(baseFc.days.at(-1)!.closingCents - 22_000);
  });
});

describe('D99: bordas exatas da janela de datas [prevClosingDate, closingDate)', () => {
  it('aceita prevClosingDate e closingDate - 1; recusa prevClosingDate - 1, closingDate e < openingBalanceDate', async () => {
    const { id: cardId } = await createStandardCard();
    const { invoiceId } = await createCardPurchase(ctx, {
      cardId,
      amount: 1_000,
      installments: 1,
      description: 'Base',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const detail = (await getInvoiceDetail(db, invoiceId, TODAY))!;
    const closingDate = detail.summary.closingDate; // 1º dia de NEXT_MONTH
    const prevClosingDate = CURRENT_MONTH; // 1º dia do mês atual

    // Borda inferior exata: prevClosingDate → aceita e cai em invoiceId
    const atLower = await createCardPurchase(ctx, {
      cardId,
      amount: 2_000,
      installments: 1,
      description: 'Borda inferior',
      categoryId: mercado,
      date: prevClosingDate,
      beneficiaryUserId: null,
      notes: null,
      expectedInvoiceId: invoiceId,
    });
    expect(atLower.invoiceId).toBe(invoiceId);

    // Borda superior exata: closingDate - 1 → aceita e cai em invoiceId
    const atUpper = await createCardPurchase(ctx, {
      cardId,
      amount: 2_500,
      installments: 1,
      description: 'Borda superior',
      categoryId: mercado,
      date: addDays(closingDate, -1),
      beneficiaryUserId: null,
      notes: null,
      expectedInvoiceId: invoiceId,
    });
    expect(atUpper.invoiceId).toBe(invoiceId);

    // 1 dia antes de prevClosingDate → recusado
    await expect(
      createCardPurchase(ctx, {
        cardId,
        amount: 1_500,
        installments: 1,
        description: 'Antes da janela',
        categoryId: mercado,
        date: addDays(prevClosingDate, -1),
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: invoiceId,
      }),
    ).rejects.toThrow('Esta data não cai nesta fatura');

    // No dia exato do fechamento (closingDate) → recusado
    await expect(
      createCardPurchase(ctx, {
        cardId,
        amount: 1_500,
        installments: 1,
        description: 'Dia do fechamento',
        categoryId: mercado,
        date: closingDate,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: invoiceId,
      }),
    ).rejects.toThrow('Esta data não cai nesta fatura');

    // Antes de openingBalanceDate → recusado
    await expect(
      createCardPurchase(ctx, {
        cardId,
        amount: 1_500,
        installments: 1,
        description: 'Antes do início',
        categoryId: mercado,
        date: addDays(OPENING, -1),
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: invoiceId,
      }),
    ).rejects.toThrow('Registrar parcelamento antigo');
  });
});

describe('D99: guardas de estado, propriedade e corrida de fechamento', () => {
  it('recusa fatura fechada (today === closingDate e > closingDate), futura, de outro cartão, inexistente e cartão arquivado', async () => {
    const { id: cardA } = await createStandardCard('Cartão A');
    const { id: cardB } = await createStandardCard('Cartão B');

    const { invoiceId: invA1 } = await createCardPurchase(ctx, {
      cardId: cardA,
      amount: 6_000,
      installments: 2,
      description: 'Compra A 2x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const { invoiceId: invB1 } = await createCardPurchase(ctx, {
      cardId: cardB,
      amount: 3_000,
      installments: 1,
      description: 'Compra B',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });

    const invsA = await q<{ id: string; closing: string }>(
      `select id, closing_date::text as closing from invoices where credit_card_id = $1 order by reference_month`,
      [cardA],
    );
    const futureInvA = invsA[1]!.id;
    const closingA1 = invsA[0]!.closing;

    // Fatura futura aberta → recusada
    await expect(
      createCardPurchase(ctx, {
        cardId: cardA,
        amount: 2_000,
        installments: 1,
        description: 'Tentativa futura',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: futureInvA,
      }),
    ).rejects.toThrow('não é mais a atual em aberto');

    // Fatura fechada na virada exata (today === closingDate) → recusada
    await expect(
      createCardPurchase(at(closingA1), {
        cardId: cardA,
        amount: 2_000,
        installments: 1,
        description: 'Virada fechamento',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: invA1,
      }),
    ).rejects.toThrow('não é mais a atual em aberto');

    // Fatura fechada depois do fechamento (today > closingDate) → recusada
    await expect(
      createCardPurchase(at(addDays(closingA1, 2)), {
        cardId: cardA,
        amount: 2_000,
        installments: 1,
        description: 'Pós-fechamento',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: invA1,
      }),
    ).rejects.toThrow('não é mais a atual em aberto');

    // Fatura de outro cartão → recusada
    await expect(
      createCardPurchase(ctx, {
        cardId: cardA,
        amount: 2_000,
        installments: 1,
        description: 'Outro cartão',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: invB1,
      }),
    ).rejects.toThrow('Fatura não encontrada neste cartão');

    // UUID inexistente → recusado
    await expect(
      createCardPurchase(ctx, {
        cardId: cardA,
        amount: 2_000,
        installments: 1,
        description: 'Inexistente',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: '00000000-0000-4000-8000-000000000001',
      }),
    ).rejects.toThrow('Fatura não encontrada neste cartão');

    // Cartão arquivado → recusado
    await q(`update credit_cards set archived_at = now() where id = $1`, [cardB]);
    await expect(
      createCardPurchase(ctx, {
        cardId: cardB,
        amount: 2_000,
        installments: 1,
        description: 'Arquivado',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: invB1,
      }),
    ).rejects.toThrow('arquivado');
  });

  it('corrida de fechamento editado via updateInvoiceDates: se outro usuário fecha a fatura hoje, submissão com expectedInvoiceId é recusada', async () => {
    const closeIn5 = addDays(TODAY, 5);
    const dueIn12 = addDays(closeIn5, 7);
    const { id: cardId } = await createCard(ctx, {
      name: 'Cartão Corrida',
      issuer: 'Itaú',
      last4: '9999',
      isAdditional: false,
      holderName: null,
      limitTotal: 300_000,
      closingDay: Number(closeIn5.slice(8)),
      dueDay: Number(dueIn12.slice(8)),
    });
    const yesterday = addDays(TODAY, -1);
    const { invoiceId } = await createCardPurchase(ctx, {
      cardId,
      amount: 4_000,
      installments: 1,
      description: 'Compra ontem',
      categoryId: mercado,
      date: yesterday,
      beneficiaryUserId: null,
      notes: null,
    });
    const before = (await getInvoiceDetail(db, invoiceId, TODAY))!;
    expect(before.isCurrentOpenInvoice).toBe(true);

    // Outro usuário antecipa o fechamento para hoje (a compra de ontem fica nela, mas a fatura passa a fechada hoje)
    await updateInvoiceDates(ctx, invoiceId, {
      closingDate: TODAY,
      dueDate: before.summary.dueDate,
    });

    await expect(
      createCardPurchase(ctx, {
        cardId,
        amount: 2_000,
        installments: 1,
        description: 'Tentativa após corrida',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: invoiceId,
      }),
    ).rejects.toThrow('não é mais a atual em aberto');
  });
});

describe('D99: crediário (STORE_CREDIT) com ciclo ativo e sem ciclo ativo', () => {
  it('ciclo ativo (inclusive prazo longo 90d): aceita compra na fatura atual e recusa futura ou data fora da janela', async () => {
    const { id: scId } = await createCard(ctx, {
      name: 'Crediário Longo',
      kind: 'STORE_CREDIT',
      issuer: null,
      last4: null,
      isAdditional: false,
      holderName: null,
      limitTotal: 200_000,
      firstDueDays: 90,
      closeBeforeDays: 7,
    });
    const { invoiceId: scInv1 } = await createCardPurchase(ctx, {
      cardId: scId,
      amount: 10_000,
      installments: 2,
      description: 'Pedido inicial 2x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const invs = await q<{ id: string; closing: string }>(
      `select id, closing_date::text as closing from invoices where credit_card_id = $1 order by reference_month`,
      [scId],
    );
    expect(invs).toHaveLength(2);
    const scInv2 = invs[1]!.id;
    const scClosing1 = invs[0]!.closing;

    // getPurchaseTarget e createCardPurchase aceitam TODAY mesmo com firstDueDays=90 (> 62 dias até o fechamento)
    const target = await getPurchaseTarget(db, scId, scInv1, TODAY, OPENING);
    expect(target).not.toBeNull();

    const r = await createCardPurchase(ctx, {
      cardId: scId,
      amount: 6_000,
      installments: 2,
      description: 'Pedido 2 na mesma fatura',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
      expectedInvoiceId: scInv1,
    });
    expect(r.invoiceId).toBe(scInv1);

    // Data no dia do fechamento → recusada
    await expect(
      createCardPurchase(ctx, {
        cardId: scId,
        amount: 2_000,
        installments: 1,
        description: 'Fora da janela crediário',
        categoryId: mercado,
        date: scClosing1,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: scInv1,
      }),
    ).rejects.toThrow('Esta data não cai nesta fatura');

    // Fatura futura (2ª parcela) → recusada
    await expect(
      createCardPurchase(ctx, {
        cardId: scId,
        amount: 2_000,
        installments: 1,
        description: 'Futura crediário',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: scInv2,
      }),
    ).rejects.toThrow('não é mais a atual em aberto');
  });

  it('crediário sem ciclo ativo (sem faturas ou com ciclo anterior vencido e pago): recusa expectedInvoiceId', async () => {
    // Caso 1: crediário novo sem faturas
    const { id: emptySc } = await createCard(ctx, {
      name: 'Crediário Novo',
      kind: 'STORE_CREDIT',
      issuer: null,
      last4: null,
      isAdditional: false,
      holderName: null,
      limitTotal: 100_000,
      firstDueDays: 30,
      closeBeforeDays: 7,
    });
    await expect(
      createCardPurchase(ctx, {
        cardId: emptySc,
        amount: 5_000,
        installments: 1,
        description: 'Sem ciclo',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: '00000000-0000-4000-8000-000000000002',
      }),
    ).rejects.toThrow('Fatura não encontrada neste cartão');

    // Caso 2: ciclo anterior vencido e 100% pago (sem ciclo ativo hoje)
    const pastPurchaseDate = addDays(TODAY, -60);
    const { id: finishedSc } = await createCard(at(pastPurchaseDate), {
      name: 'Crediário Encerrado',
      kind: 'STORE_CREDIT',
      issuer: null,
      last4: null,
      isAdditional: false,
      holderName: null,
      limitTotal: 100_000,
      firstDueDays: 30,
      closeBeforeDays: 7,
    });
    const { invoiceId: oldInvId } = await createCardPurchase(at(pastPurchaseDate), {
      cardId: finishedSc,
      amount: 8_000,
      installments: 1,
      description: 'Ciclo antigo',
      categoryId: mercado,
      date: pastPurchaseDate,
      beneficiaryUserId: null,
      notes: null,
    });
    const [oldInv] = await q<{ due: string }>(`select due_date::text as due from invoices where id = $1`, [
      oldInvId,
    ]);
    // Paga na data de vencimento (antes de TODAY) → ciclo encerrado
    await payInvoice(at(oldInv!.due), oldInvId, {
      amount: 8_000,
      date: oldInv!.due,
      paymentMethod: 'PIX',
    });

    expect(await getPurchaseTarget(db, finishedSc, oldInvId, TODAY, OPENING)).toBeNull();
    await expect(
      createCardPurchase(ctx, {
        cardId: finishedSc,
        amount: 5_000,
        installments: 1,
        description: 'Tentativa no ciclo encerrado',
        categoryId: mercado,
        date: TODAY,
        beneficiaryUserId: null,
        notes: null,
        expectedInvoiceId: oldInvId,
      }),
    ).rejects.toThrow('não é mais a atual em aberto');
  });
});

describe('getInvoiceDetail: previousClosingDate (régua do ciclo)', () => {
  it('cartão: devolve a data da regra na 1ª fatura e em buraco de mês, o fechamento da anterior no caso normal e a data editada após updateInvoiceDates', async () => {
    const { id: cardId } = await createStandardCard('Nubank Régua');

    // 1) 1ª fatura do cartão (NEXT_MONTH) e 2ª fatura (NEXT_MONTH + 1) via compra 2x
    const { invoiceId: inv1 } = await createCardPurchase(ctx, {
      cardId,
      amount: 10_000,
      installments: 2,
      description: 'Compra 2x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const invs = await q<{ id: string; ref: string; closing: string; due: string }>(
      `select id, reference_month::text as ref, closing_date::text as closing, due_date::text as due
       from invoices where credit_card_id = $1 order by reference_month`,
      [cardId],
    );
    expect(invs).toHaveLength(2);
    const inv2 = invs[1]!.id;

    // 1ª fatura sem anterior gravada → vem da regra (closingDay=1 de CURRENT_MONTH)
    const d1 = (await getInvoiceDetail(db, inv1, TODAY))!;
    expect(d1.previousClosingDate).toBe(CURRENT_MONTH);

    // 2ª fatura no caso normal → vem o closingDate da 1ª fatura gravada
    const d2 = (await getInvoiceDetail(db, inv2, TODAY))!;
    expect(d2.previousClosingDate).toBe(invs[0]!.closing);

    // Após updateInvoiceDates na fatura anterior → devolve o novo fechamento editado
    const editedClosing = addDays(invs[0]!.closing, 3);
    await updateInvoiceDates(ctx, inv1, {
      closingDate: editedClosing,
      dueDate: invs[0]!.due,
    });
    const d2AfterEdit = (await getInvoiceDetail(db, inv2, TODAY))!;
    expect(d2AfterEdit.previousClosingDate).toBe(editedClosing);

    // Buraco de mês: grava uma fatura 2 meses antes de inv1 (sem gravar CURRENT_MONTH);
    // previousClosingDate de inv1 continua sendo a regra de CURRENT_MONTH, não a linha anterior do banco.
    const twoMonthsAgo = addMonths(CURRENT_MONTH, -2);
    await createCardPurchase(ctx, {
      cardId,
      amount: 3_000,
      installments: 1,
      description: 'Compra antiga',
      categoryId: mercado,
      date: twoMonthsAgo,
      beneficiaryUserId: null,
      notes: null,
    });
    const d1WithGap = (await getInvoiceDetail(db, inv1, TODAY))!;
    expect(d1WithGap.previousClosingDate).toBe(CURRENT_MONTH);
  });

  it('crediário (STORE_CREDIT): 1ª fatura devolve null; 2ª devolve o fechamento da 1ª (inclusive após edição)', async () => {
    const { id: scId } = await createCard(ctx, {
      name: 'Crediário Régua',
      kind: 'STORE_CREDIT',
      issuer: null,
      last4: null,
      isAdditional: false,
      holderName: null,
      limitTotal: 150_000,
      firstDueDays: 40,
      closeBeforeDays: 7,
    });

    const { invoiceId: scInv1 } = await createCardPurchase(ctx, {
      cardId: scId,
      amount: 12_000,
      installments: 2,
      description: 'Pedido 2x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const invs = await q<{ id: string; closing: string; due: string }>(
      `select id, closing_date::text as closing, due_date::text as due
       from invoices where credit_card_id = $1 order by reference_month`,
      [scId],
    );
    expect(invs).toHaveLength(2);
    const scInv2 = invs[1]!.id;

    // 1ª fatura do ciclo → null
    expect((await getInvoiceDetail(db, scInv1, TODAY))!.previousClosingDate).toBeNull();
    // 2ª fatura do ciclo → fechamento da 1ª
    expect((await getInvoiceDetail(db, scInv2, TODAY))!.previousClosingDate).toBe(invs[0]!.closing);

    // Após editar o fechamento da 1ª fatura → 2ª reflete a data editada
    const editedClosing = addDays(invs[0]!.closing, -1);
    await updateInvoiceDates(ctx, scInv1, {
      closingDate: editedClosing,
      dueDate: invs[0]!.due,
    });
    expect((await getInvoiceDetail(db, scInv2, TODAY))!.previousClosingDate).toBe(editedClosing);
  });
});

describe('D98/D99: isCurrentOpenInvoice em listCardSummaries (tela do cartão)', () => {
  it('true só na fatura atual em aberto que já existe; false sem compras e no dia do fechamento', async () => {
    const { id: cardId } = await createStandardCard();
    const summary = async (day: ISODate) => (await listCardSummaries(db, day, { cardId }))[0]!;

    // cartão sem compras: a fatura atual é só a janela calculada, ainda não existe no banco
    const empty = await summary(TODAY);
    expect(empty.currentInvoice.id).toBeNull();
    expect(empty.isCurrentOpenInvoice).toBe(false);

    const { invoiceId } = await createCardPurchase(ctx, {
      cardId,
      date: TODAY,
      amount: 10_000,
      installments: 1,
      description: 'Compra à vista',
      categoryId: mercado,
      beneficiaryUserId: null,
      notes: null,
    });
    // em aberto até a véspera do fechamento, igual ao detalhe da fatura
    const { closingDate } = (await summary(TODAY)).currentInvoice;
    for (const day of [TODAY, addDays(closingDate, -1)]) {
      const open = await summary(day);
      expect(open.currentInvoice.id).toBe(invoiceId);
      expect(open.isCurrentOpenInvoice).toBe(true);
      expect((await getInvoiceDetail(db, invoiceId, day))!.isCurrentOpenInvoice).toBe(true);
    }

    // no dia do fechamento a atual passa a ser a próxima, que ainda não existe
    const closed = await summary(closingDate);
    expect(closed.currentInvoice.id).toBeNull();
    expect(closed.isCurrentOpenInvoice).toBe(false);
    expect((await getInvoiceDetail(db, invoiceId, closingDate))!.isCurrentOpenInvoice).toBe(false);
  });
});
