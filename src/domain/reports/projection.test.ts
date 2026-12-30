import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  accumulate,
  projectedItems,
  projectMonth,
  subscriptionsDueIn,
  type ProjectionTemplate,
} from './projection';

const tpl = (over: Partial<ProjectionTemplate> = {}): ProjectionTemplate => ({
  id: 't',
  direction: 'EXPENSE',
  type: 'FIXED',
  amountCents: 200_000,
  dayOfMonth: 10,
  startMonth: '2026-10-01',
  endMonth: null,
  isActive: true,
  paymentMethod: 'BOLETO',
  card: null,
  ...over,
});
const nubank = { rule: { closingDay: 9, dueDay: 16 }, invoices: [] };

describe('projectMonth (D41)', () => {
  it('receitas previstas − (fixos + recorrentes + faturas + assinaturas)', () => {
    const p = projectMonth({
      month: '2026-12-01',
      today: '2026-10-18',
      templates: [
        tpl({ direction: 'INCOME', amountCents: 800_000 }),
        tpl({ amountCents: 200_000 }), // aluguel
        tpl({ type: 'RECURRING_VARIABLE', amountCents: 25_000 }), // luz
        tpl({ amountCents: 9_999, endMonth: '2026-11-01' }), // encerrado antes de dezembro
        tpl({ amountCents: 5_590, dayOfMonth: 15, paymentMethod: 'CREDIT_CARD', card: nubank }), // assinatura
      ],
      invoicesDueCents: 150_000,
    });
    expect(p).toEqual({
      month: '2026-12-01',
      incomeCents: 800_000,
      templateIncomeCents: 800_000,
      fixedCents: 200_000,
      variableCents: 25_000,
      invoicesCents: 150_000,
      loansCents: 0,
      pendingOutCents: 0,
      scheduledOutCents: 0,
      subscriptionsCents: 5_590, // cobrança de 15/11 cai na fatura que vence em 16/12
      resultCents: 800_000 - (200_000 + 25_000 + 150_000 + 5_590),
    });
  });

  it('parcelas de empréstimo pendentes do mês saem do resultado (D66)', () => {
    const p = projectMonth({
      month: '2026-12-01',
      today: '2026-10-18',
      templates: [tpl({ direction: 'INCOME', amountCents: 800_000 })],
      invoicesDueCents: 0,
      loansDueCents: 120_050,
    });
    expect(p.loansCents).toBe(120_050);
    expect(p.resultCents).toBe(800_000 - 120_050);
  });

  it('lançamentos já registrados com data no mês (agendados) entram na projeção (D67)', () => {
    const p = projectMonth({
      month: '2026-12-01',
      today: '2026-10-18',
      templates: [],
      invoicesDueCents: 0,
      scheduledInCents: 500_000,
      scheduledOutCents: 120_000,
    });
    expect(p.incomeCents).toBe(500_000);
    expect(p.scheduledOutCents).toBe(120_000);
    expect(p.resultCents).toBe(380_000);
  });

  it('D94: receitas e contas avulsas pendentes do mês entram no resultado (antes só no A receber/A pagar)', () => {
    const p = projectMonth({
      month: '2026-12-01',
      today: '2026-11-25',
      templates: [tpl({ direction: 'INCOME', amountCents: 800_000 })],
      invoicesDueCents: 0,
      pendingInCents: 150_000, // um freela a receber em dezembro
      pendingOutCents: 45_090, // IPVA lançado à mão para dezembro
    });
    expect(p.incomeCents).toBe(950_000);
    expect(p.templateIncomeCents).toBe(800_000);
    expect(p.pendingOutCents).toBe(45_090);
    expect(p.resultCents).toBe(950_000 - 45_090);
  });

  it('projectedItems: a lista por trás dos totais (fixo, recorrente, receita), com o dia ajustado ao mês', () => {
    const templates = [
      tpl({ direction: 'INCOME', amountCents: 800_000, dayOfMonth: 5 }),
      tpl({ amountCents: 200_000, dayOfMonth: 10 }), // aluguel
      tpl({ type: 'RECURRING_VARIABLE', amountCents: 25_000, dayOfMonth: 31 }), // luz: dia 31 em novembro vira 30
      tpl({ amountCents: 9_999, endMonth: '2026-10-01' }), // encerrado antes
    ];
    const items = projectedItems(templates, '2026-11-01', '2026-10-18');
    expect(items.map((i) => [i.dueDate, i.direction, i.type, i.amountCents])).toEqual([
      ['2026-11-05', 'INCOME', 'FIXED', 800_000],
      ['2026-11-10', 'EXPENSE', 'FIXED', 200_000],
      ['2026-11-30', 'EXPENSE', 'RECURRING_VARIABLE', 25_000],
    ]);
  });

  it('projectedItems e projectMonth concordam: a soma dos itens é o total da projeção', () => {
    const templates = [
      tpl({ direction: 'INCOME', amountCents: 800_000 }),
      tpl({ amountCents: 200_000 }),
      tpl({ type: 'RECURRING_VARIABLE', amountCents: 25_000 }),
      tpl({ amountCents: 5_590, dayOfMonth: 15, paymentMethod: 'CREDIT_CARD', card: nubank }),
    ];
    const items = projectedItems(templates, '2026-12-01', '2026-10-18');
    const p = projectMonth({ month: '2026-12-01', today: '2026-10-18', templates, invoicesDueCents: 0 });
    const sum = (f: (i: (typeof items)[number]) => boolean) =>
      items.filter(f).reduce((s, i) => s + i.amountCents, 0);
    expect(sum((i) => !i.subscription && i.direction === 'INCOME')).toBe(p.templateIncomeCents);
    expect(sum((i) => !i.subscription && i.direction === 'EXPENSE')).toBe(p.fixedCents + p.variableCents);
    expect(sum((i) => i.subscription)).toBe(p.subscriptionsCents);
    expect(items.find((i) => i.subscription)!.dueDate).toBe('2026-11-15'); // dia da cobrança que cai na fatura de dezembro
  });

  it('template que só começa depois não entra', () => {
    const p = projectMonth({
      month: '2026-11-01',
      today: '2026-10-18',
      templates: [tpl({ startMonth: '2027-01-01' })],
      invoicesDueCents: 0,
    });
    expect(p.resultCents).toBe(0);
  });
});

