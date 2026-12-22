import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, addMonths, compareDates, type ISODate } from '../dates';
import { ruleInvoice, type CardTerms } from './invoices';
import {
  checkInvoicePurchaseDate,
  fallsInInvoice,
  isCurrentOpenInvoice,
  MAX_WINDOW_DAYS,
  previousClosingDate,
  purchaseWindow,
} from './current-invoice';

const card = (closingDay: number, dueDay: number): CardTerms => ({
  kind: 'CARD',
  closingDay,
  dueDay,
  closeBeforeDays: null,
  firstDueDays: null,
});
const nubank = card(3, 10);
const rule = { closingDay: 3, dueDay: 10 };
const win = (ref: ISODate) => ({ ...ruleInvoice(ref, rule), totalCents: 0, paidCents: 0 });
const FAR = '2000-01-01';

describe('isCurrentOpenInvoice (D99)', () => {
  it('a atual é a que recebe a compra de hoje; a fechada e a futura não', () => {
    const today = '2026-12-04';
    expect(isCurrentOpenInvoice(nubank, win('2027-01-01'), [], today)).toBe(true);
    expect(isCurrentOpenInvoice(nubank, win('2026-12-01'), [], today)).toBe(false); // fechou em 03/12
    expect(isCurrentOpenInvoice(nubank, win('2027-02-01'), [], today)).toBe(false); // futura, também "Aberta"
  });

  it('no dia do fechamento a fatura já não é a atual (a compra de hoje vai para a próxima)', () => {
    expect(isCurrentOpenInvoice(nubank, win('2027-01-01'), [], '2027-01-03')).toBe(false);
    expect(isCurrentOpenInvoice(nubank, win('2027-02-01'), [], '2027-01-03')).toBe(true);
    expect(isCurrentOpenInvoice(nubank, win('2027-01-01'), [], '2027-01-02')).toBe(true);
  });

  it('respeita as datas reais da fatura materializada (fechamento editado)', () => {
    const jan = { ...win('2027-01-01'), closingDate: '2027-01-05' };
    expect(isCurrentOpenInvoice(nubank, jan, [jan], '2027-01-04')).toBe(true);
    expect(isCurrentOpenInvoice(nubank, jan, [jan], '2027-01-05')).toBe(false);
  });

  it('crediário sem ciclo ativo: nenhuma fatura é a atual (a compra abriria um ciclo novo)', () => {
    const store: CardTerms = {
      kind: 'STORE_CREDIT',
      closingDay: null,
      dueDay: 11,
      closeBeforeDays: 7,
      firstDueDays: 40,
    };
    const jan = {
      referenceMonth: '2027-01-01',
      closingDate: '2027-01-04',
      dueDate: '2027-01-11',
      totalCents: 0,
      paidCents: 0,
    };
    expect(isCurrentOpenInvoice(store, jan, [], '2026-12-20')).toBe(false);
  });

  it('crediário com ciclo ativo: a fatura aberta do ciclo é a atual', () => {
    const store: CardTerms = {
      kind: 'STORE_CREDIT',
      closingDay: null,
      dueDay: 11,
      closeBeforeDays: 7,
      firstDueDays: 40,
    };
    const jan = {
      referenceMonth: '2027-01-01',
      closingDate: '2027-01-04',
      dueDate: '2027-01-11',
      totalCents: 10_000,
      paidCents: 0,
    };
    expect(isCurrentOpenInvoice(store, jan, [jan], '2026-12-20')).toBe(true);
    expect(isCurrentOpenInvoice(store, jan, [jan], '2027-01-04')).toBe(false);
  });

  it('rejeita cartão arquivado mesmo quando a fatura ainda está aberta', () => {
    expect(
      isCurrentOpenInvoice({ ...nubank, archivedAt: new Date() }, win('2027-01-01'), [], '2026-12-04'),
    ).toBe(false);
  });
});

