import { describe, expect, it } from 'vitest';
import { entryCategory, entryStatus, signedCents, splitCarried } from './entry-view';

const today = '2026-12-10';
type Fields = Parameters<typeof entryStatus>[0];
const row = (over: Partial<Fields>): Fields => ({
  kind: 'EXPENSE',
  status: 'POSTED',
  dueDate: null,
  postedDate: today,
  anticipatesId: null,
  ...over,
});
const pending = (dueDate: string | null, kind: Fields['kind'] = 'EXPENSE') =>
  row({ status: 'PENDING', postedDate: null, dueDate, kind });

describe('entryStatus', () => {
  it.each<[string, Fields, [string, string?][]]>([
    ['pago na data: sem selo', row({}), []],
    [
      'a pagar no futuro',
      pending('2026-12-20'),
      [
        ['A pagar', 'open'],
        ['Vence 20/12', undefined],
      ],
    ],
    [
      'a receber no futuro',
      pending('2026-12-20', 'INCOME'),
      [
        ['A receber', 'open'],
        ['Vence 20/12', undefined],
      ],
    ],
    ['pendente sem vencimento', pending(null), [['A pagar', 'open']]],
    ['vence hoje', pending(today), [['Vence hoje', 'today']]],
    ['conta atrasada', pending('2026-11-10'), [['Atrasada desde 10/11', 'late']]],
    ['receita atrasada', pending('2026-11-10', 'INCOME'), [['Atrasado desde 10/11', 'late']]],
    ['agendado', row({ postedDate: '2026-12-20' }), [['Agendado para 20/12', 'open']]],
    ['cancelado', row({ status: 'CANCELLED' }), [['Cancelado', 'neutral']]],
    [
      'substituída',
      row({ status: 'ANTICIPATED', postedDate: null }),
      [['Substituída pelo pagamento', 'neutral']],
    ],
    ['paga antes', row({ anticipatesId: 'x' }), [['Paga antes do vencimento', 'paid']]],
  ])('%s', (_, e, expected) => {
    expect(entryStatus(e, today).map((p) => [p.text, p.tone])).toEqual(expected);
  });
});

it('signedCents: entrada soma, saída subtrai, também em ajuste e transferência', () => {
  const signed = (kind: Fields['kind']) => signedCents({ kind, amountCents: 500 });
  expect((['INCOME', 'ADJUSTMENT_IN', 'TRANSFER_IN'] as const).map(signed)).toEqual([500, 500, 500]);
  expect(
    (['EXPENSE', 'INVOICE_PAYMENT', 'ANTICIPATION_PAYMENT', 'ADJUSTMENT_OUT', 'TRANSFER_OUT'] as const).map(
      signed,
    ),
  ).toEqual([-500, -500, -500, -500, -500]);
});

it('entryCategory: sem categoria, o tipo do lançamento', () => {
  expect(entryCategory({ kind: 'EXPENSE', categoryName: 'Mercado' })).toBe('Mercado');
  expect(entryCategory({ kind: 'INVOICE_PAYMENT', categoryName: null })).toBe('Pagamento de fatura');
});

it('splitCarried: os de antes do mês vêm à parte, do mais antigo para o mais novo', () => {
  const dates = ['2026-12-05', '2026-12-01', '2026-11-20', '2026-10-03'].map((date) => ({ date }));
  const { carried, inMonth } = splitCarried(dates, '2026-12-01');
  expect(carried.map((e) => e.date)).toEqual(['2026-10-03', '2026-11-20']);
  expect(inMonth.map((e) => e.date)).toEqual(['2026-12-05', '2026-12-01']);
});
