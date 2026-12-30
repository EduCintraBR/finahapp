import type { ReportFilters } from '@/db/queries/reports';
import { beneficiaryFilter, type People, personFilter } from '@/domain/people';
import { ACCOUNT_PAYMENT_METHODS } from '@/lib/labels';

export type SearchParams = Record<string, string | string[] | undefined>;

export const str = (v: string | string[] | undefined) => (typeof v === 'string' && v !== '' ? v : undefined);
export const uuidParam = (v: string | undefined) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);

/**
 * Filtros de Relatórios na URL (?lancou, ?dequem, ?cartao, ?categoria, ?meio); o detalhe da categoria repassa os mesmos.
 * Pessoa que não está nas opções da tela (favorito antigo, EDU-107) é ignorada.
 */
export function parseReportFilters(sp: SearchParams, people: People): ReportFilters {
  const meio = str(sp.meio);
  return {
    createdBy: personFilter(people, str(sp.lancou)),
    beneficiary: beneficiaryFilter(people, str(sp.dequem)),
    cardId: uuidParam(str(sp.cartao)),
    // categoria-mãe inclui as subcategorias; subcategoria filtra só ela (D74)
    categoryId: uuidParam(str(sp.categoria)),
    paymentMethod:
      meio === 'CREDIT_CARD' || meio === 'BENEFIT_CARD' || ACCOUNT_PAYMENT_METHODS.includes(meio as never)
        ? meio
        : undefined,
  };
}

/** Os parâmetros de filtro presentes na URL, para repassar num link. */
export function filterParams(sp: SearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['lancou', 'dequem', 'cartao', 'categoria', 'meio']) {
    const v = str(sp[k]);
    if (v) out[k] = v;
  }
  return out;
}
