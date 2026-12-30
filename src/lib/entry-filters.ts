import type { EntryFilters } from '@/db/queries/entries';
import type { ISODate } from '@/domain/dates';
import { beneficiaryFilter, type People, personFilter } from '@/domain/people';
import { ACCOUNT_PAYMENT_METHODS } from '@/lib/labels';
import { type SearchParams, str, uuidParam } from '@/lib/report-filters';

const oneOf = <T extends string>(v: string | undefined, allowed: readonly T[]) =>
  allowed.includes(v as T) ? (v as T) : undefined;

/** Filtros de Lançamentos na URL (?tipo, ?status, ?categoria, ?meio, ?lancou, ?dequem, ?q), para a tela e o CSV. */
export const parseEntryFilters = (sp: SearchParams, people: People) => ({
  kind: oneOf(str(sp.tipo), ['INCOME', 'EXPENSE'] as const),
  status: oneOf(str(sp.status), ['POSTED', 'PENDING'] as const),
  categoryId: uuidParam(str(sp.categoria)),
  paymentMethod: oneOf(str(sp.meio), ACCOUNT_PAYMENT_METHODS),
  createdBy: personFilter(people, str(sp.lancou)),
  beneficiary: beneficiaryFilter(people, str(sp.dequem)),
  q: str(sp.q)?.slice(0, 100),
});

/**
 * O que a lista do mês consulta. D72: os atrasados de antes que ainda pedem baixa entram no mês (a lista bate com o
 * A pagar / A receber), salvo quando só os pagos foram pedidos.
 */
export const entryListQuery = (
  filters: ReturnType<typeof parseEntryFilters>,
  month: ISODate,
  today: ISODate,
): EntryFilters => ({
  ...filters,
  month,
  overdueAsOf: filters.status === 'POSTED' ? undefined : today,
});
