import { compareDates, formatDateBR, isISODate, type ISODate } from '@/domain/dates';

/** Resposta de "Salvar saldo" (EDU-106): erro no campo ou na faixa acima do botão. `null` = nada a mostrar. */
export type FirstBalanceState = { amount?: string; date?: string; form?: string } | null;

export const FIRST_BALANCE_FAILED = 'Não foi possível salvar o saldo. Confira a internet e tente de novo.';

/** Título do Início, que recebe o foco quando "Vamos começar" sai da tela. */
export const HOME_TITLE_ID = 'titulo-inicio';

const TODAY_HINT =
  'Use o valor que o app do banco mostra agora. O que já saiu ou entrou hoje está nesse valor: não lance de novo.';

/** "01/12"; com o ano quando não é o de hoje. */
const dayLabel = (date: ISODate, today: ISODate) =>
  formatDateBR(date).slice(0, date.slice(0, 4) === today.slice(0, 4) ? 5 : undefined);

const startOfDayHint = (date: string, today: ISODate) =>
  `Use o saldo no começo do dia${isISODate(date) ? ` ${dayLabel(date, today)}` : ''}, antes de qualquer movimento desse dia. Ele está no extrato do banco.`;

/** "Vamos começar": nada foi lançado ainda, então o saldo de agora vale para hoje. */
export function balanceDateHint(date: string, today: ISODate): string {
  return isISODate(date) && compareDates(date, today) < 0 ? startOfDayHint(date, today) : TODAY_HINT;
}

/**
 * Ajustes: o que já foi lançado no dia entra no saldo (D18). Com o saldo de agora, o lançado hoje contaria duas vezes,
 * então vale sempre o começo do dia, também para hoje.
 */
export const openingDateHint = startOfDayHint;
