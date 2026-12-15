/**
 * Adiantamento de fatura em aberto (D98), contra Postgres real (PGlite) e sem datas fixas:
 *  - adiantamento parcial e total sem contagem dupla em saldo, limite, Home, Previsto, Projeção e relatórios;
 *  - status da fatura no banco permanece OPEN (paid_at = null) antes do fechamento e ressincroniza em novas compras;
 *  - desfazer adiantamento remove também eventual aporte automático vinculado (funding_for_transaction_id);
 *  - guardas de servidor (fatura futura, valor > restante, data futura / >= fechamento / < início, cartão arquivado);
 *  - crediário (STORE_CREDIT) e conciliação OFX bancária sem duplicidade.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyDB } from '@/db/client';
import { getAccountBalance } from '@/db/queries/balance';
import { getInvoiceDetail, listCardSummaries } from '@/db/queries/cards';
import { cashForecast } from '@/db/queries/cash-forecast';
import { cashSummary, grossSpend, monthlySpend, projection, total } from '@/db/queries/reports';
import { seed, seedConfigFromEnv } from '@/db/seed';
import {
  addDays,
  addMonths,
  dateInMonth,
  monthEnd,
  monthStart,
  today as getToday,
  type ISODate,
} from '@/domain/dates';
import { acceptAllAccountSuggestions, importAccountStatement } from '@/server/account-imports';
import { createCardPurchase, deleteCardPurchase, updateCardPurchase } from '@/server/card-purchases';
import { createCard, updateInvoiceDates } from '@/server/cards';
import type { ServiceCtx } from '@/server/context';
import { payInvoice, refundPurchase, removeInvoicePayment } from '@/server/invoice-ops';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

const TODAY = getToday();
const OPENING = addDays(TODAY, -45);
const CURRENT_MONTH = monthStart(TODAY);
const NEXT_MONTH = addMonths(CURRENT_MONTH, 1);

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let accountId: string;
let mercado: string;

const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;
const at = (d: ISODate): ServiceCtx => ({ ...ctx, today: d });
const balance = (asOf: ISODate = TODAY) => getAccountBalance(db, accountId, asOf);

/** Cartão com closingDay=1, dueDay=8: em qualquer dia do mês (1..31), a fatura atual aberta fecha no dia 1 do mês seguinte e vence no dia 8. */
async function createCrossMonthCard(name = 'Nubank') {
  return createCard(ctx, {
    name,
    issuer: 'Nubank',
    last4: '1234',
    isAdditional: false,
    holderName: null,
    limitTotal: 500_000,
    closingDay: 1,
    dueDay: 8,
  });
}

function makeAccountOfx(date: ISODate, amountCents: number, memo: string, fitid: string): Buffer {
  const ymd = date.replaceAll('-', '');
  const val = (-amountCents / 100).toFixed(2);
  const ofx = [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    '<OFX>',
    '<BANKMSGSRSV1><STMTTRNRS><STMTRS>',
    '<CURDEF>BRL',
    '<BANKACCTFROM><BANKID>0260<ACCTID>123456<ACCTTYPE>CHECKING</BANKACCTFROM>',
    '<BANKTRANLIST>',
    `<DTSTART>${ymd}000000[-3:BRT]`,
    `<DTEND>${ymd}235959[-3:BRT]`,
    '<STMTTRN>',
    '<TRNTYPE>DEBIT',
    `<DTPOSTED>${ymd}120000[-3:BRT]`,
    `<TRNAMT>${val}`,
    `<FITID>${fitid}`,
    `<MEMO>${memo}`,
    '</STMTTRN>',
    '</BANKTRANLIST>',
    '</STMTRS></STMTTRNRS></BANKMSGSRSV1>',
    '</OFX>',
  ].join('\n');
  return Buffer.from(ofx, 'utf8');
}

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Eduardo',
      SEED_USER1_EMAIL: 'eduardo@example.com',
      SEED_USER1_PASSWORD: 'senha-do-eduardo',
      SEED_USER2_NAME: 'Viviane',
      SEED_USER2_EMAIL: 'viviane@example.com',
      SEED_USER2_PASSWORD: 'senha-da-viviane',
      SEED_OPENING_BALANCE: '500,00',
      SEED_OPENING_BALANCE_DATE: OPENING,
    }),
  );
  accountId = (await q<{ id: string }>(`select id from bank_accounts`))[0]!.id;
  mercado = (await q<{ id: string }>(`select id from categories where name = 'Mercado'`))[0]!.id;
  const eduardo = (await q<{ id: string }>(`select id from users where name = 'Eduardo'`))[0]!.id;
  ctx = { db, userId: eduardo, householdId: TEST_HOUSEHOLD_ID, today: TODAY };
});

