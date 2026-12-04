/**
 * Adiantamento de fatura em aberto (D98): regras puras de validação e identificação. Qual é a fatura atual em
 * aberto vem de `isCurrentOpenInvoice` (`./current-invoice`, a mesma regra do "Lançar compra", D99).
 * Sem banco e sem Next: os serviços (src/server/invoice-ops.ts) e queries (src/db/queries/cards.ts) consomem daqui.
 */
import { compareDates, formatDateBR, type ISODate } from '../dates';
import { assertCents, formatBRL, type Cents } from '../money';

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