describe('purchaseWindow (D99)', () => {
  it('cartão: do fechamento anterior até a véspera do fechamento', () => {
    expect(purchaseWindow(nubank, win('2027-01-01'), [], FAR)).toEqual({
      from: '2026-12-03',
      to: '2027-01-02',
    });
  });

  it('fechamentos editados mudam as bordas', () => {
    const dec = { ...win('2026-12-01'), closingDate: '2026-12-01' };
    const jan = { ...win('2027-01-01'), closingDate: '2027-01-05' };
    expect(purchaseWindow(nubank, jan, [dec, jan], FAR)).toEqual({ from: '2026-12-01', to: '2027-01-04' });
  });

  it('não passa do início do controle da conta', () => {
    expect(purchaseWindow(nubank, win('2027-01-01'), [], '2026-12-10')).toEqual({
      from: '2026-12-10',
      to: '2027-01-02',
    });
    expect(purchaseWindow(nubank, win('2027-01-01'), [], '2027-01-03')).toBeNull();
  });

  it('crediário: a 1ª fatura do ciclo recebe datas para trás até o limite de dias', () => {
    const store: CardTerms = {
      kind: 'STORE_CREDIT',
      closingDay: null,
      dueDay: 11,
      closeBeforeDays: 7,
      firstDueDays: 40,
    };
    const jan = {
      referenceMonth: '2027-01-01',
      closingDate: '2027-01-04',
      dueDate: '2027-01-11',
      totalCents: 10_000,
      paidCents: 0,
    };
    const w = purchaseWindow(store, jan, [jan], FAR)!;
    expect(w.to).toBe('2027-01-03');
    expect(w.from).toBe(addDays('2027-01-03', -MAX_WINDOW_DAYS));
  });

  it('crediário com prazo longo (90 dias): hoje continua dentro da janela da 1ª fatura', () => {
    const longStore: CardTerms = {
      kind: 'STORE_CREDIT',
      closingDay: null,
      dueDay: 4,
      closeBeforeDays: 7,
      firstDueDays: 90,
    };
    const buyDay = '2026-12-04';
    const dueDate = addDays(buyDay, 90);
    const closingDate = addDays(dueDate, -7);
    const inv = {
      referenceMonth: `${dueDate.slice(0, 7)}-01`,
      closingDate,
      dueDate,
      totalCents: 10_000,
      paidCents: 0,
    };
    const w = purchaseWindow(longStore, inv, [inv], FAR)!;
    expect(checkInvoicePurchaseDate(buyDay, w)).toBeNull();
  });

  it('propriedade: toda data da janela cai na fatura; a véspera do início e o fechamento não', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: 0, max: 36 }),
        (closingDay, dueDay, k) => {
          fc.pre(closingDay !== dueDay);
          const c = card(closingDay, dueDay);
          const r = { closingDay, dueDay };
          const target = { ...ruleInvoice(addMonths('2026-01-01', k), r), totalCents: 0, paidCents: 0 };
          const w = purchaseWindow(c, target, [], FAR);
          expect(w).not.toBeNull();
          for (let d = w!.from; compareDates(d, w!.to) <= 0; d = addDays(d, 1)) {
            expect(fallsInInvoice(c, d, target, [])).toBe(true);
          }
          expect(fallsInInvoice(c, addDays(w!.from, -1), target, [])).toBe(false);
          expect(fallsInInvoice(c, target.closingDate, target, [])).toBe(false);
        },
      ),
    );
  });
});

describe('checkInvoicePurchaseDate (D99)', () => {
  const w = { from: '2026-12-03', to: '2027-01-02' };
  it('aceita as bordas e recusa fora delas', () => {
    expect(checkInvoicePurchaseDate('2026-12-03', w)).toBeNull();
    expect(checkInvoicePurchaseDate('2027-01-02', w)).toBeNull();
    expect(checkInvoicePurchaseDate('2026-12-02', w)).toBe(
      'Esta data não cai nesta fatura: escolha um dia de 03/12/2026 a 02/01/2027.',
    );
    expect(checkInvoicePurchaseDate('2027-01-03', w)).not.toBeNull();
  });
});

