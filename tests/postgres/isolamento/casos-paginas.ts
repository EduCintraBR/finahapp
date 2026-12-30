/**
 * Todas as páginas do app (EDU-90). Uma lista só: a varredura confere que nenhuma ficou de fora, e cada caso roda a recusa,
 * o controle e a busca cega. `mostra` foi escolhido a partir do que a tela mostra de verdade: pelo menos o item do
 * endereço, e as listas que a página busca.
 */
import type { CasoPagina } from './arnes';
import type { ChaveDeValor } from './familias';
import { GERACAO, listaDeCartoes, paginaDoCartao, paginaDoCartaoRepetido } from './paginas-cartoes';

const FORMULARIO_VAZIO = 'formulário em branco, sem lista da Família';
const SO_LINKS = 'só links fixos';
const SO_REDIRECIONA = 'endereço antigo, só redireciona';

const app = (caminho: string, caso: Omit<CasoPagina, 'arquivo'>): CasoPagina => ({
  arquivo: `src/app/(app)/${caminho}/page.tsx`,
  ...caso,
});

const CASA_TODA = [
  'casa-categoria',
  'local',
  'morador',
  'produto',
  'repetido-produto',
  'principio',
  'dosagem',
];

/** Calculados na hora, e não gravados: só o número exato mostra que a soma é de quem abriu. */
const TOTAIS_DO_INICIO = [
  'saldoAtual',
  'previsto',
  'saiu',
  'aPagar',
  'gastoMensal',
  'gastoBruto',
  'faturaDoMes',
  'limiteDisponivel',
  'disponivelDoMes',
  'saldoDaCarteira',
] as const satisfies ChaveDeValor[];

