import { type CasoAcao, type CasoPagina, formularioCom } from './arnes';
import type { Fixtura } from './familias';

/** O que a geração diária grava no banco de quem abre, se a tela for a primeira do dia. */
export const GERACAO = [
  'audit_log',
  'installment_plans',
  'invoice_items',
  'invoices',
  'transactions',
] as const;

/** Lista sem id no caminho: é onde um resolvedor errado aparece sem nenhum id trocado. */
export const listaDeCartoes: CasoPagina = {
  arquivo: 'src/app/(app)/cartoes/page.tsx',
  mostra: ['cartao', 'livre', 'repetido-cartao', 'loja', 'do-mes'],
  mostraValores: ['limiteDisponivel', 'disponivelDoMes', 'faturaDoMes'],
  podeMudar: GERACAO,
};

export const paginaDoCartao: CasoPagina = {
  arquivo: 'src/app/(app)/cartoes/[id]/page.tsx',
  parametros: { id: 'cartao' },
  mostra: ['cartao', 'emissor-cartao', 'compra'],
};

/** Mesmo UUID nas duas Famílias: não há id de B para recusar, cada uma abre o próprio cartão. */
export const paginaDoCartaoRepetido: CasoPagina = {
  ...paginaDoCartao,
  nome: 'mesmo UUID nas duas',
  parametros: { id: 'cartaoRepetido' },
  mostra: ['repetido-cartao', 'emissor-repetido-cartao'],
};

export const arquivarCartao: CasoAcao = {
  acao: 'src/app/(app)/cartoes/actions.ts#archiveCardAction',
  formulario: (f) => formularioCom({ id: f.ids.cartaoLivre }),
  destino: /^\/cartoes$/,
  muda: ['audit_log', 'credit_cards'],
};

export const arquivarCartaoRepetido: CasoAcao = {
  ...arquivarCartao,
  nome: 'mesmo UUID nas duas',
  semId: 'o id é o mesmo nas duas: não há o que recusar, cada uma arquiva o próprio',
  formulario: (f) => formularioCom({ id: f.ids.cartaoRepetido }),
};

// ─────────── ações ───────────

const cartoes = (funcao: string) => `src/app/(app)/cartoes/actions.ts#${funcao}`;
const ID = '[0-9a-f-]{36}';
const FATURA = new RegExp(`^/cartoes/faturas/${ID}$`);
const novo = (f: Fixtura, area: string) => `ZZ${f.letra}-novo-${area}`;

const cartao = (f: Fixtura) => ({
  name: novo(f, 'cartao'),
  issuer: novo(f, 'emissor'),
  limitTotal: '100,00',
  closingDay: '9',
  dueDay: '16',
});