describe('adiantamento de fatura (D98): fórmulas canônicas sem contagem dupla', () => {
  it('parcial e total: saldo, limite, Home, Previsto, Projeção e relatórios fecham sem duplicidade', async () => {
    const { id: cardId } = await createCrossMonthCard();
    const { invoiceId: currentInvId } = await createCardPurchase(ctx, {
      cardId,
      amount: 30_000,
      installments: 3,
      description: 'Compra 3x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });

    const invs = await q<{ id: string; ref: string; closing: string }>(
      `select id, reference_month::text as ref, closing_date::text as closing
       from invoices where credit_card_id = $1 order by reference_month`,
      [cardId],
    );
    expect(invs).toHaveLength(3);
    expect(invs[0]!.id).toBe(currentInvId);
    expect(invs[0]!.ref).toBe(NEXT_MONTH);

    // Somente a fatura atual é isCurrentOpenInvoice; a futura (2ª parcela) não é
    const d0 = (await getInvoiceDetail(db, currentInvId, TODAY))!;
    const dFuture = (await getInvoiceDetail(db, invs[1]!.id, TODAY))!;
    expect(d0.isCurrentOpenInvoice).toBe(true);
    expect(dFuture.isCurrentOpenInvoice).toBe(false);

    // Baseline antes de qualquer adiantamento
    const baseSummary = (await cashSummary(db, CURRENT_MONTH, TODAY))!;
    const baseProj = await projection(db, TODAY, NEXT_MONTH);
    const baseForecast = (await cashForecast(db, TODAY, CURRENT_MONTH, monthEnd(NEXT_MONTH)))!;
    const baseGross = total(await grossSpend(db, CURRENT_MONTH, monthEnd(NEXT_MONTH), 'month'));
    const baseMonthly = total(await monthlySpend(db, CURRENT_MONTH, monthEnd(NEXT_MONTH), 'month'));
    const baseNextMonthEndBalance = baseProj[0]!.estimatedBalanceCents;
    expect(baseForecast.days.at(-1)!.closingCents).toBe(baseNextMonthEndBalance);

    // 1) Adiantamento parcial de R$ 40,00 (4.000 centavos)
    await payInvoice(ctx, currentInvId, { amount: 4_000, date: TODAY, paymentMethod: 'PIX' });

    expect(await balance()).toBe(50_000 - 4_000);
    const [s1] = await listCardSummaries(db, TODAY, { cardId });
    expect(s1!.availableCents).toBe(500_000 - 30_000 + 4_000);

    const d1 = (await getInvoiceDetail(db, currentInvId, TODAY))!;
    expect(d1.summary).toMatchObject({
      totalCents: 10_000,
      paidCents: 4_000,
      remainingCents: 6_000,
      state: 'OPEN',
    });
    expect(d1.payments).toHaveLength(1);
    expect(d1.payments[0]!.isAdvance).toBe(true);

    const [txRow] = await q<{ description: string }>(`select description from transactions where id = $1`, [
      d1.payments[0]!.id,
    ]);
    expect(txRow!.description).toContain('Adiantamento fatura Nubank');

    // Relatórios de gasto (Bruto e Mensal) não duplicam com INVOICE_PAYMENT
    expect(total(await grossSpend(db, CURRENT_MONTH, monthEnd(NEXT_MONTH), 'month'))).toBe(baseGross);
    expect(total(await monthlySpend(db, CURRENT_MONTH, monthEnd(NEXT_MONTH), 'month'))).toBe(baseMonthly);

    // Home, Projeção e Previsto: saiu 40,00 hoje e abateu 40,00 na fatura do mês seguinte → saldo final idêntico!
    const sum1 = (await cashSummary(db, CURRENT_MONTH, TODAY))!;
    expect(sum1.outPaidCents).toBe(baseSummary.outPaidCents + 4_000);
    expect(sum1.endOfMonthCents).toBe(baseSummary.endOfMonthCents - 4_000);
    const proj1 = await projection(db, TODAY, NEXT_MONTH);
    expect(proj1[0]!.invoicesCents).toBe(baseProj[0]!.invoicesCents - 4_000);
    expect(proj1[0]!.estimatedBalanceCents).toBe(baseNextMonthEndBalance);
    const fc1 = (await cashForecast(db, TODAY, CURRENT_MONTH, monthEnd(NEXT_MONTH)))!;
    expect(fc1.days.at(-1)!.closingCents).toBe(baseNextMonthEndBalance);

    // 2) Adiantamento do restante (R$ 60,00 → 100%)
    await payInvoice(ctx, currentInvId, { amount: 6_000, date: TODAY, paymentMethod: 'PIX' });

    expect(await balance()).toBe(50_000 - 10_000);
    const [s2] = await listCardSummaries(db, TODAY, { cardId });
    expect(s2!.availableCents).toBe(500_000 - 30_000 + 10_000);

    // Bug 1 corrigido: status no banco continua OPEN e paid_at = null enquanto a fatura está aberta
    const [invRow] = await q<{ status: string; paid_at: string | null }>(
      `select status::text, paid_at::text from invoices where id = $1`,
      [currentInvId],
    );
    expect(invRow).toEqual({ status: 'OPEN', paid_at: null });

    const proj2 = await projection(db, TODAY, NEXT_MONTH);
    expect(proj2[0]!.invoicesCents).toBe(0);
    expect(proj2[0]!.estimatedBalanceCents).toBe(baseNextMonthEndBalance);
    const fc2 = (await cashForecast(db, TODAY, CURRENT_MONTH, monthEnd(NEXT_MONTH)))!;
    expect(fc2.days.at(-1)!.closingCents).toBe(baseNextMonthEndBalance);
  });

  it('nova compra, edição e exclusão após adiantar 100% mantêm status consistente até o fechamento', async () => {
    const { id: cardId } = await createCrossMonthCard();
    const { invoiceId } = await createCardPurchase(ctx, {
      cardId,
      amount: 10_000,
      installments: 1,
      description: 'Compra 1',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    await payInvoice(ctx, invoiceId, { amount: 10_000, date: TODAY, paymentMethod: 'PIX' });

    // Nova compra na mesma fatura aberta reabre o restante
    const { planId: plan2 } = await createCardPurchase(ctx, {
      cardId,
      amount: 2_500,
      installments: 1,
      description: 'Compra 2',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const dAfterNew = (await getInvoiceDetail(db, invoiceId, TODAY))!;
    expect(dAfterNew.summary).toMatchObject({
      totalCents: 12_500,
      paidCents: 10_000,
      remainingCents: 2_500,
      state: 'OPEN',
    });

    // Editar valor e excluir compra também mantêm status OPEN antes do fechamento
    await updateCardPurchase(ctx, plan2, {
      description: 'Compra 2 editada',
      categoryId: mercado,
      beneficiaryUserId: null,
      notes: null,
      amount: 3_000,
    });
    expect((await getInvoiceDetail(db, invoiceId, TODAY))!.summary.remainingCents).toBe(3_000);

    await deleteCardPurchase(ctx, plan2);
    expect((await getInvoiceDetail(db, invoiceId, TODAY))!.summary.remainingCents).toBe(0);

    // Nova compra para pagar após fechamento e validar transição para PAID + distinção isAdvance
    await createCardPurchase(ctx, {
      cardId,
      amount: 2_000,
      installments: 1,
      description: 'Compra 3',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const closingDate = dAfterNew.summary.closingDate;
    await payInvoice(at(closingDate), invoiceId, {
      amount: 2_000,
      date: closingDate,
      paymentMethod: 'PIX',
    });

    const [closedRow] = await q<{ status: string; paid_at: string | null }>(
      `select status::text, paid_at::text from invoices where id = $1`,
      [invoiceId],
    );
    expect(closedRow).toEqual({ status: 'PAID', paid_at: closingDate });

    const dClosed = (await getInvoiceDetail(db, invoiceId, closingDate))!;
    expect(dClosed.isCurrentOpenInvoice).toBe(false);
    expect(dClosed.payments.map((p) => p.isAdvance)).toEqual([true, false]);
  });
});

describe('desfazer adiantamento (Bug 2: sem aporte órfão)', () => {
  it('desfaz adiantamento sem aporte e restaura saldo, limite, restante e Previsto', async () => {
    const { id: cardId } = await createCrossMonthCard();
    const { invoiceId } = await createCardPurchase(ctx, {
      cardId,
      amount: 10_000,
      installments: 1,
      description: 'Mercado',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const baseFc = (await cashForecast(db, TODAY, CURRENT_MONTH, monthEnd(NEXT_MONTH)))!;

    const { transactionId } = await payInvoice(ctx, invoiceId, {
      amount: 4_000,
      date: TODAY,
      paymentMethod: 'PIX',
    });
    expect(await balance()).toBe(46_000);

    await removeInvoicePayment(ctx, transactionId);

    expect(await balance()).toBe(50_000);
    const [s] = await listCardSummaries(db, TODAY, { cardId });
    expect(s!.availableCents).toBe(490_000);
    const d = (await getInvoiceDetail(db, invoiceId, TODAY))!;
    expect(d.summary).toMatchObject({ paidCents: 0, remainingCents: 10_000, state: 'OPEN' });
    const afterFc = (await cashForecast(db, TODAY, CURRENT_MONTH, monthEnd(NEXT_MONTH)))!;
    expect(afterFc.days.at(-1)!.closingCents).toBe(baseFc.days.at(-1)!.closingCents);
  });

  it('desfaz adiantamento COM aporte automático removendo também o aporte vinculado (zero inflação de saldo)', async () => {
    const { id: cardId } = await createCrossMonthCard();
    const { invoiceId } = await createCardPurchase(ctx, {
      cardId,
      amount: 90_000,
      installments: 1,
      description: 'Compra maior que saldo',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    expect(await balance()).toBe(50_000);

    // Sem aporte falha; com aporte de R$ 400,00 (40.000 centavos) registra pagamento + aporte
    await expect(
      payInvoice(ctx, invoiceId, { amount: 90_000, date: TODAY, paymentMethod: 'PIX' }),
    ).rejects.toThrow('faltam');

    const { transactionId } = await payInvoice(ctx, invoiceId, {
      amount: 90_000,
      date: TODAY,
      paymentMethod: 'PIX',
      fundingAmount: 40_000,
      fundingNote: 'Reserva de emergência',
    });
    expect(await balance()).toBe(0);
    const activeFundingsBefore = await q<{ id: string }>(
      `select id from transactions where funding_for_transaction_id = $1 and deleted_at is null`,
      [transactionId],
    );
    expect(activeFundingsBefore).toHaveLength(1);

    // Desfazer pagamento deve fazer soft-delete do pagamento E do aporte vinculado
    await removeInvoicePayment(ctx, transactionId);

    expect(await balance()).toBe(50_000); // volta exatamente aos R$ 500,00 iniciais (nunca R$ 900,00!)
    const activeFundingsAfter = await q<{ id: string }>(
      `select id from transactions where funding_for_transaction_id = $1 and deleted_at is null`,
      [transactionId],
    );
    expect(activeFundingsAfter).toHaveLength(0);

    const deletedAudits = await q<{ entity_id: string }>(
      `select entity_id from audit_log where entity = 'transactions' and action = 'DELETE'`,
    );
    expect(deletedAudits.map((r) => r.entity_id).sort()).toEqual(
      [transactionId, activeFundingsBefore[0]!.id].sort(),
    );

    const [s] = await listCardSummaries(db, TODAY, { cardId });
    expect(s!.availableCents).toBe(500_000 - 90_000);
    const d = (await getInvoiceDetail(db, invoiceId, TODAY))!;
    expect(d.summary).toMatchObject({ paidCents: 0, remainingCents: 90_000, state: 'OPEN' });
  });
});

describe('guardas de servidor em payInvoice para adiantamento (D98)', () => {
  it('recusa fatura futura, valor > restante, data futura, data >= fechamento, < início e cartão arquivado', async () => {
    const { id: cardId } = await createCrossMonthCard();
    const { invoiceId: currentId } = await createCardPurchase(ctx, {
      cardId,
      amount: 20_000,
      installments: 2,
      description: 'Parcelada 2x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const invs = await q<{ id: string; closing: string }>(
      `select id, closing_date::text as closing from invoices where credit_card_id = $1 order by reference_month`,
      [cardId],
    );
    const futureId = invs[1]!.id;
    const closingDate = invs[0]!.closing;

    // Fatura futura aberta → bloqueada
    await expect(
      payInvoice(ctx, futureId, { amount: 5_000, date: TODAY, paymentMethod: 'PIX' }),
    ).rejects.toThrow('fatura atual em aberto');

    // Valor acima de remainingCents (10.000) → bloqueado
    await expect(
      payInvoice(ctx, currentId, { amount: 10_001, date: TODAY, paymentMethod: 'PIX' }),
    ).rejects.toThrow('não pode passar');

    // Data futura (> TODAY) → bloqueada
    await expect(
      payInvoice(ctx, currentId, { amount: 5_000, date: addDays(TODAY, 1), paymentMethod: 'PIX' }),
    ).rejects.toThrow('futuro');

    // Data >= closingDate (com today < closingDate) → bloqueada
    await expect(
      payInvoice(ctx, currentId, { amount: 5_000, date: closingDate, paymentMethod: 'PIX' }),
    ).rejects.toThrow('futuro');

    // Data anterior ao início do controle → bloqueada
    await expect(
      payInvoice(ctx, currentId, { amount: 5_000, date: addDays(OPENING, -1), paymentMethod: 'PIX' }),
    ).rejects.toThrow('início do controle');

    // Após adiantar 100%, novo adiantamento é bloqueado (remainingCents === 0)
    await payInvoice(ctx, currentId, { amount: 10_000, date: TODAY, paymentMethod: 'PIX' });
    await expect(
      payInvoice(ctx, currentId, { amount: 100, date: TODAY, paymentMethod: 'PIX' }),
    ).rejects.toThrow('não tem saldo restante');

    // Cartão arquivado com fatura aberta → bloqueado
    await createCardPurchase(ctx, {
      cardId,
      amount: 3_000,
      installments: 1,
      description: 'Extra',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    await q(`update credit_cards set archived_at = now() where id = $1`, [cardId]);
    await expect(
      payInvoice(ctx, currentId, { amount: 1_000, date: TODAY, paymentMethod: 'PIX' }),
    ).rejects.toThrow('arquivado');
  });
});

describe('crediário (STORE_CREDIT) e conciliação OFX com adiantamento', () => {
  it('crediário: adiantar 100% fatura aberta mantém OPEN, permite alterar vencimento e bloqueia fatura futura', async () => {
    const { id: scId } = await createCard(ctx, {
      name: 'Shopee Parcelado',
      kind: 'STORE_CREDIT',
      issuer: null,
      last4: null,
      isAdditional: false,
      holderName: null,
      limitTotal: 100_000,
      firstDueDays: 35,
      closeBeforeDays: 7,
    });
    const { invoiceId: firstId } = await createCardPurchase(ctx, {
      cardId: scId,
      amount: 12_000,
      installments: 2,
      description: 'Pedido 2x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const invs = await q<{ id: string; due: string; closing: string }>(
      `select id, due_date::text as due, closing_date::text as closing
       from invoices where credit_card_id = $1 order by reference_month`,
      [scId],
    );
    expect(invs).toHaveLength(2);
    expect((await getInvoiceDetail(db, firstId, TODAY))!.isCurrentOpenInvoice).toBe(true);
    expect((await getInvoiceDetail(db, invs[1]!.id, TODAY))!.isCurrentOpenInvoice).toBe(false);

    // Fatura futura do crediário não pode ser adiantada
    await expect(
      payInvoice(ctx, invs[1]!.id, { amount: 3_000, date: TODAY, paymentMethod: 'PIX' }),
    ).rejects.toThrow('fatura atual em aberto');

    // Adiantar 100% a fatura atual do crediário mantém OPEN no banco
    await payInvoice(ctx, firstId, { amount: 6_000, date: TODAY, paymentMethod: 'PIX' });
    const [row] = await q<{ status: string; paid_at: string | null }>(
      `select status::text, paid_at::text from invoices where id = $1`,
      [firstId],
    );
    expect(row).toEqual({ status: 'OPEN', paid_at: null });

    // changeStoreCreditDueDay (applyToNext: true) continua permitido porque a fatura ainda está aberta!
    const currentDue = invs[0]!.due;
    const dueDay = Number(currentDue.slice(8));
    const shiftedDue = dueDay >= 20 ? addDays(currentDue, -1) : addDays(currentDue, 1);
    const shiftedClosing = addDays(shiftedDue, -7);
    await expect(
      updateInvoiceDates(ctx, firstId, {
        closingDate: shiftedClosing,
        dueDate: shiftedDue,
        applyToNext: true,
      }),
    ).resolves.toMatchObject({ moved: expect.any(Array) });

    // Após virar a data de fechamento (mesmo sem nada ter gravado status='PAID' no banco),
    // a fatura 100% adiantada é derivada como PAID e não pode mais ter o vencimento alterado.
    const afterClosing = addDays(shiftedClosing, 1);
    const [stillOpenInDb] = await q<{ status: string }>(`select status::text from invoices where id = $1`, [
      firstId,
    ]);
    expect(stillOpenInDb!.status).toBe('OPEN');
    await expect(
      updateInvoiceDates(at(afterClosing), firstId, {
        closingDate: shiftedClosing,
        dueDate: currentDue,
        applyToNext: true,
      }),
    ).rejects.toThrow('Esta fatura já foi paga');
  });

  it('crediário: fatura fechada zerada/credora (totalCents <= 0 por estorno) continua permitindo alterar o vencimento', async () => {
    const { id: scId } = await createCard(ctx, {
      name: 'Shopee Estorno',
      kind: 'STORE_CREDIT',
      issuer: null,
      last4: null,
      isAdditional: false,
      holderName: null,
      limitTotal: 100_000,
      firstDueDays: 35,
      closeBeforeDays: 7,
    });
    const { planId, invoiceId: firstId } = await createCardPurchase(ctx, {
      cardId: scId,
      amount: 12_000,
      installments: 2,
      description: 'Pedido estornado 2x',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    // Estorno na 1ª fatura maior que a parcela (deixa totalCents < 0, fatura credora)
    await refundPurchase(ctx, planId, {
      mode: 'CREDIT_KEEP_INSTALLMENTS',
      amount: 7_000,
      refundDate: TODAY,
      targetInvoiceId: firstId,
      reason: 'Estorno parcial',
    });

    const invs = await q<{ id: string; ref: string; due: string; closing: string }>(
      `select id, reference_month::text as ref, due_date::text as due, closing_date::text as closing
       from invoices where credit_card_id = $1 order by reference_month`,
      [scId],
    );
    const afterClosing = addDays(invs[0]!.closing, 1);
    const currentDue = invs[0]!.due;
    const dueDay = Number(currentDue.slice(8));
    const shiftedDue = dueDay >= 20 ? addDays(currentDue, -1) : addDays(currentDue, 1);
    const newDueDay = Number(shiftedDue.slice(8));

    // Após fechar, a fatura credora (totalCents = -1000 <= 0) continua aceitando mudar o vencimento dela e das próximas
    await expect(
      updateInvoiceDates(at(afterClosing), firstId, {
        closingDate: invs[0]!.closing,
        dueDate: shiftedDue,
        applyToNext: true,
      }),
    ).resolves.toMatchObject({ moved: expect.any(Array) });

    const updated = await q<{ id: string; due: string }>(
      `select id, due_date::text as due from invoices where credit_card_id = $1 order by reference_month`,
      [scId],
    );
    expect(updated[0]!.due).toBe(shiftedDue);
    expect(updated[1]!.due).toBe(dateInMonth(invs[1]!.ref, newDueDay));
  });

  it('importação OFX bancária reconhece o adiantamento já lançado sem duplicar saída', async () => {
    const { id: cardId } = await createCrossMonthCard();
    const { invoiceId } = await createCardPurchase(ctx, {
      cardId,
      amount: 15_000,
      installments: 1,
      description: 'Compra OFX',
      categoryId: mercado,
      date: TODAY,
      beneficiaryUserId: null,
      notes: null,
    });
    const { transactionId } = await payInvoice(ctx, invoiceId, {
      amount: 7_500,
      date: TODAY,
      paymentMethod: 'PIX',
    });

    const ofxBytes = makeAccountOfx(TODAY, 7_500, 'Pagamento de fatura', 'ADV-OFX-001');
    const { batchId, inserted } = await importAccountStatement(ctx, {
      fileName: 'conta-adiantamento.ofx',
      bytes: ofxBytes,
    });
    expect(inserted).toBe(1);

    const [line] = await q<{ suggested: string | null }>(
      `select suggested_transaction_id as suggested from import_lines where batch_id = $1`,
      [batchId],
    );
    expect(line!.suggested).toBe(transactionId);

    expect(await acceptAllAccountSuggestions(ctx, batchId)).toBe(1);
    // Saldo não duplicou: continua exatamente 500,00 - 75,00 = 425,00
    expect(await balance()).toBe(42_500);
  });
});