const CASOS: CasoPagina[] = [
  app('(inicio)', {
    mostra: [
      ...['conta', 'cartao', 'livre', 'loja', 'salario', 'gasto', 'boleto', 'luz', 'renda', 'emprestimo'],
      ...['vale', 'do-mes'],
    ],
    mostraValores: [
      ...(['salario', 'gasto', 'renda', 'limiteLivre', 'credito', 'divida', 'orcamento'] as const),
      'economia',
      ...TOTAIS_DO_INICIO,
    ],
    podeMudar: GERACAO,
  }),
  app('ajustes', { mostra: ['conta'], mostraDoCentral: ['pessoa'], mostraValores: ['saldo'] }),
  app('ajustes/categorias', { redireciona: () => '/categorias', semDadoDaFamilia: SO_REDIRECIONA }),
  app('beneficios', { redireciona: () => '/cartoes', semDadoDaFamilia: SO_REDIRECIONA }),
  app('beneficios/[id]', {
    parametros: { id: 'vale' },
    mostra: ['vale', 'operadora', 'carteira', 'mercado'],
    mostraValores: ['credito', 'carteira', 'mercado', 'saldoDaCarteira'],
    podeMudar: GERACAO,
  }),
  app('beneficios/[id]', {
    nome: 'carteira',
    parametros: { id: 'vale' },
    consulta: { carteira: 'carteira' },
    mostra: ['vale', 'carteira', 'mercado'],
    podeMudar: GERACAO,
  }),
  app('beneficios/novo', { semDadoDaFamilia: FORMULARIO_VAZIO }),
  listaDeCartoes,
  paginaDoCartao,
  paginaDoCartaoRepetido,
  {
    ...paginaDoCartao,
    nome: 'crediário',
    parametros: { id: 'loja' },
    mostra: ['loja', 'geladeira'],
  },
  app('cartoes/[id]/em-andamento', { parametros: { id: 'cartao' }, mostra: ['cartao', 'pessoa', 'conjuge'] }),
  app('cartoes/[id]/em-andamento', { nome: 'crediário', parametros: { id: 'loja' }, mostra: ['loja'] }),
  app('cartoes/[id]/importar', { parametros: { id: 'cartao' }, mostra: ['cartao', 'fatura.ofx'] }),
  app('cartoes/compras/[planId]', {
    parametros: { planId: 'plano' },
    mostra: ['compra', 'cartao', 'categoria', 'pessoa'],
    mostraValores: ['compra'],
  }),
  app('cartoes/compras/[planId]', {
    nome: 'crediário, com os juros',
    parametros: { planId: 'compraNaLoja' },
    mostra: ['geladeira', 'loja'],
    mostraValores: ['compraNaLoja', 'lojaSemJuros'],
  }),
  app('cartoes/compras/[planId]', {
    nome: 'com parcela antecipada',
    parametros: { planId: 'sofa' },
    mostra: ['sofa', 'do-mes'],
    mostraValores: ['sofa', 'economia', 'antecipado'],
  }),
  app('cartoes/faturas/[invoiceId]', {
    parametros: { invoiceId: 'fatura' },
    mostra: ['cartao', 'compra', 'categoria'],
  }),
  app('cartoes/faturas/[invoiceId]', {
    nome: 'crediário',
    parametros: { invoiceId: 'faturaDaLoja' },
    mostra: ['loja', 'geladeira', 'categoria'],
  }),
  app('cartoes/faturas/[invoiceId]', {
    nome: 'fechada, com o total',
    parametros: { invoiceId: 'faturaDoMes' },
    mostra: ['do-mes', 'sofa', 'categoria'],
    mostraValores: ['faturaDoMes'],
  }),
  app('cartoes/novo', { semDadoDaFamilia: FORMULARIO_VAZIO }),
  app('casa', { mostra: ['produto', 'local', 'casa-categoria'] }),
  app('casa/buscar', { consulta: { q: { fixo: 'ZZ' } }, mostra: CASA_TODA }),
  app('casa/categorias', { mostra: ['casa-categoria'] }),
  app('casa/compras', { mostra: ['produto'] }),
  app('casa/entrada', { mostra: ['produto', 'repetido-produto', 'casa-categoria'] }),
  app('casa/entrada', {
    nome: 'produto',
    consulta: { produto: 'produto' },
    mostra: ['produto', 'casa-categoria', 'local'],
  }),
  app('casa/estoque', { mostra: CASA_TODA }),
  app('casa/estoque', {
    nome: 'categoria',
    consulta: { categoria: 'categoriaCasa' },
    mostra: ['produto', 'repetido-produto', 'casa-categoria'],
  }),
  app('casa/etiquetas', { consulta: { lote: 'lote' }, mostra: ['produto', 'embalagem', '01'] }),
  app('casa/locais', { mostra: ['local'] }),
  app('casa/lotes/[id]', {
    parametros: { id: 'lote' },
    mostra: ['produto', 'embalagem', 'nota-do-lote', 'local', 'pessoa'],
  }),
  app('casa/mais', { semDadoDaFamilia: SO_LINKS }),
  app('casa/pessoas', { mostra: ['morador'] }),
  app('casa/produtos/[id]', {
    parametros: { id: 'produto' },
    mostra: [
      'produto',
      'principio',
      'dosagem',
      'nota-do-lote',
      'casa-categoria',
      'local',
      'morador',
      'pessoa',
    ],
  }),
  app('casa/produtos/[id]', {
    nome: 'mesmo UUID nas duas',
    parametros: { id: 'produtoRepetido' },
    mostra: ['repetido-produto', 'casa-categoria'],
  }),
  app('casa/produtos/[id]/editar', {
    parametros: { id: 'produto' },
    mostra: ['produto', 'principio', 'dosagem', 'bula', 'casa-categoria', 'local', 'morador'],
  }),
  app('casa/produtos/[id]/editar', {
    nome: 'mesmo UUID nas duas',
    parametros: { id: 'produtoRepetido' },
    mostra: ['repetido-produto', 'casa-categoria'],
  }),
  app('casa/produtos/novo', { mostra: ['casa-categoria', 'local', 'morador'] }),
  app('casa/produtos/novo', {
    nome: 'categoria',
    consulta: { categoria: 'categoriaCasa' },
    mostra: ['casa-categoria'],
  }),
  app('casa/rodizio', { mostra: ['produto', 'local'] }),
  app('categorias', {
    mostra: ['categoria', 'repetida-categoria', 'receita-categoria', 'apelido-categoria'],
  }),
  app('categorias/[id]', {
    parametros: { id: 'categoria' },
    mostra: ['categoria', 'apelido-categoria', 'sub'],
  }),
  app('categorias/[id]', {
    nome: 'mesmo UUID nas duas',
    parametros: { id: 'categoriaRepetida' },
    mostra: ['repetida-categoria', 'apelido-repetida-categoria', 'categoria'],
  }),
  app('categorias/nova', { semDadoDaFamilia: FORMULARIO_VAZIO }),
  app('categorias/subcategorias', { mostra: ['categoria', 'sub'] }),
  app('categorias/subcategorias/nova', { mostra: ['categoria', 'repetida-categoria', 'receita-categoria'] }),
  app('categorias/subcategorias/nova', {
    nome: 'categoria',
    consulta: { categoria: 'categoria' },
    mostra: ['categoria'],
  }),
  app('conta/conferencia', { mostra: ['pessoa'], mostraValores: ['conferencia'] }),
  app('emprestimos', { mostra: ['emprestimo', 'credor'], mostraValores: ['divida'] }),
  app('emprestimos/[id]', {
    parametros: { id: 'emprestimo' },
    mostra: ['emprestimo', 'credor', 'nota-emprestimo'],
    mostraValores: ['emprestimo', 'divida'],
  }),
  app('emprestimos/novo', { semDadoDaFamilia: FORMULARIO_VAZIO }),
  app('fixos', {
    mostra: ['luz', 'renda', 'assinatura', 'categoria', 'receita-categoria'],
    mostraValores: ['luz', 'renda', 'assinatura'],
  }),
  app('fixos/[id]', { parametros: { id: 'luz' }, mostra: ['luz', 'categoria'], mostraValores: ['luz'] }),
  app('fixos/novo', { mostra: ['pessoa', 'conjuge'] }),
  app('importacoes/[batchId]', {
    nome: 'extrato',
    parametros: { batchId: 'extrato' },
    mostra: ['extrato.ofx', 'linha-do-extrato', 'categoria', 'sub', 'cartao', 'pessoa', 'conjuge'],
  }),
  app('importacoes/[batchId]', {
    nome: 'fatura',
    parametros: { batchId: 'faturaImportada' },
    mostra: ['fatura.ofx', 'linha-da-fatura', 'categoria', 'sub', 'cartao', 'pessoa', 'conjuge'],
  }),
  app('lancamentos', {
    repassaConsulta: true,
    mostra: ['salario', 'gasto', 'boleto', 'luz', 'renda', 'emprestimo', 'categoria', 'conjuge'],
    mostraValores: ['salario', 'gasto', 'boleto', 'saiu', 'aPagar', 'saidasDoMes'],
    podeMudar: GERACAO,
  }),
  app('lancamentos', {
    repassaConsulta: true,
    nome: 'categoria',
    consulta: { categoria: 'categoria' },
    mostra: ['gasto', 'boleto', 'luz'],
    podeMudar: GERACAO,
  }),
  app('lancamentos', {
    repassaConsulta: true,
    nome: 'quem lançou e de quem é',
    consulta: { lancou: 'pessoa', dequem: 'conjuge' },
    mostra: ['salario', 'gasto', 'boleto'],
    podeMudar: GERACAO,
  }),
  app('lancamentos', {
    repassaConsulta: true,
    nome: 'detalhe',
    consulta: { detalhe: 'gasto' },
    mostra: ['gasto', 'nota-gasto'],
    podeMudar: GERACAO,
  }),
  app('lancamentos', {
    repassaConsulta: true,
    nome: 'busca',
    consulta: { q: { fixo: 'ZZ' } },
    mostra: ['salario', 'gasto', 'boleto'],
    podeMudar: GERACAO,
  }),
  app('lancamentos/[id]', {
    parametros: { id: 'gasto' },
    mostra: ['gasto', 'nota-gasto', 'categoria', 'pessoa', 'conjuge'],
    mostraValores: ['gasto'],
  }),
  app('lancamentos/[id]', {
    nome: 'compra no cartão',
    parametros: { id: 'compra' },
    redireciona: (f) => `/cartoes/compras/${f.ids.plano}`,
  }),
  app('lancamentos/importar', { mostra: ['extrato.ofx'] }),
  app('lancamentos/novo', { mostra: ['pessoa', 'conjuge'] }),
  app('lancamentos/novo', {
    nome: 'cartão e fatura',
    consulta: { tipo: { fixo: 'cartao' }, cartao: 'cartao', fatura: 'fatura' },
    mostra: ['cartao', 'pessoa', 'conjuge'],
  }),
  app('lancamentos/novo', {
    nome: 'crediário',
    consulta: { tipo: { fixo: 'cartao' }, cartao: 'loja' },
    mostra: ['loja'],
  }),
  app('lancamentos/novo', {
    nome: 'benefício',
    consulta: { tipo: { fixo: 'beneficio' }, carteira: 'carteira' },
    mostra: ['vale', 'carteira'],
  }),
  app('lancamentos/novo', {
    nome: 'receita',
    consulta: { tipo: { fixo: 'receita' } },
    mostra: ['pessoa', 'conjuge'],
  }),
  app('mais', { semDadoDaFamilia: SO_LINKS }),
  app('orcamentos', {
    mostra: ['categoria'],
    mostraValores: ['orcamento', 'gastoMensal'],
    podeMudar: GERACAO,
  }),
  app('orcamentos/[id]', {
    parametros: { id: 'orcamento' },
    mostra: ['categoria'],
    mostraValores: ['orcamento', 'gastoMensal'],
    podeMudar: GERACAO,
  }),
  app('relatorios', { repassaConsulta: true, mostra: ['categoria'], mostraValores: ['economia'] }),
  app('relatorios', {
    repassaConsulta: true,
    nome: 'filtros',
    consulta: {
      visao: { fixo: 'bruto' },
      lancou: 'pessoa',
      dequem: 'pessoa',
      cartao: 'cartao',
      categoria: 'categoria',
    },
    mostraValores: ['compra'],
  }),
  app('relatorios/categoria/[id]', {
    parametros: { id: 'categoria' },
    mostra: ['categoria', 'gasto', 'boleto', 'mercado'],
    mostraValores: ['gasto', 'boleto', 'mercado'],
  }),
  app('relatorios/categoria/[id]', {
    nome: 'filtros',
    parametros: { id: 'categoria' },
    consulta: {
      lancou: 'pessoa',
      dequem: 'pessoa',
      cartao: 'cartao',
      categoria: 'categoria',
      sub: 'subcategoria',
    },
    mostra: ['categoria', 'sub'],
  }),
  app('relatorios/projecao', {
    mostraValores: ['luz', 'renda', 'assinatura', 'saldoEmAbril'],
    podeMudar: GERACAO,
  }),
  ...(
    [
      ['entrou', ['salario', 'receita-categoria'], ['salario']],
      ['saiu', ['gasto', 'sofa', 'categoria'], ['gasto', 'antecipado', 'saiu']],
      ['a-receber', ['renda', 'receita-categoria'], ['renda']],
      ['a-pagar', ['boleto', 'luz', 'do-mes', 'categoria'], ['boleto', 'luz', 'faturaDoMes', 'aPagar']],
    ] satisfies [string, string[], ChaveDeValor[]][]
  ).map(([tipo, mostra, mostraValores]) =>
    app('resumo/[tipo]', {
      nome: tipo,
      parametros: { tipo: { fixo: tipo } },
      mostra,
      mostraValores,
      podeMudar: GERACAO,
    }),
  ),
  app('resumo/previsto', {
    mostra: ['conta', 'cartao', 'livre', 'boleto', 'luz', 'renda', 'categoria'],
    mostraValores: ['saldo', 'boleto', 'luz', 'renda', 'faturaDoMes', 'saldoAtual', 'previsto'],
    podeMudar: GERACAO,
  }),
  { arquivo: 'src/app/login/page.tsx', semDadoDaFamilia: 'fora da sessão: pede só e-mail e senha' },
  // Cadastro (EDU-104), fora do app: o arnês abre com a sessão de quem pede.
  // Convite com sessão aberta: só o nome de quem abriu, que vem do central. O token fica no `#` e a página não o lê.
  // O arnês abre sempre com sessão: o ramo sem sessão (o formulário do convite, sem leitura de banco) não passa por
  // este caso. Ele é provado em tests/e2e/convite.spec.ts.
  { arquivo: 'src/app/convite/page.tsx', mostraDoCentral: ['pessoa'] },
  // Preparando: com sessão só redireciona; o estado do cadastro vem de /api/preparo, que tem caso em ROTAS.
  { arquivo: 'src/app/preparando/page.tsx', redireciona: () => '/', semDadoDaFamilia: SO_REDIRECIONA },
  // O caso abre sem o cookie do tíquete. O ramo com tíquete (segredo do 2FA e QR da própria conta, lidos no central)
  // não passa por aqui: é provado em tests/acceptance/signup-flow.test.ts e tests/e2e/verificacao.spec.ts.
  { arquivo: 'src/app/verificacao/page.tsx', semDadoDaFamilia: 'aberta sem tíquete: só a moldura vazia' },
  {
    nome: 'moldura do app',
    arquivo: 'src/app/(app)/layout.tsx',
    mostraDoCentral: ['pessoa'],
    repassaConsulta: true,
  },
  { arquivo: 'src/app/manifest.ts', semDadoDaFamilia: 'nome, cores e ícones fixos' },
  { arquivo: 'src/app/layout.tsx', semDadoDaFamilia: 'só o <html>, sem sessão' },
  ...['src/app', 'src/app/(app)'].map((pasta) => ({
    arquivo: `${pasta}/not-found.tsx`,
    semDadoDaFamilia: 'aviso fixo',
  })),
  ...[
    '',
    '(inicio)/',
    'beneficios/',
    'cartoes/',
    'casa/',
    'lancamentos/',
    'orcamentos/',
    'relatorios/',
    'relatorios/projecao/',
    'resumo/',
  ].map((pasta) => ({
    arquivo: `src/app/(app)/${pasta}loading.tsx`,
    semDadoDaFamilia: 'esqueleto fixo, antes dos dados',
  })),
];