describe('previousClosingDate (régua do ciclo)', () => {
  const store: CardTerms = {
    kind: 'STORE_CREDIT',
    closingDay: null,
    dueDay: 11,
    closeBeforeDays: 7,
    firstDueDays: 40,
  };

  it('cartão no caso normal: devolve o fechamento da fatura gravada do mês anterior', () => {
    const dec = win('2026-12-01');
    const jan = win('2027-01-01');
    expect(previousClosingDate(nubank, jan, [dec, jan])).toBe('2026-12-03');
  });

  it('cartão com o mês anterior sem fatura gravada (buraco ou 1ª fatura): usa a regra do cartão', () => {
    const oct = { ...win('2026-10-01'), closingDate: '2026-10-01' };
    const jan = win('2027-01-01');
    // 1ª fatura do cartão
    expect(previousClosingDate(nubank, jan, [jan])).toBe('2026-12-03');
    // Mês anterior sem compra (mesmo havendo fatura gravada meses antes, não pega a "linha anterior")
    expect(previousClosingDate(nubank, jan, [oct, jan])).toBe('2026-12-03');
  });

  it('cartão com a fatura anterior gravada e datas editadas: prevalece a data editada', () => {
    const dec = { ...win('2026-12-01'), closingDate: '2026-12-06' };
    const jan = win('2027-01-01');
    expect(previousClosingDate(nubank, jan, [dec, jan])).toBe('2026-12-06');
  });

  it('crediário na 2ª fatura do ciclo devolve o fechamento da 1ª; na 1ª devolve null', () => {
    const jan = {
      referenceMonth: '2027-01-01',
      closingDate: '2027-01-04',
      dueDate: '2027-01-11',
      totalCents: 10_000,
      paidCents: 0,
    };
    const feb = {
      referenceMonth: '2027-02-01',
      closingDate: '2027-02-04',
      dueDate: '2027-02-11',
      totalCents: 10_000,
      paidCents: 0,
    };
    const oldCycle = {
      referenceMonth: '2026-11-01',
      closingDate: '2026-11-04',
      dueDate: '2026-11-11',
      totalCents: 10_000,
      paidCents: 10_000,
    };
    expect(previousClosingDate(store, jan, [jan, feb])).toBeNull();
    expect(previousClosingDate(store, jan, [oldCycle, jan, feb])).toBeNull();
    expect(previousClosingDate(store, feb, [jan, feb])).toBe('2027-01-04');
  });

  it('propriedade (cartão): previousClosingDate === purchaseWindow(...).from (regra e data editada)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: 0, max: 36 }),
        fc.integer({ min: -5, max: 5 }),
        fc.boolean(),
        (closingDay, dueDay, k, shift, materializePrev) => {
          fc.pre(closingDay !== dueDay);
          const c = card(closingDay, dueDay);
          const r = { closingDay, dueDay };
          const ref = addMonths('2026-01-01', k);
          const target = { ...ruleInvoice(ref, r), totalCents: 0, paidCents: 0 };
          let invoices: (ReturnType<typeof ruleInvoice> & { totalCents: number; paidCents: number })[] = [];
          if (materializePrev) {
            const prevRule = ruleInvoice(addMonths(ref, -1), r);
            const prevPrevRule = ruleInvoice(addMonths(ref, -2), r);
            const editedClosing = addDays(prevRule.closingDate, shift);
            fc.pre(
              compareDates(editedClosing, prevPrevRule.closingDate) > 0 &&
                compareDates(editedClosing, target.closingDate) < 0,
            );
            invoices = [{ ...prevRule, closingDate: editedClosing, totalCents: 0, paidCents: 0 }, target];
          }
          const w = purchaseWindow(c, target, invoices, FAR);
          expect(w).not.toBeNull();
          expect(previousClosingDate(c, target, invoices)).toBe(w!.from);
        },
      ),
    );
  });
});
