/**
 * Pessoas da Família na tela (EDU-107): quem está usando, quem saiu e quando a palavra "Casal" vale.
 * Regra única: com 1 pessoa, a tela só fala de pessoas quando o dado aponta para quem saiu.
 */

export type PersonOption = { id: string; name: string; color: string | null };

/**
 * `active`: vínculo ativo e 2FA ligado (quem espera confirmação não conta).
 * `left`: tem nome no banco da Família, mas saiu (ou não tem mais vínculo). Nunca é escolha nova.
 * `others`: espera confirmação; só dá nome, não é escolha nem conta como pessoa.
 */
export type People = { active: PersonOption[]; left: PersonOption[]; others?: PersonOption[] };

export type PeopleSituation = 'dois' | 'so' | 'ficou-so' | 'dois-saiu';

export const LEFT_SUFFIX = '(saiu da Família)';

export function peopleSituation(p: People): PeopleSituation {
  const two = p.active.length >= 2;
  if (p.left.length === 0) return two ? 'dois' : 'so';
  return two ? 'dois-saiu' : 'ficou-so';
}

/** "Casal" (beneficiário nulo) só existe com 2 pessoas ativas. */
export const hasCouple = (p: People) => p.active.length >= 2;

/** Os seletores de pessoa só aparecem com 2 pessoas ativas. */
export const choosesPerson = hasCouple;

export const isLeft = (p: People, id: string | null | undefined) => !!id && p.left.some((u) => u.id === id);

const findPerson = (p: People, id: string) =>
  p.active.find((u) => u.id === id) ?? p.left.find((u) => u.id === id) ?? p.others?.find((u) => u.id === id);

/** Nome para a tela; quem saiu ganha `(saiu da Família)`. */
export function personName(p: People, id: string, fallback?: string | null): string {
  const u = findPerson(p, id);
  const name = u?.name ?? fallback ?? '';
  return isLeft(p, id) ? `${name} ${LEFT_SUFFIX}` : name;
}

/**
 * "De quem é" para leitura: `Casal` com 2 ativos, nada sem pessoa com 1 ativo, nada para quem está usando sozinho,
 * e o nome (com o sufixo de quem saiu) nos outros casos.
 */
export function beneficiaryLabel(
  p: People,
  id: string | null | undefined,
  fallback?: string | null,
): string | null {
  if (!id) return hasCouple(p) ? 'Casal' : null;
  if (!hasCouple(p) && !isLeft(p, id)) return null;
  return personName(p, id, fallback);
}

/**
 * Como o campo "De quem é" aparece num formulário com este valor:
 * - `readonly`: o valor é de quem saiu (texto, não campo; o valor é mantido);
 * - `select`: 2 pessoas ativas (Casal + ativos);
 * - `hidden`: 1 pessoa; o valor que já estava é mantido.
 */
export function personFieldMode(
  p: People,
  value: string | null | undefined,
): 'select' | 'readonly' | 'hidden' {
  if (isLeft(p, value)) return 'readonly';
  return choosesPerson(p) ? 'select' : 'hidden';
}

/**
 * O servidor aceita o "de quem" novo? Nulo sempre; o valor que já estava gravado (mesmo de quem saiu) sempre;
 * fora isso, só uma pessoa ativa da Família da sessão.
 */
export function acceptsPerson(
  activeIds: readonly string[],
  next: string | null,
  previous?: string | null,
): boolean {
  if (next === null) return true;
  if (previous !== undefined && previous !== null && next === previous) return true;
  return activeIds.includes(next);
}

/** Opções dos filtros de pessoa: com 2 ativos, todos; com 1, só quem saiu (vazio: os filtros somem). */
export const filterPeople = (p: People): PersonOption[] => (hasCouple(p) ? [...p.active, ...p.left] : p.left);

/** Filtro `?lancou=` da URL: só vale pessoa que está nas opções; senão (favorito antigo) filtraria sem botão que mostre. */
export const personFilter = (p: People, raw: string | undefined): string | undefined =>
  filterPeople(p).find((u) => u.id === raw)?.id;

/** Filtro `?dequem=` da URL: como `personFilter`, e `casal` só com 2 pessoas ativas. */
export function beneficiaryFilter(p: People, raw: string | undefined): 'casal' | string | undefined {
  if (raw === 'casal') return hasCouple(p) ? 'casal' : undefined;
  return personFilter(p, raw);
}