const OPCAO = 'opção de uma lista fixa, não é id';
const NUMERO = 'número, não é id';

/** Parâmetro que a página lê e nenhum caso manda → motivo. O teste sem banco trava a lista (EDU-212). */
export const CONSULTA_SEM_CASO: Record<string, Record<string, string>> = {
  'src/app/(app)/cartoes/novo/page.tsx': { tipo: OPCAO },
  'src/app/(app)/casa/entrada/page.tsx': { embalagens: NUMERO },
  'src/app/(app)/casa/etiquetas/page.tsx': { n: NUMERO, inicio: NUMERO },
  'src/app/(app)/casa/produtos/novo/page.tsx': { nome: 'texto que preenche o campo' },
  'src/app/(app)/categorias/[id]/page.tsx': { voltar: OPCAO },
  'src/app/(app)/lancamentos/page.tsx': { tipo: OPCAO, status: OPCAO, meio: OPCAO },
  'src/app/(app)/lancamentos/[id]/page.tsx': { voltar: 'caminho do link de volta' },
  'src/app/(app)/relatorios/page.tsx': { meio: OPCAO },
  'src/app/(app)/relatorios/categoria/[id]/page.tsx': { visao: OPCAO, de: OPCAO, meio: OPCAO },
  'src/app/(app)/relatorios/projecao/page.tsx': { ate: 'mês' },
  'src/app/login/page.tsx': { callbackUrl: 'caminho para depois do login' },
  'src/app/verificacao/page.tsx': { retomada: OPCAO, chave: OPCAO },
};

/** Parte entre colchetes do caminho que nenhum caso troca pelo id de B → motivo. */
export const PARAMETRO_SEM_ID: Record<string, Record<string, string>> = {
  'src/app/(app)/resumo/[tipo]/page.tsx': { tipo: OPCAO },
};

/** O que um caso manda na consulta vale como declarado nos outros casos da mesma página. */
export const PAGINAS: CasoPagina[] = CASOS.map((caso) => ({
  ...caso,
  consultaSemCaso: {
    ...CONSULTA_SEM_CASO[caso.arquivo],
    ...Object.fromEntries(
      CASOS.filter(({ arquivo }) => arquivo === caso.arquivo).flatMap(({ consulta = {} }) =>
        Object.keys(consulta).map((nome) => [nome, 'outro caso desta página']),
      ),
    ),
  },
}));

/** Páginas que não rodam → motivo. Outra dispensa precisa do OK do Arquiteto e da Cibersecurity. */
export const PAGINAS_DISPENSADAS: Record<string, string> = {
  'src/app/privacy/page.tsx': 'texto fixo, sem sessão e sem banco',
};