describe('subscriptionsDueIn (D39)', () => {
  const netflix = tpl({ amountCents: 5_590, dayOfMonth: 15, paymentMethod: 'CREDIT_CARD', card: nubank });
  it('entra no mês em que a fatura da cobrança vence', () => {
    expect(subscriptionsDueIn(netflix, '2026-12-01', '2026-10-18')).toBe(5_590); // cobrança 15/11
    expect(subscriptionsDueIn(netflix, '2027-01-01', '2026-10-18')).toBe(5_590); // cobrança 15/12
  });
  it('cobrança já gerada (data ≤ hoje) não conta de novo', () => {
    expect(subscriptionsDueIn(netflix, '2026-11-01', '2026-10-18')).toBe(0); // 15/10 já virou item da fatura de novembro
  });
  it('cobrança antes do fechamento cai na fatura do mesmo mês', () => {
    const early = tpl({ amountCents: 1000, dayOfMonth: 5, paymentMethod: 'CREDIT_CARD', card: nubank });
    expect(subscriptionsDueIn(early, '2026-11-01', '2026-10-18')).toBe(1000); // 05/11 < fecha 09/11 → vence 16/11
  });
});

describe('accumulate (D40)', () => {
  it('saldo estimado mês a mês', () => {
    expect(accumulate(100_000, [50_000, -30_000, 10_000])).toEqual([150_000, 120_000, 130_000]);
  });
  it('property: o último acumulado = saldo inicial + soma dos resultados', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1e9, max: 1e9 }),
        fc.array(fc.integer({ min: -1e8, max: 1e8 }), { minLength: 1, maxLength: 24 }),
        (s, rs) => {
          expect(accumulate(s, rs).at(-1)).toBe(s + rs.reduce((a, b) => a + b, 0));
        },
      ),
    );
  });
});
