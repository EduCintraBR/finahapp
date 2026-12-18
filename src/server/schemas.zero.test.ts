/**
 * EDU-130: validação de valor zero no servidor, por tela/schema.
 * - Telas que exigem valor > 0: todas recusam 0, 0,00, -0 e -0,00 no servidor com a mesma mensagem.
 * - Telas que permitem saldo zero: aceitam 0, 0,00, -0 e -0,00, sempre como 0 sem sinal (nunca -0);
 *   campos obrigatórios continuam recusando vazio.
 */
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  anticipationInput,
  benefitCardInput,
  benefitCardUpdateInput,
  benefitSpendInput,
  budgetInput,
  cardInput,
  cardPurchaseEditInput,
  cardPurchaseInput,
  changeFromInput,
  checkpointInput,
  confirmPaymentInput,
  createLineInput,
  entryInput,
  invoicePaymentInput,
  loanInput,
  loanPaymentInput,
  onboardingInput,
  openingBalanceInput,
  refundInput,
  templateInput,
} from './schemas';
import { firstIssue } from './zod-issues';

const ID = '0b9a7f0e-6b0e-4b8e-9f43-1a2b3c4d5e6f';
const ZERO_INPUTS = ['0', '0,00', '-0', '-0,00'] as const;
const POSITIVE_ERROR = 'O valor precisa ser maior que zero.';

const entryBase = {
  kind: 'EXPENSE',
  amount: '100,00',
  description: 'Mercado',
  categoryId: ID,
  paymentMethod: 'PIX',
  date: '2026-12-10',
};

const templateBase = {
  type: 'FIXED',
  direction: 'EXPENSE',
  description: 'Aluguel',
  categoryId: ID,
  amount: '1.500,00',
  dayOfMonth: '10',
  paymentMethod: 'BOLETO',
  startMonth: '2026-12',
};

const cardBase = {
  name: 'Nubank',
  closingDay: '3',
  dueDay: '10',
  limitTotal: '5.000,00',
};

const cardPurchaseBase = {
  cardId: ID,
  amount: '200,00',
  installments: '2',
  description: 'Loja',
  categoryId: ID,
  date: '2026-12-10',
};

const benefitCardBase = {
  name: 'Multi',
  issuer: '',
  last4: '',
  creditRule: 'LAST_BUSINESS_DAY',
  creditDay: null,
  startMonth: '2026-12',
  wallets: [{ name: 'Vale', monthlyCredit: '1.000,00', openingBalance: '' }],
};

const loanBase = {
  name: 'Empréstimo',
  principal: '1.000,00',
  total: '1.200,00',
  installments: '12',
  receivedDate: '2026-12-01',
  firstDueDate: '2027-01-01',
};

