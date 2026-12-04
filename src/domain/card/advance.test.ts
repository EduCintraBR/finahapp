import { describe, expect, it } from 'vitest';
import { addDays, addMonths, monthStart, today as getToday } from '../dates';
import { availableLimit, remainingToPay, ruleInvoice, type CardTerms, type InvoiceWindow } from './invoices';
import { isAdvancePayment, validateAdvancePayment } from './advance';
import { isCurrentOpenInvoice } from './current-invoice';

/** Fatura materializada com o total e o que já foi pago. */
type MaterializedInvoiceTotals = InvoiceWindow & { totalCents: number; paidCents: number };

/** Cria um cartão cuja fatura atual fecha em `today + daysUntilClosing` (sem datas fixas). */
function cardClosingIn(refToday: string, daysUntilClosing: number): CardTerms {
  const closingDate = addDays(refToday, daysUntilClosing);
  const dueDate = addDays(closingDate, 7);
  return {
    kind: 'CARD',
    closingDay: Number(closingDate.slice(8)),
    dueDay: Number(dueDate.slice(8)),
    closeBeforeDays: null,
    firstDueDays: null,
  };
}

function storeCreditTerms(anchorDay: number, closeBeforeDays = 7, firstDueDays = 30): CardTerms {
  return {
    kind: 'STORE_CREDIT',
    closingDay: null,
    dueDay: anchorDay,
    closeBeforeDays,
    firstDueDays,
  };
}

describe('isCurrentOpenInvoice na fatura do adiantamento (D98, regra única em current-invoice)', () => {
  const refToday = getToday();
  const card = cardClosingIn(refToday, 5);
  const closingDate = addDays(refToday, 5);
  const dueDate = addDays(closingDate, 7);
  const currentMonth = monthStart(dueDate);
  const prevMonth = addMonths(currentMonth, -1);
  const nextMonth = addMonths(currentMonth, 1);

  const currentInv: MaterializedInvoiceTotals = {
    referenceMonth: currentMonth,
    closingDate,
    dueDate,
    totalCents: 20_000,
    paidCents: 0,
  };
  const prevInv: MaterializedInvoiceTotals = {
    ...ruleInvoice(prevMonth, { closingDay: card.closingDay!, dueDay: card.dueDay }),
    totalCents: 15_000,
    paidCents: 0,
  };
  const futureInv: MaterializedInvoiceTotals = {
    ...ruleInvoice(nextMonth, { closingDay: card.closingDay!, dueDay: card.dueDay }),
    totalCents: 10_000,
    paidCents: 0,
  };
  const all = [prevInv, currentInv, futureInv];

  it('aceita a fatura atual em aberto (inclusive se já estiver 100% adiantada)', () => {
    expect(isCurrentOpenInvoice(card, currentInv, all, refToday)).toBe(true);
    const paidAll = all.map((i) => (i === currentInv ? { ...i, paidCents: i.totalCents } : i));
    expect(isCurrentOpenInvoice(card, currentInv, paidAll, refToday)).toBe(true);
  });

  it('rejeita no dia exato do fechamento (today === closingDate) e depois dele', () => {
    expect(isCurrentOpenInvoice(card, currentInv, all, closingDate)).toBe(false);
    expect(isCurrentOpenInvoice(card, currentInv, all, addDays(closingDate, 1))).toBe(false);
    expect(isCurrentOpenInvoice(card, currentInv, all, addDays(closingDate, -1))).toBe(true);
  });

  it('rejeita fatura fechada anterior e fatura futura (mesmo futura com closingDate > today)', () => {
    expect(isCurrentOpenInvoice(card, prevInv, all, refToday)).toBe(false);
    expect(isCurrentOpenInvoice(card, futureInv, all, refToday)).toBe(false);
  });

  it('rejeita cartão arquivado', () => {
    expect(isCurrentOpenInvoice({ ...card, archivedAt: new Date() }, currentInv, all, refToday)).toBe(false);
  });

  it('funciona para crediário (STORE_CREDIT) com ciclo ativo, inclusive 100% adiantado', () => {
    const due = addDays(refToday, 12);
    const close = addDays(due, -7);
    const nextDue = addMonths(due, 1);
    const nextClose = addDays(nextDue, -7);
    const sc = storeCreditTerms(Number(due.slice(8)), 7, 30);
    const scCurrent: MaterializedInvoiceTotals = {
      referenceMonth: monthStart(due),
      closingDate: close,
      dueDate: due,
      totalCents: 30_000,
      paidCents: 30_000,
    };
    const scFuture: MaterializedInvoiceTotals = {
      referenceMonth: monthStart(nextDue),
      closingDate: nextClose,
      dueDate: nextDue,
      totalCents: 30_000,
      paidCents: 0,
    };
    expect(isCurrentOpenInvoice(sc, scCurrent, [scCurrent, scFuture], refToday)).toBe(true);
    expect(isCurrentOpenInvoice(sc, scFuture, [scCurrent, scFuture], refToday)).toBe(false);
    expect(isCurrentOpenInvoice(sc, scCurrent, [scCurrent, scFuture], close)).toBe(false);
  });
});

