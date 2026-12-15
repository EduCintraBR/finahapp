import { type CasoAcao, type CasoPagina, formularioCom } from './arnes';

/** Lista sem id no caminho: é onde um resolvedor errado aparece sem nenhum id trocado. */
export const listaDeCartoes: CasoPagina = {
  arquivo: 'src/app/(app)/cartoes/page.tsx',
  mostra: ['cartao', 'livre', 'repetido-cartao'],
};

export const paginaDoCartao: CasoPagina = {
  arquivo: 'src/app/(app)/cartoes/[id]/page.tsx',
  parametros: { id: 'cartao' },
  mostra: ['cartao', 'emissor-cartao', 'compra'],
};

/** Mesmo UUID nas duas Famílias: não há id de B para recusar, cada uma abre o próprio cartão. */
export const paginaDoCartaoRepetido: CasoPagina = {
  ...paginaDoCartao,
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
