import { directionOf } from '@/components/money/amount';
import type { TagTone } from '@/components/ui/tag';
import type { EntryRow } from '@/db/queries/entries';
import { dueHighlight, isScheduled } from '@/domain/account/rules';
import { compareDates, formatDateBR, type ISODate } from '@/domain/dates';
import { KIND_LABEL } from '@/lib/labels';

/** O que a linha do extrato diz, numa fonte só para a lista da tela e para o arquivo CSV (EDU-30). */

/** Valor com sinal: entrada positiva, saída negativa (ajuste e transferência de entrada somam). */
export const signedCents = (e: Pick<EntryRow, 'kind' | 'amountCents'>) =>
  directionOf(e.kind) === 'in' ? e.amountCents : -e.amountCents;

export const entryCategory = (e: Pick<EntryRow, 'kind' | 'categoryName'>) =>
  e.categoryName ?? KIND_LABEL[e.kind] ?? e.kind;

/** Parte da situação: com `tone`, é selo; sem ele, texto corrido. */
export type StatusPart = { text: string; tone?: TagTone };

const dayMonth = (d: ISODate) => formatDateBR(d).slice(0, 5);

/** Situação do vencimento de um pendente. Receita vencida é "Atrasado" (o salário); conta e fatura, "Atrasada". */
export function dueStatus(dueDate: ISODate, today: ISODate, income = false): StatusPart {
  const h = dueHighlight(dueDate, today);
  if (h === 'OVERDUE')
    return { text: `${income ? 'Atrasado' : 'Atrasada'} desde ${dayMonth(dueDate)}`, tone: 'late' };
  if (h === 'TODAY') return { text: 'Vence hoje', tone: 'today' };
  return { text: `Vence ${dayMonth(dueDate)}` };
}

type StatusFields = Pick<EntryRow, 'kind' | 'status' | 'dueDate' | 'postedDate' | 'anticipatesId'>;

/** Situação só quando foge do normal: pago na data é o caso comum e não ganha selo (UX §6.2, UX-8). */
export function entryStatus(e: StatusFields, today: ISODate): StatusPart[] {
  const income = directionOf(e.kind) === 'in';
  if (e.status === 'PENDING') {
    const isOverdueOrToday = e.dueDate !== null && compareDates(e.dueDate, today) <= 0;
    return [
      ...(isOverdueOrToday ? [] : [{ text: income ? 'A receber' : 'A pagar', tone: 'open' as const }]),
      ...(e.dueDate ? [dueStatus(e.dueDate, today, income)] : []),
    ];
  }
  if (isScheduled(e, today)) return [{ text: `Agendado para ${dayMonth(e.postedDate!)}`, tone: 'open' }];
  if (e.status === 'CANCELLED') return [{ text: 'Cancelado', tone: 'neutral' }];
  // a data do pagamento só vem no detalhe ("Substituída pelo pagamento de dd/mm"); a lista não consulta a outra linha
  if (e.status === 'ANTICIPATED') return [{ text: 'Substituída pelo pagamento', tone: 'neutral' }];
  if (e.anticipatesId) return [{ text: 'Paga antes do vencimento', tone: 'paid' }];
  return [];
}

/** Pendentes com data antes do mês (D72), do mais antigo para o mais novo, separados dos que são do mês. */
export function splitCarried<T extends { date: ISODate }>(entries: readonly T[], month: ISODate) {
  return {
    carried: entries
      .filter((e) => compareDates(e.date, month) < 0)
      .sort((a, b) => compareDates(a.date, b.date)),
    inMonth: entries.filter((e) => compareDates(e.date, month) >= 0),
  };
}
