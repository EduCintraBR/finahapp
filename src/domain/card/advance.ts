/**
 * Adiantamento de fatura em aberto (D98): regras puras de elegibilidade, validação e identificação.
 * Sem banco e sem Next: os serviços (src/server/invoice-ops.ts) e queries (src/db/queries/cards.ts) consomem daqui.
 */
import { compareDates, formatDateBR, type ISODate } from '../dates';
import { assertCents, formatBRL, type Cents } from '../money';
import type { CardTerms, InvoiceWindow } from './invoices';
import { placePurchase } from './store-credit';

export type OpenInvoiceCandidate = {
  referenceMonth: ISODate;
  closingDate: ISODate;
};

export type CardForOpenCheck = CardTerms & {
  archivedAt?: Date | string | null;
};

export type MaterializedInvoiceTotals = InvoiceWindow & {
  totalCents: Cents;
  paidCents: Cents;
};

/**
 * Predicado canônico de "fatura atual em aberto" (D98), válido para cartão de crédito (`CARD`) e
 * crediário (`STORE_CREDIT`).
 *
 * Uma fatura só é a atual em aberto quando:
 * - o cartão/crediário não está arquivado;
 * - a data de fechamento ainda não chegou (`today < closingDate`);
 * - ela coincide com a fatura em que cairia uma compra feita hoje (`placePurchase(card, today, allInvoices)`).
 *
 * Rejeita faturas fechadas, atrasadas, pagas, a virada exata do fechamento (`today === closingDate`) e
 * faturas futuras já materializadas (ex.: parcelas futuras, que também têm `today < closingDate`).
 */
export function isCurrentOpenInvoice(
  card: CardForOpenCheck,
  invoice: OpenInvoiceCandidate,
  allCardInvoices: readonly MaterializedInvoiceTotals[],
  today: ISODate,
): boolean {
  if (card.archivedAt != null) return false;
  if (compareDates(today, invoice.closingDate) >= 0) return false;
  const current = placePurchase(card, today, allCardInvoices).window;
  return invoice.referenceMonth === current.referenceMonth;
}

/** D98: pagamento feito antes da data de fechamento da fatura é um adiantamento. */
export function isAdvancePayment(paymentDate: ISODate, closingDate: ISODate): boolean {
  return compareDates(paymentDate, closingDate) < 0;
}

export type AdvanceValidationInput = {
  isCurrentOpen: boolean;
  archived: boolean;
  amountCents: Cents;
  remainingCents: Cents;
  date: ISODate;
  today: ISODate;
  closingDate: ISODate;
  openingBalanceDate: ISODate;
};

/**
 * Regras puras para adiantar uma fatura em aberto (D98):
 * - somente na fatura atual em aberto de cartão/crediário ativo;
 * - valor positivo e limitado ao que falta pagar agora (`0 < amount <= remainingCents`);
 * - data entre o início do controle e hoje (`openingBalanceDate <= date <= today`) e anterior ao fechamento.
 *
 * Retorna `null` se válido, ou mensagem de erro em pt-BR.
 */
export function validateAdvancePayment(p: AdvanceValidationInput): string | null {
  assertCents(p.amountCents);
  assertCents(p.remainingCents);
  if (p.archived) return 'Não é possível adiantar fatura de um cartão arquivado.';
  if (!p.isCurrentOpen) {
    return 'Só dá para adiantar a fatura atual em aberto. Para parcelas futuras, use "Antecipar parcelas".';
  }
  if (p.remainingCents <= 0) {
    return 'Esta fatura aberta não tem saldo restante para adiantar.';
  }
  if (p.amountCents <= 0) {
    return 'Informe um valor maior que zero para adiantar.';
  }
  if (p.amountCents > p.remainingCents) {
    return `O adiantamento não pode passar do que falta pagar agora (${formatBRL(p.remainingCents)}).`;
  }
  if (compareDates(p.date, p.openingBalanceDate) < 0) {
    return `A data não pode ser anterior ao início do controle (${formatDateBR(p.openingBalanceDate)}).`;
  }
  if (compareDates(p.date, p.today) > 0) {
    return 'A data do adiantamento não pode estar no futuro.';
  }
  if (compareDates(p.date, p.closingDate) >= 0) {
    return `A data do adiantamento precisa ser anterior ao fechamento da fatura (${formatDateBR(p.closingDate)}).`;
  }
  return null;
}
