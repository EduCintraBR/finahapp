import { ADJUSTMENTS_KEY, NO_CATEGORY_KEY, total, type Totals } from '@/db/queries/reports';
import { addMonths, type ISODate } from '@/domain/dates';
import type { Cents } from '@/domain/money';
import { type SearchParams, str } from '@/lib/report-filters';

/** Cálculos de Relatórios, numa fonte só para a tela e para o arquivo CSV (EDU-30). */

export type ReportView = 'mensal' | 'bruto';
export const parseReportView = (sp: SearchParams): ReportView =>
  str(sp.visao) === 'bruto' ? 'bruto' : 'mensal';
export const VIEW_NAME: Record<ReportView, string> = { mensal: 'Gasto Mensal', bruto: 'Gasto Bruto' };

export const categoryNamer = (categories: readonly { id: string; name: string }[]) => (key: string) =>
  key === ADJUSTMENTS_KEY
    ? 'Ajustes de fatura'
    : key === NO_CATEGORY_KEY
      ? 'Sem categoria'
      : (categories.find((c) => c.id === key)?.name ?? 'Categoria removida');

/** Categorias com gasto diferente de zero, da maior para a menor. */
export const categoryRows = (byCategory: Totals, nameOf: (key: string) => string) =>
  [...byCategory.entries()]
    .filter(([, cents]) => cents !== 0)
    .map(([key, cents]) => ({ key, name: nameOf(key), cents }))
    .sort((a, b) => b.cents - a.cents);

/** Percentual inteiro do total, ou `null` se o total não é positivo (não há do que tirar a parte). */
export const shareOf = (part: Cents, whole: Cents): number | null =>
  whole > 0 ? Math.round((part * 100) / whole) : null;

/**
 * As duas visões lado a lado, para o arquivo: primeiro as linhas da visão aberta, na ordem da tela, e depois as
 * categorias que só existem na outra. O percentual é o da visão aberta.
 */
export function bothViewsRows(
  view: ReportView,
  monthly: Totals,
  gross: Totals,
  nameOf: (key: string) => string,
) {
  const [open, other] = view === 'bruto' ? [gross, monthly] : [monthly, gross];
  const shown = categoryRows(open, nameOf);
  const keys = new Set(shown.map((r) => r.key));
  const sum = total(open);
  return [...shown, ...categoryRows(other, nameOf).filter((r) => !keys.has(r.key))].map(({ key, name }) => ({
    name,
    monthlyCents: monthly.get(key) ?? 0,
    grossCents: gross.get(key) ?? 0,
    share: shareOf(open.get(key) ?? 0, sum),
  }));
}

/** Os 12 meses até `month`. A série só começa no 1º mês com algum gasto: antes disso não há histórico (não é zero). */
export function evolutionSeries(month: ISODate, monthly: Totals, gross: Totals) {
  const months = Array.from({ length: 12 }, (_, i) => addMonths(month, i - 11));
  const firstWithData = months.findIndex((m) => (monthly.get(m) ?? 0) !== 0 || (gross.get(m) ?? 0) !== 0);
  const points = months.map((m, i) => {
    const before = firstWithData === -1 || i < firstWithData;
    return {
      month: m,
      monthlyCents: before ? null : (monthly.get(m) ?? 0),
      grossCents: before ? null : (gross.get(m) ?? 0),
    };
  });
  return { months, firstWithData, points };
}
