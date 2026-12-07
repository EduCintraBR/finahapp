import { dayOfWeek, parseISODate, type ISODate } from '@/domain/dates';

/**
 * Cabeçalho de dia para as listas (D-UI-7): '2026-12-04' → 'Sexta, 4 de dezembro', sem " · "; o dia 1 é ordinal
 * ('Sexta, 1º de janeiro'), como se escreve datas em português.
 * Só apresentação: compõe os helpers puros de `@/domain/dates` (o `formatDayLabel` do domínio fica como está e as
 * telas migram para este no PR de cada uma). `withYear` acrescenta o ano ("…de 2025") para dias de outro ano.
 */
const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'] as const;
const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;

export function dayLabel(value: ISODate, { withYear = false }: { withYear?: boolean } = {}): string {
  const { year, month, day } = parseISODate(value);
  const label = `${WEEKDAYS[dayOfWeek(value)]}, ${day === 1 ? '1º' : day} de ${MONTHS[month - 1]}`;
  return withYear ? `${label} de ${year}` : label;
}
