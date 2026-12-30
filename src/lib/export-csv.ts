import { entryCategory, entryStatus, signedCents, splitCarried } from '@/components/entries/entry-view';
import type { EntryRow } from '@/db/queries/entries';
import { type ISODate, parseISODate } from '@/domain/dates';
import type { Cents } from '@/domain/money';
import { beneficiaryLabel, filterPeople, hasCouple, isLeft, type People, personName } from '@/domain/people';
import { type CsvCell, toCsv } from './csv';
import { KIND_LABEL, PAYMENT_METHOD_LABEL } from './labels';
import { type bothViewsRows, type evolutionSeries, type ReportView, VIEW_NAME } from './report-view';

/** Os 3 arquivos da EDU-30: só as colunas; as contas e os rótulos são os da tela. */

const moneyOrEmpty = (cents: Cents | null): CsvCell => (cents === null ? null : { cents });

/**
 * Lançamentos do mês, na ordem da lista. A conta "Substituída pelo pagamento" mantém o valor e se distingue pela
 * situação (na tela ela também fica fora do total do dia). Com 1 pessoa, as colunas de pessoa seguem a tela (EDU-107):
 * somem, ou trazem só o nome de quem saiu.
 */
export function entriesCsv(
  entries: readonly EntryRow[],
  { people, month, today }: { people: People; month: ISODate; today: ISODate },
): string {
  const { carried, inMonth } = splitCarried(entries, month);
  const withPeople = filterPeople(people).length > 0;
  const author = (e: EntryRow) =>
    hasCouple(people) || isLeft(people, e.createdById)
      ? personName(people, e.createdById, e.createdByName)
      : null;
  return toCsv(
    [
      'Data',
      'Descrição',
      'Tipo',
      'Categoria',
      'Meio de pagamento',
      ...(withPeople ? ['De quem é', 'Quem lançou'] : []),
      'Situação',
      'Valor',
    ],
    [...carried, ...inMonth].map((e) => [
      { date: e.date },
      e.description,
      KIND_LABEL[e.kind] ?? e.kind,
      entryCategory(e),
      PAYMENT_METHOD_LABEL[e.paymentMethod] ?? e.paymentMethod,
      ...(withPeople ? [beneficiaryLabel(people, e.beneficiaryId, e.beneficiaryName), author(e)] : []),
      // a tela não põe selo no que foi pago na data; "Vence dd/mm" (2ª parte) já é a coluna Data
      entryStatus(e, today)[0]?.text ?? (signedCents(e) > 0 ? 'Recebido' : 'Pago'),
      { cents: signedCents(e) },
    ]),
  );
}

export const categoriesCsv = (view: ReportView, rows: ReturnType<typeof bothViewsRows>): string =>
  toCsv(
    ['Categoria', VIEW_NAME.mensal, VIEW_NAME.bruto, `% do ${VIEW_NAME[view]}`],
    rows.map((r) => [r.name, { cents: r.monthlyCents }, { cents: r.grossCents }, r.share]),
  );

const monthYear = (m: ISODate) => {
  const { year, month } = parseISODate(m);
  return `${String(month).padStart(2, '0')}/${year}`;
};

export const evolutionCsv = (points: ReturnType<typeof evolutionSeries>['points']): string =>
  toCsv(
    ['Mês', VIEW_NAME.mensal, VIEW_NAME.bruto],
    points.map((p) => [monthYear(p.month), moneyOrEmpty(p.monthlyCents), moneyOrEmpty(p.grossCents)]),
  );
