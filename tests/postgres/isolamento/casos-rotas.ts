import type { CasoPagina, CasoRota } from './arnes';
import type { Chave } from './familias';

/** Só para o teste: a rota exige 32 caracteres ou mais. */
export const TOKEN_DE_SAUDE = 'token-ficticio-da-prova-de-isolamento';

const saudeOperacional = 'src/app/api/health/ops/route.ts#GET';

export const ROTAS: (CasoRota & { nome: string })[] = [
  { nome: 'saúde', rota: 'src/app/api/health/route.ts#GET', responde: /"status":200.*ok.*true/ },
  { nome: 'saúde operacional sem token', rota: saudeOperacional, responde: /"status":401/ },
  {
    nome: 'saúde operacional com token',
    rota: saudeOperacional,
    cabecalhos: { authorization: `Bearer ${TOKEN_DE_SAUDE}` },
    // 503: no teste não há worker nem backup. O corpo com as partes prova que passou do token.
    responde: /"status":(?:200|503).*backup/,
  },
  {
    nome: 'preparo sem tíquete',
    rota: 'src/app/api/preparo/route.ts#GET',
    responde: /"status":401/,
  },
  {
    nome: 'preparo POST sem origem',
    rota: 'src/app/api/preparo/route.ts#POST',
    responde: /"status":403/,
  },
];

const SO_REPASSA = 'só repassa ao Auth.js; o login é provado em central-auth.test.ts e na EDU-91';

/** Rotas que não rodam → motivo. Outra dispensa precisa do OK do Arquiteto e da Cibersecurity. */
export const ROTAS_DISPENSADAS: Record<string, string> = {
  'src/app/api/auth/[...nextauth]/route.ts#GET': SO_REPASSA,
  'src/app/api/auth/[...nextauth]/route.ts#POST': SO_REPASSA,
  'src/app/sair/route.ts#GET': 'só chama signOut; a saída é da EDU-91',
};

const exportar = (nome: string) => `src/app/api/exportar/${nome}/route.ts`;

/** Filtros que deixam só a compra no cartão: qualquer outra linha de A mudaria a soma. */
const SO_A_COMPRA = {
  lancou: 'pessoa',
  dequem: 'pessoa',
  cartao: 'cartao',
  categoria: 'categoria',
} as const satisfies Record<string, Chave>;

/**
 * Rotas que devolvem dado da Família (EDU-30), com a recusa, o controle e a busca cega das páginas. Os arquivos CSV
 * não geram os fixos do dia (é a tela que gera): aqui só entra o que já está gravado.
 */
export const ROTAS_DA_FAMILIA: CasoPagina[] = [
  {
    arquivo: exportar('lancamentos'),
    metodo: 'GET',
    mostra: ['salario', 'gasto', 'boleto', 'emprestimo', 'categoria', 'conjuge'],
    mostraValores: ['salario', 'gasto', 'boleto'],
  },
  {
    arquivo: exportar('lancamentos'),
    metodo: 'GET',
    nome: 'categoria',
    consulta: { categoria: 'categoria' },
    mostra: ['gasto', 'boleto'],
    mostraValores: ['gasto', 'boleto'],
  },
  {
    arquivo: exportar('lancamentos'),
    metodo: 'GET',
    nome: 'quem lançou e de quem é',
    consulta: { lancou: 'pessoa', dequem: 'conjuge' },
    mostra: ['salario', 'gasto', 'boleto'],
  },
  { arquivo: exportar('gasto-por-categoria'), metodo: 'GET', mostra: ['categoria'] },
  {
    arquivo: exportar('gasto-por-categoria'),
    metodo: 'GET',
    nome: 'filtros',
    consulta: { visao: { fixo: 'bruto' }, ...SO_A_COMPRA },
    mostra: ['categoria'],
    mostraValores: ['compra'],
  },
  // Só números: o filtro isola a compra, que entra no Gasto Bruto de outubro.
  {
    arquivo: exportar('evolucao'),
    metodo: 'GET',
    nome: 'filtros',
    consulta: SO_A_COMPRA,
    mostraValores: ['compra'],
  },
];