const positiveCases: Array<{
  screen: string;
  schema: z.ZodType;
  payload: (zero: string) => unknown;
}> = [
  {
    screen: 'Lançamento (despesa): valor',
    schema: entryInput,
    payload: (z) => ({ ...entryBase, amount: z }),
  },
  {
    screen: 'Lançamento (receita): valor',
    schema: entryInput,
    payload: (z) => ({ ...entryBase, kind: 'INCOME', amount: z }),
  },
  {
    screen: 'Lançamento pago: valor do aporte',
    schema: entryInput,
    payload: (z) => ({ ...entryBase, paid: 'true', fundingAmount: z, fundingNote: 'Reserva' }),
  },
  {
    screen: 'Confirmar pagamento/recebimento (baixa): valor pago',
    schema: confirmPaymentInput,
    payload: (z) => ({ date: '2026-12-10', amount: z }),
  },
  {
    screen: 'Confirmar pagamento (baixa): valor do aporte',
    schema: confirmPaymentInput,
    payload: (z) => ({ date: '2026-12-10', amount: '50,00', fundingAmount: z, fundingNote: 'Reserva' }),
  },
  {
    screen: 'Fixos e recorrentes (novo): valor',
    schema: templateInput,
    payload: (z) => ({ ...templateBase, amount: z }),
  },
  {
    screen: 'Fixos e recorrentes (alterar a partir de): valor',
    schema: changeFromInput,
    payload: (z) => ({
      type: 'FIXED',
      description: 'Aluguel',
      categoryId: ID,
      amount: z,
      dayOfMonth: '10',
      paymentMethod: 'BOLETO',
      effectiveMonth: '2026-12',
    }),
  },
  {
    screen: 'Cartão próprio: limite',
    schema: cardInput,
    payload: (z) => ({ ...cardBase, limitTotal: z }),
  },
  {
    screen: 'Crediário: limite',
    schema: cardInput,
    payload: (z) => ({
      name: 'Crediário Loja',
      kind: 'STORE_CREDIT',
      firstDueDays: '30',
      closeBeforeDays: '7',
      limitTotal: z,
    }),
  },
  {
    screen: 'Cartão adicional com sub-limite: limite',
    schema: cardInput,
    payload: (z) => ({ ...cardBase, isAdditional: 'on', holderName: 'Titular', limitTotal: z }),
  },
  {
    screen: 'Compra no cartão: valor total',
    schema: cardPurchaseInput,
    payload: (z) => ({ ...cardPurchaseBase, amount: z }),
  },
  {
    screen: 'Compra no crediário: valor da compra sem juros',
    schema: cardPurchaseInput,
    payload: (z) => ({ ...cardPurchaseBase, originalAmount: z }),
  },
  {
    screen: 'Editar compra no cartão: valor total',
    schema: cardPurchaseEditInput,
    payload: (z) => ({ description: 'Loja', categoryId: ID, amount: z }),
  },
  {
    screen: 'Editar compra no crediário: valor da compra sem juros',
    schema: cardPurchaseEditInput,
    payload: (z) => ({ description: 'Loja', categoryId: ID, amount: '200,00', originalAmount: z }),
  },
  {
    screen: 'Parcelamento antigo: valor total da compra',
    schema: onboardingInput,
    payload: (z) => ({
      cardId: ID,
      description: 'Geladeira',
      total: z,
      installments: '10',
      currentInstallment: '3',
      purchaseDate: '2026-10-01',
      currentInvoiceMonth: '2026-12',
      categoryId: ID,
    }),
  },
  {
    screen: 'Pagar ou adiantar fatura: valor pago',
    schema: invoicePaymentInput,
    payload: (z) => ({ amount: z, date: '2026-12-10', paymentMethod: 'PIX' }),
  },
  {
    screen: 'Pagar fatura: valor do aporte',
    schema: invoicePaymentInput,
    payload: (z) => ({
      amount: '100,00',
      date: '2026-12-10',
      paymentMethod: 'PIX',
      fundingAmount: z,
      fundingNote: 'Reserva',
    }),
  },
  {
    screen: 'Antecipar parcelas: valor pago',
    schema: anticipationInput,
    payload: (z) => ({
      itemIds: [ID],
      paid: z,
      date: '2026-12-10',
      settlement: 'DIRECT_PAYMENT',
    }),
  },
  {
    screen: 'Estorno parcial (Modo A): valor do crédito',
    schema: refundInput,
    payload: (z) => ({
      mode: 'CREDIT_KEEP_INSTALLMENTS',
      amount: z,
      refundDate: '2026-12-10',
      targetInvoiceId: ID,
    }),
  },
  {
    screen: 'Novo cartão de benefícios: crédito mensal',
    schema: benefitCardInput,
    payload: (z) => ({
      ...benefitCardBase,
      wallets: [{ name: 'Vale', monthlyCredit: z, openingBalance: '0,00' }],
    }),
  },
  {
    screen: 'Editar cartão de benefícios: crédito mensal',
    schema: benefitCardUpdateInput,
    payload: (z) => ({
      name: 'Multi',
      issuer: '',
      last4: '',
      creditRule: 'LAST_BUSINESS_DAY',
      creditDay: null,
      wallets: [{ id: ID, monthlyCredit: z }],
    }),
  },
  {
    screen: 'Gasto no cartão de benefícios: valor',
    schema: benefitSpendInput,
    payload: (z) => ({
      walletId: ID,
      amount: z,
      description: 'Almoço',
      categoryId: ID,
      date: '2026-12-10',
    }),
  },
  {
    screen: 'Novo empréstimo: valor recebido',
    schema: loanInput,
    payload: (z) => ({ ...loanBase, principal: z }),
  },
  {
    screen: 'Novo empréstimo: total a pagar',
    schema: loanInput,
    payload: (z) => ({ ...loanBase, total: z }),
  },
  {
    screen: 'Pagar parcelas de empréstimo: valor pago',
    schema: loanPaymentInput,
    payload: (z) => ({ installmentIds: [ID], paid: z, date: '2026-12-10' }),
  },
  {
    screen: 'Pagar parcelas de empréstimo: valor do aporte',
    schema: loanPaymentInput,
    payload: (z) => ({
      installmentIds: [ID],
      paid: '100,00',
      date: '2026-12-10',
      fundingAmount: z,
      fundingNote: 'Reserva',
    }),
  },
  {
    screen: 'Orçamento (novo ou alterar): limite por mês',
    schema: budgetInput,
    payload: (z) => ({ categoryId: '', amount: z, fromMonth: '2026-12' }),
  },
  {
    screen: 'Importação de fatura (1ª parcela): valor total da compra',
    schema: createLineInput,
    payload: (z) => ({ description: 'Compra', categoryId: ID, total: z }),
  },
];

