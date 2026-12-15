import { type CasoAcao, type CasoPagina, formularioCom } from './arnes';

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
  mostra: ['cartao', 'livre', 'repetido-cartao'],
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
  formulario: (f) => formularioCom({ id: f.ids.cartaoRepetido }),
};
