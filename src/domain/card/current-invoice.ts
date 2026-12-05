/**
 * D99: lançar compra de dentro da fatura. Só a fatura atual em aberto (a que recebe uma compra feita hoje) aceita,
 * e só datas que caem nela pela alocação de sempre (invariante 5; no crediário, o ciclo D73). Nada aqui decide
 * fatura por conta própria: tudo sai de `placePurchase`, a mesma regra do servidor ao gravar a compra.
 */
import { addDays, addMonths, compareDates, formatDateBR, monthStart, type ISODate } from '../dates';
import type { Cents } from '../money';
import { cardRule, windowFor, type CardTerms, type InvoiceWindow } from './invoices';
import { placePurchase } from './store-credit';

type Materialized = readonly (InvoiceWindow & { totalCents: Cents; paidCents: Cents })[];
type Target = { referenceMonth: ISODate; closingDate: ISODate };
type CardWithArchive = CardTerms & { archivedAt?: Date | string | null };

/** Quantos dias para trás a janela é procurada (cartão ≤ 31; crediário pode ter 1ª fatura em até 120 dias, D73). */
export const MAX_WINDOW_DAYS = 125;

/** Uma compra feita em `date` cai em `target`? (sem abrir ciclo novo de crediário) */
export function fallsInInvoice(
  card: CardTerms,
  date: ISODate,
  target: Target,
  invoices: Materialized,
): boolean {
  const placed = placePurchase(card, date, invoices);
  return !placed.newCycle && placed.window.referenceMonth === target.referenceMonth;
}

/**
 * `target` é a fatura atual em aberto: ainda não fechou (o dia do fechamento já é da próxima) e é a que recebe
 * uma compra feita hoje. Faturas futuras (de parcelas) também estão "Abertas", mas não são a atual.
 */
export function isCurrentOpenInvoice(
  card: CardWithArchive,
  target: Target,
  invoices: Materialized,
  today: ISODate,
): boolean {
  if (card.archivedAt != null) return false;
  return compareDates(today, target.closingDate) < 0 && fallsInInvoice(card, today, target, invoices);
}

/**
 * Datas de compra que caem em `target`: de `from` até a véspera do fechamento (`to`), sem passar de `floor`
 * (o início do controle da conta). Procura para trás a partir da véspera do fechamento, no máximo
 * `MAX_WINDOW_DAYS` dias. null = nenhuma data a partir de `floor` cai nessa fatura.
 */
export function purchaseWindow(
  card: CardTerms,
  target: Target,
  invoices: Materialized,
  floor: ISODate,
): { from: ISODate; to: ISODate } | null {
  const to = addDays(target.closingDate, -1);
  if (compareDates(to, floor) < 0 || !fallsInInvoice(card, to, target, invoices)) return null;
  let from = to;
  for (let k = 0; k < MAX_WINDOW_DAYS; k++) {
    const before = addDays(from, -1);
    if (compareDates(before, floor) < 0 || !fallsInInvoice(card, before, target, invoices)) break;
    from = before;
  }
  return { from, to };
}

/** Mensagem (pt-BR) se a data não serve para uma compra lançada de dentro da fatura; null se serve. */
export function checkInvoicePurchaseDate(
  date: ISODate,
  window: { from: ISODate; to: ISODate },
): string | null {
  if (compareDates(date, window.from) < 0 || compareDates(date, window.to) > 0) {
    return `Esta data não cai nesta fatura: escolha um dia de ${formatDateBR(window.from)} a ${formatDateBR(window.to)}.`;
  }
  return null;
}

/**
 * Fechamento do ciclo anterior à fatura `target` (régua do ciclo na tela de fatura).
 * - Cartão: fechamento do mês anterior (`referenceMonth − 1 mês`), prevalecendo a fatura gravada (datas
 *   editadas) e usando a regra do cartão quando não houve compra naquele mês.
 * - Crediário: fechamento da fatura gravada de `referenceMonth − 1 mês`, se existir; null na 1ª fatura do ciclo,
 *   que começa na compra e não num fechamento (D73).
 */
export function previousClosingDate(
  card: CardTerms,
  target: InvoiceWindow,
  invoices: Materialized,
): ISODate | null {
  const prevMonth = addMonths(monthStart(target.referenceMonth), -1);
  if (card.kind === 'STORE_CREDIT') {
    return invoices.find((i) => monthStart(i.referenceMonth) === prevMonth)?.closingDate ?? null;
  }
  return windowFor(prevMonth, invoices, cardRule(card)).closingDate;
}