describe('EDU-130: telas que exigem valor > 0 recusam zero no servidor com a mesma mensagem', () => {
  it.each(positiveCases)('$screen', ({ schema, payload }) => {
    for (const zero of ZERO_INPUTS) {
      const r = schema.safeParse(payload(zero));
      expect(r.success, `${zero} deveria falhar`).toBe(false);
      if (!r.success) {
        expect(firstIssue(r.error), `mensagem para ${zero}`).toBe(POSITIVE_ERROR);
      }
    }
  });
});

describe('EDU-130: telas de saldo aceitam zero sem sinal e continuam exigindo campo obrigatório', () => {
  it('Conferir saldo: aceita 0, 0,00, -0 e -0,00 como 0 (sem sinal); recusa vazio', () => {
    for (const zero of ZERO_INPUTS) {
      const r = checkpointInput.safeParse({
        date: '2026-12-10',
        statementBalance: zero,
        applyAdjustment: 'false',
      });
      expect(r.success).toBe(true);
      if (r.success) expect(Object.is(r.data.statementBalance, 0)).toBe(true);
    }
    const empty = checkpointInput.safeParse({
      date: '2026-12-10',
      statementBalance: '',
      applyAdjustment: 'false',
    });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(firstIssue(empty.error)).toBe('Informe o saldo que o banco mostra.');
  });

  it('Ajustes (saldo inicial): aceita 0, 0,00, -0 e -0,00 como 0 (sem sinal); recusa vazio', () => {
    for (const zero of ZERO_INPUTS) {
      const r = openingBalanceInput.safeParse({ amount: zero, date: '2026-12-01' });
      expect(r.success).toBe(true);
      if (r.success) expect(Object.is(r.data.amount, 0)).toBe(true);
    }
    const empty = openingBalanceInput.safeParse({ amount: '', date: '2026-12-01' });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(firstIssue(empty.error)).toBe('Informe o saldo inicial.');
  });

  it('Novo cartão de benefícios (saldo de hoje): aceita zero sem sinal e vazio; recusa negativo', () => {
    for (const zero of [...ZERO_INPUTS, '']) {
      const r = benefitCardInput.safeParse({
        ...benefitCardBase,
        wallets: [{ name: 'Vale', monthlyCredit: '1.000,00', openingBalance: zero }],
      });
      expect(r.success).toBe(true);
      if (r.success) expect(Object.is(r.data.wallets[0]!.openingBalance, 0)).toBe(true);
    }
    const neg = benefitCardInput.safeParse({
      ...benefitCardBase,
      wallets: [{ name: 'Vale', monthlyCredit: '1.000,00', openingBalance: '-0,01' }],
    });
    expect(neg.success).toBe(false);
    if (!neg.success) expect(firstIssue(neg.error)).toBe('O saldo atual não pode ser negativo.');
  });
});
