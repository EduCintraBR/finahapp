/** Parâmetro do painel do detalhe em `/lancamentos` (D-UI-8). */
export const DETAIL_PARAM = 'detalhe';

/** A query string (com `?`, ou vazia) com o painel aberto no lançamento `id`, ou fechado (`null`); o resto fica. */
export function withDetail(
  query: string | URLSearchParams | Record<string, string>,
  id: string | null,
): string {
  const next = new URLSearchParams(query);
  if (id) next.set(DETAIL_PARAM, id);
  else next.delete(DETAIL_PARAM);
  const qs = next.toString();
  return qs ? `?${qs}` : '';
}
