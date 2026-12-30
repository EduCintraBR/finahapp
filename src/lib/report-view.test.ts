import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ADJUSTMENTS_KEY, NO_CATEGORY_KEY } from '@/db/queries/reports';
import {
  bothViewsRows,
  categoryNamer,
  categoryRows,
  evolutionSeries,
  parseReportView,
  shareOf,
} from './report-view';

const nameOf = categoryNamer([
  { id: 'm', name: 'Mercado' },
  { id: 'l', name: 'Lazer' },
]);

it('parseReportView: mensal é o padrão', () => {
  expect(
    [{}, { visao: 'bruto' }, { visao: 'x' }, { visao: ['bruto', 'bruto'] }].map(parseReportView),
  ).toEqual(['mensal', 'bruto', 'mensal', 'mensal']);
});

it('categoryNamer: ajustes, sem categoria e categoria removida', () => {
  expect(['m', ADJUSTMENTS_KEY, NO_CATEGORY_KEY, 'z'].map(nameOf)).toEqual([
    'Mercado',
    'Ajustes de fatura',
    'Sem categoria',
    'Categoria removida',
  ]);
});

it('categoryRows: da maior para a menor, sem as zeradas', () => {
  const totals = new Map([
    ['l', 100],
    ['x', 0],
    ['m', 300],
    [ADJUSTMENTS_KEY, -50],
  ]);
  expect(categoryRows(totals, nameOf).map((r) => [r.name, r.cents])).toEqual([
    ['Mercado', 300],
    ['Lazer', 100],
    ['Ajustes de fatura', -50],
  ]);
});

it('shareOf: inteiro; sem total positivo não há percentual', () => {
  expect([shareOf(1, 3), shareOf(5, 0), shareOf(5, -10)]).toEqual([33, null, null]);
});

describe('bothViewsRows', () => {
  const monthly = new Map([
    ['m', 100],
    ['l', 300],
  ]);
  const gross = new Map([
    ['m', 500],
    ['z', 20],
  ]);

  it('une as duas visões: ordem e percentual são os da visão aberta', () => {
    expect(bothViewsRows('mensal', monthly, gross, nameOf)).toEqual([
      { name: 'Lazer', monthlyCents: 300, grossCents: 0, share: 75 },
      { name: 'Mercado', monthlyCents: 100, grossCents: 500, share: 25 },
      { name: 'Categoria removida', monthlyCents: 0, grossCents: 20, share: 0 },
    ]);
    expect(bothViewsRows('bruto', monthly, gross, nameOf).map((r) => [r.name, r.share])).toEqual([
      ['Mercado', 96],
      ['Categoria removida', 4],
      ['Lazer', 0],
    ]);
  });

  it('cada coluna soma o total da sua visão', () => {
    const totals = fc
      .array(fc.tuple(fc.constantFrom('m', 'l', 'z', ADJUSTMENTS_KEY), fc.integer({ min: -1e9, max: 1e9 })))
      .map((entries) => new Map(entries));
    const sum = (values: Iterable<number>) => [...values].reduce((s, v) => s + v, 0);
    fc.assert(
      fc.property(fc.constantFrom('mensal' as const, 'bruto' as const), totals, totals, (view, a, b) => {
        const rows = bothViewsRows(view, a, b, nameOf);
        expect(sum(rows.map((r) => r.monthlyCents))).toBe(sum(a.values()));
        expect(sum(rows.map((r) => r.grossCents))).toBe(sum(b.values()));
      }),
    );
  });
});

describe('evolutionSeries', () => {
  it('12 meses até o mês; vazio antes do 1º com gasto em alguma visão, zero depois', () => {
    const { months, firstWithData, points } = evolutionSeries(
      '2026-12-01',
      new Map([['2026-11-01', 900]]),
      new Map([['2026-10-01', 700]]),
    );
    expect([months.length, months[0], months[11], firstWithData]).toEqual([
      12,
      '2026-01-01',
      '2026-12-01',
      9,
    ]);
    expect(points.slice(8)).toEqual([
      { month: '2026-09-01', monthlyCents: null, grossCents: null },
      { month: '2026-10-01', monthlyCents: 0, grossCents: 700 },
      { month: '2026-11-01', monthlyCents: 900, grossCents: 0 },
      { month: '2026-12-01', monthlyCents: 0, grossCents: 0 },
    ]);
  });

  it('sem nenhum gasto, tudo vazio', () => {
    const { firstWithData, points } = evolutionSeries('2026-12-01', new Map(), new Map());
    expect(firstWithData).toBe(-1);
    expect(points.every((p) => p.monthlyCents === null && p.grossCents === null)).toBe(true);
  });
});