export const ACOES_DE_CARTOES: CasoAcao[] = [
  arquivarCartao,
  arquivarCartaoRepetido,
  {
    nome: 'novo',
    acao: cartoes('saveCardAction'),
    formulario: (f) => formularioCom(cartao(f)),
    semId: 'cartão novo: o id só entra na edição, no outro caso',
    semIdNoEsquema: 'nomes, limite e dias',
    semCampo: { id: 'só na edição: ver o outro caso' },
    destino: new RegExp(`^/cartoes/${ID}$`),
    muda: ['audit_log', 'credit_cards'],
  },
  {
    nome: 'editar',
    acao: cartoes('saveCardAction'),
    formulario: (f) => formularioCom({ ...cartao(f), id: f.ids.cartaoLivre }),
    idsDoEsquema: ['id'],
    muda: ['audit_log', 'credit_cards'],
  },
  {
    acao: cartoes('cardPurchaseAction'),
    formulario: (f) =>
      formularioCom({
        cardId: f.ids.cartao,
        amount: '9,99',
        installments: '1',
        description: novo(f, 'compra'),
        categoryId: f.ids.categoria,
        date: '2026-10-19',
        beneficiaryUserId: f.ids.conjuge,
        expectedInvoiceId: f.ids.fatura,
      }),
    idsDoEsquema: ['cardId', 'categoryId', 'beneficiaryUserId', 'expectedInvoiceId'],
    destino: FATURA,
    muda: ['audit_log', 'installment_plans', 'invoice_items', 'transactions'],
  },
  {
    acao: cartoes('onboardingAction'),
    formulario: (f) =>
      formularioCom({
        cardId: f.ids.cartao,
        categoryId: f.ids.categoria,
        beneficiaryUserId: f.ids.conjuge,
        description: novo(f, 'parcelado'),
        total: '30,00',
        installments: '3',
        currentInstallment: '2',
        purchaseDate: '2026-09-15',
        currentInvoiceMonth: '2026-11',
      }),
    idsDoEsquema: ['cardId', 'categoryId', 'beneficiaryUserId'],
    destino: FATURA,
    muda: ['audit_log', 'installment_plans', 'invoice_items', 'transactions'],
  },
  {
    nome: 'crediário',
    acao: cartoes('onboardingAction'),
    formulario: (f) =>
      formularioCom({
        cardId: f.ids.loja,
        categoryId: f.ids.categoria,
        beneficiaryUserId: f.ids.conjuge,
        description: novo(f, 'parcelado'),
        total: '30,00',
        installments: '3',
        currentInstallment: '2',
        purchaseDate: '2026-09-15',
        currentInvoiceMonth: '2026-11',
        currentInvoiceDue: '2026-11-24',
      }),
    idsDoEsquema: ['cardId', 'categoryId', 'beneficiaryUserId'],
    destino: FATURA,
    muda: ['audit_log', 'installment_plans', 'invoice_items', 'transactions'],
  },
  {
    acao: cartoes('editPurchaseAction'),
    formulario: (f) =>
      formularioCom({
        id: f.ids.plano,
        description: novo(f, 'compra'),
        categoryId: f.ids.categoria,
        beneficiaryUserId: f.ids.conjuge,
        amount: '30,00',
      }),
    idsDoEsquema: ['id', 'categoryId', 'beneficiaryUserId'],
    muda: ['audit_log', 'installment_plans', 'invoice_items', 'transactions'],
  },
  {
    acao: cartoes('deletePurchaseAction'),
    formulario: (f) => formularioCom({ id: f.ids.plano, cardId: f.ids.cartao }),
    soNoDestino: {
      cardId: 'endereço para onde a tela volta; a página do cartão de B responde 404 (ver `paginaDoCartao`)',
    },
    destino: new RegExp(`^/cartoes/${ID}$`),
    muda: ['audit_log', 'installment_plans', 'invoice_items', 'transactions'],
  },
  {
    acao: cartoes('payInvoiceAction'),
    formulario: (f) =>
      formularioCom({ id: f.ids.fatura, amount: '2,00', date: '2026-10-20', paymentMethod: 'PIX' }),
    idsDoEsquema: ['id'],
    muda: ['audit_log', 'transactions'],
  },
  {
    acao: cartoes('removePaymentAction'),
    formulario: (f) => formularioCom({ id: f.ids.pagamento }),
    muda: ['audit_log', 'transactions'],
  },
  {
    acao: cartoes('invoiceDatesAction'),
    formulario: (f) => formularioCom({ id: f.ids.fatura, closingDate: '2026-11-08', dueDate: '2026-11-17' }),
    idsDoEsquema: ['id'],
    muda: ['audit_log', 'invoices'],
  },
  {
    nome: 'crediário, e as faturas seguintes',
    acao: cartoes('invoiceDatesAction'),
    formulario: (f) =>
      formularioCom({
        id: f.ids.faturaDaLoja,
        closingDate: '2026-11-13',
        dueDate: '2026-11-20',
        applyToNext: 'on',
      }),
    idsDoEsquema: ['id'],
    muda: ['audit_log', 'credit_cards', 'invoices'],
  },
  {
    acao: cartoes('anticipateAction'),
    formulario: (f) =>
      formularioCom({
        planId: f.ids.plano,
        itemIds: [f.ids.parcela2, f.ids.parcela3],
        paid: '10,00',
        date: '2026-10-20',
        settlement: 'ON_INVOICE',
        targetInvoiceId: f.ids.fatura,
      }),
    idsDoEsquema: ['itemIds', 'targetInvoiceId', 'planId'],
    muda: ['anticipation_records', 'audit_log', 'invoice_items'],
  },
  {
    acao: cartoes('refundAction'),
    formulario: (f) =>
      formularioCom({
        planId: f.ids.plano,
        mode: 'CREDIT_KEEP_INSTALLMENTS',
        amount: '1,00',
        refundDate: '2026-10-20',
        targetInvoiceId: f.ids.fatura,
      }),
    idsDoEsquema: ['planId', 'targetInvoiceId'],
    muda: ['audit_log', 'invoice_items', 'refund_records'],
  },
];