describe('isAdvancePayment (D98)', () => {
  const refToday = getToday();
  const closing = addDays(refToday, 5);

  it('true só quando a data do pagamento é estritamente anterior ao fechamento', () => {
    expect(isAdvancePayment(refToday, closing)).toBe(true);
    expect(isAdvancePayment(addDays(closing, -1), closing)).toBe(true);
    expect(isAdvancePayment(closing, closing)).toBe(false);
    expect(isAdvancePayment(addDays(closing, 1), closing)).toBe(false);
  });
});

describe('validateAdvancePayment (D98)', () => {
  const refToday = getToday();
  const closingDate = addDays(refToday, 5);
  const openingBalanceDate = addDays(refToday, -30);

  const valid = {
    isCurrentOpen: true,
    archived: false,
    amountCents: 5_000,
    remainingCents: 10_000,
    date: refToday,
    today: refToday,
    closingDate,
    openingBalanceDate,
  };

  it('aceita adiantamento parcial, total e em datas válidas dentro da janela', () => {
    expect(validateAdvancePayment(valid)).toBeNull();
    expect(validateAdvancePayment({ ...valid, amountCents: 10_000 })).toBeNull();
    expect(validateAdvancePayment({ ...valid, date: openingBalanceDate })).toBeNull();
    expect(validateAdvancePayment({ ...valid, date: addDays(refToday, -1) })).toBeNull();
  });

  it('recusa cartão arquivado ou fatura que não é a atual em aberto (futura)', () => {
    expect(validateAdvancePayment({ ...valid, archived: true })).toContain('arquivado');
    expect(validateAdvancePayment({ ...valid, isCurrentOpen: false })).toContain('fatura atual em aberto');
  });

  it('recusa valor <= 0, fatura sem saldo restante ou valor acima de remainingCents', () => {
    expect(validateAdvancePayment({ ...valid, remainingCents: 0 })).toContain('não tem saldo restante');
    expect(validateAdvancePayment({ ...valid, amountCents: 0 })).toContain('maior que zero');
    expect(validateAdvancePayment({ ...valid, amountCents: 10_001 })).toContain('não pode passar');
  });

  it('recusa data anterior ao início do controle, data futura ou >= fechamento', () => {
    expect(validateAdvancePayment({ ...valid, date: addDays(openingBalanceDate, -1) })).toContain(
      'início do controle',
    );
    expect(validateAdvancePayment({ ...valid, date: addDays(refToday, 1) })).toContain('futuro');
    expect(validateAdvancePayment({ ...valid, today: addDays(closingDate, 1), date: closingDate })).toContain(
      'anterior ao fechamento',
    );
  });

  it('limite disponível e restante evoluem corretamente em parcial → total → nova compra → estorno', () => {
    const limit = 500_000;
    // compra de 100,00
    expect(remainingToPay(10_000, 0)).toBe(10_000);
    expect(availableLimit(limit, 10_000, 0)).toBe(490_000);
    // adiantamento parcial de 40,00
    expect(remainingToPay(10_000, 4_000)).toBe(6_000);
    expect(availableLimit(limit, 10_000, 4_000)).toBe(494_000);
    // adiantamento do restante (60,00 → 100%)
    expect(remainingToPay(10_000, 10_000)).toBe(0);
    expect(availableLimit(limit, 10_000, 10_000)).toBe(500_000);
    // nova compra de 25,00 na mesma fatura aberta
    expect(remainingToPay(12_500, 10_000)).toBe(2_500);
    expect(availableLimit(limit, 12_500, 10_000)).toBe(497_500);
    // exclusão/estorno posterior gerando pago a mais (100,00 pago, 25,00 total)
    expect(remainingToPay(2_500, 10_000)).toBe(0);
    expect(availableLimit(limit, 2_500, 10_000)).toBe(507_500);
    // adicional sem limite
    expect(availableLimit(null, 2_500, 10_000)).toBeNull();
  });
});
