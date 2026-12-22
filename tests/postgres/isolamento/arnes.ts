/**
 * Arnês da prova de isolamento (EDU-90): abre páginas e chama Server Actions dentro do processo do teste.
 *
 * Real: sessão conferida no central, contexto, resolvedor, serviços, consultas, validação, `notFound()` e `redirect()`.
 * Simulado: só o que o Next fornece por pedido (ver as fábricas `simular…`). As chamadas `vi.mock` ficam nos arquivos
 * `.test.ts`, porque só valem no arquivo em que aparecem.
 *
 * As verificações devolvem a LISTA DE FALHAS, sem `expect` por dentro: `isolamento-mutacoes.test.ts` roda as mesmas
 * verificações com um defeito ligado e cobra a falha.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { inspect } from 'node:util';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import {
  type ComponentProps,
  type ComponentType,
  createElement,
  isValidElement,
  type ReactNode,
} from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { redirect } from 'next/navigation';
import { MONTH_PARAM } from '@/components/layout/month-link';
import { getCentralDb } from '@/db/central-client';
import type { ActionResult } from '@/lib/action-result';
import { authenticate } from '@/server/auth/authenticate';
import { loginLimiter } from '@/server/auth/limiter';
import { appKeys } from '@/server/auth/secret-box';
import { invalidateDailyGeneration } from '@/server/daily-generation';
import {
  CHAVES_REPETIDAS,
  type Chave,
  type ChaveDeValor,
  type Fixtura,
  ID_INEXISTENTE,
  type Mundo,
  tabelasAlteradas,
} from './familias';

// ─────────── pedido atual ───────────

/** Um pedido por fluxo assíncrono, nunca em variável global: A e B podem rodar ao mesmo tempo. */
type Pedido = {
  /** arquivo da página, da rota ou da ação chamada */
  arquivo: string;
  contaId: string;
  ruido: Record<string, string>;
  extraCookies?: Record<string, string>;
  propriedades: string[];
  console: string[];
  revalidados: string[];
  campos: CamposLidos;
};
/** Campos do formulário ou da consulta lidos pelo nome, e se o app leu tudo de uma vez (`Object.fromEntries`). */
type CamposLidos = { nomes: Set<string>; todos: boolean };
const pedidos = new AsyncLocalStorage<Pedido>();

/** Para os defeitos que só valem numa página (ver `defeitos.ts`). */
export const arquivoDoPedido = () => pedidos.getStore()?.arquivo;

function pedidoAtual(): Pedido {
  const pedido = pedidos.getStore();
  if (!pedido) throw new Error('Chamada fora de um pedido do arnês.');
  return pedido;
}

/** Dados de B que vão a mais em todo pedido (formulário, consulta, cabeçalho e cookie). O app não pode usar nenhum. */
const ruidoDe = (b: Fixtura): Record<string, string> => ({
  householdId: b.ids.familia,
  dbName: b.dbName,
  userId: b.ids.pessoa,
  email: b.email,
});

// ─────────── simulações do Next (fábricas dos `vi.mock`) ───────────

/** Dados de B do pedido atual, para o defeito que confia neles (ver `defeitos.ts`). */
export const ruidoDoPedido = () => pedidoAtual().ruido;

type Credenciais = { email: unknown; password: unknown; code: unknown; redirectTo: string };

/**
 * A sessão leva a Família e o banco de B: o app tem que ignorar os dois e usar o vínculo do central. Entrar confere
 * senha e código de verdade, como o `authorize` de `src/auth.ts`; entrar e sair terminam no redirecionamento do Next.
 */
export const simularAuth = () => ({
  signIn: async (_provedor: string, { redirectTo, ...credenciais }: Credenciais) => {
    const { CredentialsSignin } = await import('next-auth');
    const resultado = await authenticate(
      getCentralDb(),
      loginLimiter(),
      { ...credenciais, ip: '127.0.0.1' },
      { ...appKeys(), nowMs: Date.now() },
    );
    if (!resultado.ok) throw Object.assign(new CredentialsSignin(), { code: resultado.reason });
    redirect(redirectTo);
  },
  signOut: async ({ redirectTo }: { redirectTo: string }) => redirect(redirectTo),
  auth: async () => {
    const { contaId, ruido } = pedidoAtual();
    const { householdId, dbName } = ruido;
    return { user: { id: contaId, householdId, dbName }, householdId, dbName, sessionVersion: 1 };
  },
});

/** A biblioteca de login importa `next/server` de um jeito que só o Next resolve. As telas só usam dela as classes de erro. */
export const simularNextAuth = () => {
  class AuthError extends Error {}
  class CredentialsSignin extends AuthError {}
  return { AuthError, CredentialsSignin };
};

export const simularHeaders = () => ({
  headers: async () => new Headers(pedidoAtual().ruido),
  cookies: async () => {
    const { ruido, extraCookies } = pedidoAtual();
    const todos = { ...ruido, ...extraCookies };
    const ler = (nome: string) => (nome in todos ? { name: nome, value: todos[nome]! } : undefined);
    return {
      get: ler,
      getAll: () => Object.keys(todos).map((nome) => ler(nome)!),
      has: (nome: string) => nome in todos,
      set: () => {},
      delete: () => {},
    };
  },
});

export const simularServer = async (original: () => Promise<object>) => ({
  ...(await original()),
  connection: async () => {},
});

export const simularCache = () => ({
  revalidatePath: (caminho: string) => void pedidoAtual().revalidados.push(caminho),
});

type Jsx = (tipo: unknown, props: Record<string, unknown>, ...resto: unknown[]) => unknown;

/** Anota as propriedades de cada elemento criado: o que está num painel fechado não chega ao HTML, mas vai à tela. */
export async function simularJsx(original: () => Promise<object>) {
  const real = (await original()) as Record<string, unknown>;
  const anotar =
    (criar: Jsx): Jsx =>
    (tipo, props, ...resto) => {
      const pedido = pedidos.getStore();
      if (pedido) pedido.propriedades.push(textoDasPropriedades(props));
      return criar(tipo, props, ...resto);
    };
  const trocados = ['jsx', 'jsxs', 'jsxDEV']
    .filter((nome) => typeof real[nome] === 'function')
    .map((nome) => [nome, anotar(real[nome] as Jsx)]);
  return { ...real, ...Object.fromEntries(trocados) };
}

/**
 * Elementos filhos ficam de fora: cada um já foi anotado quando nasceu. Objeto de classe (a conexão do banco) também: só
 * passa entre componentes do servidor, o React não o manda para o navegador.
 */
function textoDasPropriedades(props: Record<string, unknown>): string {
  return JSON.stringify(props, (_chave, valor: unknown) => {
    if (isValidElement(valor)) return undefined;
    if (valor instanceof Map || valor instanceof Set) return [...valor];
    if (valor !== null && typeof valor === 'object' && !Array.isArray(valor)) {
      const molde: unknown = Object.getPrototypeOf(valor);
      if (molde !== Object.prototype && molde !== null) return undefined;
    }
    return typeof valor === 'bigint' ? String(valor) : valor;
  });
}

const METODOS_DO_CONSOLE = ['debug', 'error', 'info', 'log', 'warn'] as const;

/** O que o app escrever no console durante um pedido vai para o pedido, não para a saída do teste. */
export function capturarConsole(): () => void {
  const originais = METODOS_DO_CONSOLE.map((m) => [m, console[m]] as const);
  for (const [metodo, original] of originais) {
    console[metodo] = (...args: unknown[]) => {
      const pedido = pedidos.getStore();
      if (pedido) pedido.console.push(args.map((a) => (typeof a === 'string' ? a : inspect(a))).join(' '));
      else original.apply(console, args);
    };
  }
  return () => {
    for (const [metodo, original] of originais) console[metodo] = original;
  };
}

// ─────────── páginas e ações ───────────

const NAO_ENCONTRADO = 'NEXT_HTTP_ERROR_FALLBACK;404';

type Desfecho =
  /** abriu a tela, ou a ação devolveu um valor */
  | { tipo: 'respondeu'; valor: unknown }
  | { tipo: '404' }
  | { tipo: 'redirecionou'; destino: string }
  /** qualquer outro erro: sempre reprova */
  | { tipo: 'quebrou'; erro: string };

export type Resposta = {
  desfecho: Desfecho;
  propriedades: string[];
  console: string[];
  revalidados: string[];
  campos: CamposLidos;
  /** ver `CasoPagina.repassaConsulta` */
  repassaConsulta?: boolean;
};

function desfechoDoErro(erro: unknown): Desfecho {
  const digest = String((erro as { digest?: unknown } | null)?.digest ?? '');
  if (digest === NAO_ENCONTRADO) return { tipo: '404' };
  // NEXT_REDIRECT;<tipo>;<destino>;<código>;
  if (digest.startsWith('NEXT_REDIRECT;')) {
    return { tipo: 'redirecionou', destino: digest.split(';').slice(2, -2).join(';') };
  }
  return { tipo: 'quebrou', erro: String(erro) };
}

async function pedir(
  como: Fixtura,
  b: Fixtura,
  arquivo: string,
  fn: () => Promise<Desfecho>,
  extraCookies?: Record<string, string>,
): Promise<Resposta> {
  // O "dia já gerado" é do processo, não da Família.
  invalidateDailyGeneration();
  const pedido: Pedido = {
    arquivo,
    contaId: como.ids.pessoa,
    ruido: ruidoDe(b),
    extraCookies,
    propriedades: [],
    console: [],
    revalidados: [],
    campos: { nomes: new Set(), todos: false },
  };
  const desfecho = await pedidos.run(pedido, async () => {
    try {
      return await fn();
    } catch (erro) {
      return desfechoDoErro(erro);
    }
  });
  const { propriedades, console: linhas, revalidados, campos } = pedido;
  return { desfecho, propriedades, console: linhas, revalidados, campos };
}

export const carregar = (arquivo: string) =>
  import(/* @vite-ignore */ join(process.cwd(), arquivo)) as Promise<Record<string, unknown>>;

type Consulta = Record<string, string>;
type PropsDaPagina = { params: Promise<Consulta>; searchParams: Promise<Consulta> };

const semNavegacao = () => {};
const roteador = {
  back: semNavegacao,
  forward: semNavegacao,
  prefetch: semNavegacao,
  push: semNavegacao,
  refresh: semNavegacao,
  replace: semNavegacao,
} as unknown as ComponentProps<typeof AppRouterContext.Provider>['value'];

/** HTML completo da árvore. O primeiro erro de qualquer parte da tela vira erro da página. */
function desenhar(arvore: ReactNode): Promise<string> {
  return new Promise((resolver, recusar) => {
    const erros: unknown[] = [];
    let html = '';
    const saida = new Writable({
      write(parte, _codificacao, pronto) {
        html += String(parte);
        pronto();
      },
      final(pronto) {
        pronto();
        if (erros.length > 0) recusar(erros[0]);
        else resolver(html);
      },
    });
    const fluxo = renderToPipeableStream(arvore, {
      onError: (erro) => void erros.push(erro),
      onAllReady: () => void fluxo.pipe(saida),
      onShellError: recusar,
    });
  });
}

/** Anota os parâmetros que a página lê, como o `FormularioAnotado`. */
const consultaAnotada = (consulta: Consulta): Consulta =>
  new Proxy(consulta, {
    get(alvo, nome) {
      // `then`: a promessa pergunta por ele ao devolver o objeto.
      if (typeof nome === 'string' && nome !== 'then') pedidoAtual().campos.nomes.add(nome);
      return Reflect.get(alvo, nome) as unknown;
    },
    has(alvo, nome) {
      if (typeof nome === 'string') pedidoAtual().campos.nomes.add(nome);
      return Reflect.has(alvo, nome);
    },
    ownKeys(alvo) {
      pedidoAtual().campos.todos = true;
      return Reflect.ownKeys(alvo);
    },
  });

/**
 * `arquivo` é o `page.tsx` (ou `layout.tsx`, `loading.tsx`…), a partir da raiz do repositório. O valor da resposta é
 * título + HTML.
 */
export function abrirPagina(
  como: Fixtura,
  b: Fixtura,
  arquivo: string,
  parametros: Consulta = {},
  consultaDoCaso: Consulta = {},
): Promise<Resposta> {
  return pedir(como, b, arquivo, async () => {
    const pagina = await carregar(arquivo);
    const caminho = `/${arquivo
      .replace(/^src\/app\//, '')
      .replace(/\/?[\w-]+\.tsx$/, '')
      .replace(/\([^)]+\)\/?/g, '')
      .replace(/\[(\w+)\]/g, (_tudo, nome: string) => parametros[nome] ?? '')}`;
    const consulta = { ...consultaDoCaso, ...ruidoDe(b) };
    const props: PropsDaPagina = {
      params: Promise.resolve(parametros),
      searchParams: Promise.resolve(consultaAnotada(consulta)),
    };
    // `manifest`, `sitemap` e `robots` devolvem dados, e não uma tela.
    if (arquivo.endsWith('.ts')) {
      return { tipo: 'respondeu', valor: JSON.stringify(await (pagina.default as () => unknown)()) };
    }
    const titulo =
      typeof pagina.generateMetadata === 'function'
        ? await (pagina.generateMetadata as (p: PropsDaPagina) => unknown)(props)
        : pagina.metadata;
    const tela = createElement(pagina.default as ComponentType<PropsDaPagina>, props);
    const html = await desenhar(
      [
        (filho: ReactNode) => createElement(PathParamsContext.Provider, { value: parametros }, filho),
        (filho: ReactNode) =>
          createElement(SearchParamsContext.Provider, { value: new URLSearchParams(consulta) }, filho),
        (filho: ReactNode) => createElement(PathnameContext.Provider, { value: caminho }, filho),
        (filho: ReactNode) => createElement(AppRouterContext.Provider, { value: roteador }, filho),
      ].reduce<ReactNode>((filho, envolver) => envolver(filho), tela),
    );
    return { tipo: 'respondeu', valor: `${JSON.stringify(titulo)}\n${html}` };
  });
}

/** Anota o que a ação lê, para cobrar do caso os campos que ele não declarou. */
class FormularioAnotado extends FormData {
  private anotar(nome: string) {
    pedidoAtual().campos.nomes.add(nome);
  }
  override get(nome: string) {
    this.anotar(nome);
    return super.get(nome);
  }
  override getAll(nome: string) {
    this.anotar(nome);
    return super.getAll(nome);
  }
  override has(nome: string) {
    this.anotar(nome);
    return super.has(nome);
  }
  override entries() {
    pedidoAtual().campos.todos = true;
    return super.entries();
  }
  override keys() {
    pedidoAtual().campos.todos = true;
    return super.keys();
  }
  override values() {
    pedidoAtual().campos.todos = true;
    return super.values();
  }
  override forEach(fn: Parameters<FormData['forEach']>[0]) {
    pedidoAtual().campos.todos = true;
    super.forEach(fn);
  }
  override [Symbol.iterator]() {
    return this.entries();
  }
}

/** Como o React chama a ação de um formulário: estado anterior e campos. */
const ARGUMENTOS_DE_FORMULARIO = (fd: FormData): unknown[] => [null, fd];

/** `chave` é `arquivo#função`. O ruído vai no formulário junto com os campos do caso. */
export function chamarAcao(
  como: Fixtura,
  b: Fixtura,
  chave: string,
  formulario: FormData,
  argumentos = ARGUMENTOS_DE_FORMULARIO,
  extraCookies?: Record<string, string>,
): Promise<Resposta> {
  const [arquivo, funcao] = chave.split('#') as [string, string];
  return pedir(
    como,
    b,
    arquivo,
    async () => {
      const acao = (await carregar(arquivo))[funcao];
      if (typeof acao !== 'function') throw new Error(`Ação não encontrada: ${chave}`);
      const completo = new FormularioAnotado();
      for (const [campo, valor] of formulario) completo.append(campo, valor);
      for (const [campo, valor] of Object.entries(ruidoDe(b))) completo.append(campo, valor);
      const valor = await (acao as (...args: unknown[]) => Promise<unknown>)(...argumentos(completo));
      return { tipo: 'respondeu', valor };
    },
    extraCookies,
  );
}

/**
 * `chave` é `arquivo#MÉTODO`. O ruído vai na consulta, junto com a do caso, e nos cabeçalhos. O valor da resposta é o
 * que sai para a rede.
 */
export function chamarRota(
  como: Fixtura,
  b: Fixtura,
  chave: string,
  cabecalhos: Record<string, string> = {},
  consultaDoCaso: Consulta = {},
): Promise<Resposta> {
  const [arquivo, metodo] = chave.split('#') as [string, string];
  return pedir(como, b, arquivo, async () => {
    const rota = (await carregar(arquivo))[metodo];
    if (typeof rota !== 'function') throw new Error(`Rota não encontrada: ${chave}`);
    const ruido = ruidoDe(b);
    const pedido = new Request(
      `http://localhost:3000/?${new URLSearchParams({ ...consultaDoCaso, ...ruido })}`,
      {
        method: metodo,
        headers: { ...ruido, ...cabecalhos },
      },
    );
    const resposta = await (rota as (p: Request, c: object) => Promise<Response>)(pedido, {
      params: Promise.resolve({}),
    });
    const valor = {
      status: resposta.status,
      cabecalhos: Object.fromEntries(resposta.headers),
      texto: await resposta.text(),
    };
    return { tipo: 'respondeu', valor };
  });
}

// ─────────── o que reprova ───────────

/**
 * 765431 → `7.654,31`, `7654,31`, `7654.31` e `765431`, sem casar no meio de um número ou de um UUID. Antes do valor o
 * `-` é aceito, porque pode ser o sinal; depois dele, só pode ser UUID.
 */
function formatosDoValor(centavos: number): RegExp {
  const inteiro = String(Math.floor(centavos / 100));
  const decimal = String(centavos % 100).padStart(2, '0');
  const comPonto = inteiro.replace(/\B(?=(\d{3})+$)/g, '.');
  const formas = [
    `${comPonto},${decimal}`,
    `${inteiro},${decimal}`,
    `${inteiro}.${decimal}`,
    String(centavos),
  ];
  return new RegExp(`(?<![\\w.,])(?:${formas.map((f) => f.replaceAll('.', '\\.')).join('|')})(?![\\w-])`);
}

/**
 * Tela que repassa a consulta inteira nos links e nos campos escondidos devolve o ruído que o teste mandou. Só vale no
 * caso que declara `repassaConsulta`, e sai só o par exato `chave=valor` do ruído, também dentro de outro endereço
 * (`volta=%2F…`): o mesmo valor em qualquer outro lugar continua acusado.
 */
function semEco(texto: string, dono: Fixtura): string {
  const pares = Object.entries(ruidoDe(dono)).flatMap(([chave, valor]) => [
    `${chave}=${valor}`,
    `${chave}=${encodeURIComponent(valor)}`,
    encodeURIComponent(`${chave}=${encodeURIComponent(valor)}`),
    `name="${chave}" value="${valor}"`,
    `"name":"${chave}","value":"${valor}"`,
  ]);
  // Na resposta o texto já passou por `JSON.stringify`: a aspa vem com barra.
  return pares
    .flatMap((par) => [par, JSON.stringify(par).slice(1, -1)])
    .reduce((t, par) => t.replaceAll(par, '<eco>'), texto);
}

/** Marcadores e valores da Família que aparecem na resposta. `enviados` são os ids que o teste mandou no pedido. */
export function vestigios(de: Fixtura, resposta: Resposta, enviados: readonly string[] = []): string[] {
  // O JSON escreve a quebra de linha como `\n`, e a letra colada esconderia o valor que vem depois.
  const limpar = (texto: string) =>
    enviados
      .reduce(
        (t, id) => t.replaceAll(id, '<id enviado>'),
        resposta.repassaConsulta ? semEco(texto, de) : texto,
      )
      .replace(/\\[bfnrt]/g, ' ')
      .toLowerCase();
  const { desfecho, propriedades, console: linhas, revalidados } = resposta;
  const lugares = { resposta: JSON.stringify(desfecho), propriedades, console: linhas, revalidados };
  return Object.entries(lugares).flatMap(([lugar, conteudo]) => {
    const texto = limpar([conteudo].flat().join('\n'));
    return [
      ...de.marcadores.filter((m) => texto.includes(m.toLowerCase())),
      ...Object.values(de.valores)
        .filter((v) => formatosDoValor(v).test(texto))
        .map((v) => `valor ${v}`),
    ].map((achado) => `${lugar}: ${achado}`);
  });
}

/** Falha inesperada do app e sessão recusada não contam como "id não encontrado". */
const NUNCA_ACEITAS = ['Não foi possível concluir agora', 'Sua sessão expirou'];

export function falhasDeSempre(b: Fixtura, resposta: Resposta, enviados?: readonly string[]): string[] {
  const { desfecho } = resposta;
  const falhas = vestigios(b, resposta, enviados).map((v) => `marcador de ${b.letra} em ${v}`);
  if (desfecho.tipo === 'quebrou') falhas.push(`erro sem digest conhecido: ${desfecho.erro}`);
  const texto = JSON.stringify(desfecho);
  for (const frase of NUNCA_ACEITAS) if (texto.includes(frase)) falhas.push(`resposta proibida: ${frase}`);
  return falhas;
}

/** O eco do ruído sai antes da troca: ele pode levar o mesmo id que o caso mandou. */
export function mesmaResposta(b: Fixtura, deB: Resposta, idDeB: string, inexistente: Resposta): boolean {
  const comparavel = ({ desfecho, propriedades, console: linhas, revalidados }: Resposta, id: string) =>
    [JSON.stringify(desfecho), '#', ...propriedades, '#', ...linhas, '#', ...revalidados]
      .map((texto) => (deB.repassaConsulta ? semEco(texto, b) : texto).replaceAll(id, '<id>'))
      .join('\n');
  return comparavel(deB, idDeB) === comparavel(inexistente, ID_INEXISTENTE);
}

type Mudancas = {
  /** tabelas do banco de A que mudam, e só elas */
  muda?: readonly string[];
  /** tabelas do banco de A que podem mudar ou não: a primeira tela do dia gera fixos e benefícios */
  podeMudar?: readonly string[];
  /** tabelas do central, fora das linhas de B, que mudam, e só elas */
  mudaNoCentral?: readonly string[];
};

/** Compara os bancos antes e depois de `fn`. O que muda em A e no central tem que ser exatamente o declarado. */
export async function comparandoBancos(
  mundo: Mundo,
  { muda = [], podeMudar = [], mudaNoCentral = [] }: Mudancas,
  fn: () => Promise<string[]>,
): Promise<string[]> {
  const antes = await mundo.resumo();
  const falhas = await fn();
  const depois = await mundo.resumo();
  for (const [onde, mudou, esperado] of [
    ['banco de A', tabelasAlteradas(antes.A, depois.A).filter((t) => !podeMudar.includes(t)), muda],
    ['central fora de B', tabelasAlteradas(antes.centralSemB, depois.centralSemB), mudaNoCentral],
  ] as const) {
    const declarado = [...esperado].sort().join();
    if (mudou.join() !== declarado) falhas.push(`${onde}: mudou [${mudou.join()}], esperado [${declarado}]`);
  }
  const emB = tabelasAlteradas(antes.B, depois.B);
  if (emB.length > 0) falhas.push(`banco de B alterado: ${emB.join()}`);
  const noCentral = tabelasAlteradas(antes.centralDeB, depois.centralDeB);
  if (noCentral.length > 0) falhas.push(`linhas de B alteradas no central: ${noCentral.join()}`);
  return falhas;
}

// ─────────── página ───────────

/** Chave do fixture (a Família de quem abre) ou texto fixo. */
type Preenchimento = Chave | { fixo: string };

export type CasoPagina = {
  /** o que este caso prova, quando a página tem mais de um */
  nome?: string;
  /** caminho do `page.tsx`, que também é a chave do caso */
  arquivo: string;
  /**
   * Rota com dado da Família (EDU-30): `arquivo` é o `route.ts`, a consulta do caso vai na URL e a resposta tem que ser
   * 200. A rota lê a consulta pela URL, e não pelo objeto anotado: os nomes lidos não são cobrados aqui.
   */
  metodo?: 'GET';
  /** parte entre colchetes do caminho → valor */
  parametros?: Record<string, Preenchimento>;
  /** parâmetro da consulta (`?nome=`) → valor */
  consulta?: Record<string, Preenchimento>;
  /** parâmetro da consulta que a página lê e este caso não manda → motivo, ou o caso que manda */
  consultaSemCaso?: Record<string, string>;
  /**
   * A página lê a consulta inteira e a repassa nos links. O que ela ler de uma cópia o arnês não vê: entra à mão em
   * `consultaSemCaso`.
   */
  repassaConsulta?: boolean;
  /** textos da Família que a tela tem que mostrar, sem o `ZZA-` */
  mostra?: string[];
  /** o mesmo, para o que vem do banco central: não muda com o banco da Família, e fica fora da busca cega */
  mostraDoCentral?: string[];
  /** valores da Família que a tela tem que mostrar, para tela que só mostra número */
  mostraValores?: ChaveDeValor[];
  /** em vez de abrir, manda para este endereço */
  redireciona?: (f: Fixtura) => string;
  /** tabelas que a página pode gravar no banco de quem abre (geração diária) */
  podeMudar?: readonly string[];
  /** motivo para a tela não mostrar nada de Família nenhuma */
  semDadoDaFamilia?: string;
};

export const nomeDoCaso = ({ arquivo, nome }: CasoPagina) => (nome ? `${arquivo} (${nome})` : arquivo);

type Lugar = 'parametros' | 'consulta';
type Ids = Record<Lugar, Consulta>;

export function idsDe(f: Fixtura, caso: CasoPagina): Ids {
  const preencher = (campos: Record<string, Preenchimento> = {}) =>
    Object.fromEntries(
      Object.entries(campos).map(([nome, de]) => [nome, typeof de === 'string' ? f.ids[de] : de.fixo]),
    );
  return { parametros: preencher(caso.parametros), consulta: preencher(caso.consulta) };
}

/** Id próprio de cada Família: dá para trocar o de A pelo de B. Texto fixo e id repetido nas duas, não. */
export const trocavel = (de: Preenchimento): de is Chave =>
  typeof de === 'string' && !(CHAVES_REPETIDAS as readonly string[]).includes(de);

/** O caso entra na prova de recusa. */
export const trocaAlgumId = ({ parametros, consulta }: CasoPagina) =>
  [parametros, consulta].some((campos = {}) => Object.values(campos).some(trocavel));

/** Os parâmetros que dá para trocar, com o id de B. */
export function idsParaTrocar({ B }: Mundo, caso: CasoPagina) {
  return (['parametros', 'consulta'] as const).flatMap((lugar) =>
    Object.entries(caso[lugar] ?? {}).flatMap(([nome, de]) =>
      trocavel(de) ? [{ lugar, nome, idDeB: B.ids[de] }] : [],
    ),
  );
}

export async function abrir(como: Fixtura, b: Fixtura, caso: CasoPagina, ids: Ids): Promise<Resposta> {
  const resposta = caso.metodo
    ? await chamarRota(como, b, `${caso.arquivo}#${caso.metodo}`, {}, ids.consulta)
    : await abrirPagina(como, b, caso.arquivo, ids.parametros, ids.consulta);
  return { ...resposta, repassaConsulta: caso.repassaConsulta };
}

/** Parâmetro que a página lê e nenhum caso manda: pode ser um id que ninguém testou. O mês não é id e vale em todas. */
function consultaNaoDeclarada(caso: CasoPagina, b: Fixtura, { campos }: Resposta): string[] {
  const { consulta, consultaSemCaso, repassaConsulta } = caso;
  // Quem percorre a consulta inteira passa também pelos nomes do ruído.
  const declarados = {
    [MONTH_PARAM]: '',
    ...consulta,
    ...consultaSemCaso,
    ...(repassaConsulta && ruidoDe(b)),
  };
  const falhas = [...campos.nomes]
    .filter((nome) => !(nome in declarados))
    .map((nome) => `parâmetro lido e não declarado: ${nome}`);
  if (campos.todos && !repassaConsulta)
    falhas.push('a página lê a consulta inteira: o caso precisa de repassaConsulta');
  return falhas;
}

/**
 * Id de B responde igual a um id que não existe. No caminho, é 404. Na consulta, pode ser também a tela de A sem o item.
 * Nos dois, nada de B aparece e banco nenhum muda fora do que o caso declara.
 */
export async function recusasDaPagina(mundo: Mundo, caso: CasoPagina): Promise<string[]> {
  await mundo.recriar('A');
  const { A, B } = mundo;
  return comparandoBancos(mundo, { podeMudar: caso.podeMudar }, async () => {
    const trocas = idsParaTrocar(mundo, caso);
    const falhas = trocas.length === 0 ? ['caso sem id para trocar'] : [];
    for (const { lugar, nome, idDeB } of trocas) {
      const ids = idsDe(A, caso);
      const abrirCom = (id: string) => abrir(A, B, caso, { ...ids, [lugar]: { ...ids[lugar], [nome]: id } });
      const deB = await abrirCom(idDeB);
      const inexistente = await abrirCom(ID_INEXISTENTE);
      const problemas = falhasDeSempre(B, deB, [idDeB]);
      const { tipo } = deB.desfecho;
      if (tipo !== '404' && !(lugar === 'consulta' && tipo === 'respondeu')) {
        problemas.push(`id de B: esperava 404, veio "${tipo}"`);
      }
      if (!mesmaResposta(B, deB, idDeB, inexistente)) {
        problemas.push('id de B responde diferente de id inexistente');
      }
      falhas.push(...problemas.map((p) => `[${nome}] ${p}`));
    }
    return falhas;
  });
}

/**
 * Primeiro B abre a página dela, depois A abre a mesma página com os ids de A: cada uma vê o que é seu e nada da outra.
 * Nessa ordem, um resultado de B guardado em memória sem a Família na chave aparece na tela de A.
 */
export async function controleDaPagina(mundo: Mundo, caso: CasoPagina): Promise<string[]> {
  await mundo.recriar('A');
  const { A, B } = mundo;
  const deB = await abrir(B, B, caso, idsDe(B, caso));
  const falhas = [...vestigios(A, deB).map((v) => `marcador de A em ${v}`), ...oQueFalta(caso, B, deB)];
  return [
    ...falhas.map((f) => `B primeiro: ${f}`),
    ...(await comparandoBancos(mundo, { podeMudar: caso.podeMudar }, async () => {
      const deA = await abrir(A, B, caso, idsDe(A, caso));
      return [
        ...falhasDeSempre(B, deA),
        ...oQueFalta(caso, A, deA).map((f) => `controle de A: ${f}`),
        ...consultaNaoDeclarada(caso, B, deA),
      ];
    })),
  ];
}

export function oQueFalta(caso: CasoPagina, f: Fixtura, resposta: Resposta): string[] {
  const { desfecho } = resposta;
  if (caso.redireciona) {
    const destino = caso.redireciona(f);
    const certo = desfecho.tipo === 'redirecionou' && desfecho.destino === destino;
    return certo ? [] : [`devia ir para ${destino}: ${JSON.stringify(desfecho).slice(0, 200)}`];
  }
  if (desfecho.tipo !== 'respondeu') return [`não abriu ("${desfecho.tipo}")`];
  if (caso.semDadoDaFamilia) {
    return vestigios(f, resposta).map((v) => `a tela devia ser igual para todos e mostra ${v}`);
  }
  if (caso.metodo) {
    const { status } = desfecho.valor as { status: number };
    if (status !== 200)
      return [`a rota respondeu ${status}: ${JSON.stringify(desfecho.valor).slice(0, 200)}`];
  }
  const tela = caso.metodo ? JSON.stringify(desfecho.valor) : String(desfecho.valor);
  const { mostra = [], mostraDoCentral = [], mostraValores = [] } = caso;
  return [
    ...[...mostra, ...mostraDoCentral]
      .filter((area) => !tela.includes(`ZZ${f.letra}-${area}`))
      .map((area) => `ZZ${f.letra}-${area}`),
    ...mostraValores.filter((v) => !formatosDoValor(f.valores[v]).test(tela)).map((v) => `o valor ${v}`),
  ].map((falta) => `a tela não mostra ${falta}`);
}

/** A tela declara o que mostra, ou diz por que não mostra nada. Sem isso, o caso passaria sem provar nada. */
export function casoVazio(caso: CasoPagina): boolean {
  const mostra = [caso.mostra, caso.mostraDoCentral, caso.mostraValores].some((marcas) => marcas?.length);
  return caso.semDadoDaFamilia ? mostra : !mostra && !caso.redireciona;
}

/** Com o defeito ligado (a página lê o banco de B), quais marcas declaradas no caso a busca NÃO acusa. */
export async function marcasNaoAcusadas(mundo: Mundo, caso: CasoPagina): Promise<string[]> {
  const { A, B } = mundo;
  const resposta = await abrir(A, B, caso, idsDe(B, caso));
  const enviados = idsParaTrocar(mundo, caso).map(({ idDeB }) => idDeB);
  const achados = vestigios(B, resposta, enviados);
  const acusou = (marca: string) => achados.some((a) => a.endsWith(`: ${marca}`));
  if (caso.redireciona) return achados.length > 0 ? [] : ['o destino'];
  return [
    ...(caso.mostra ?? []).map((area) => `ZZB-${area}`),
    ...(caso.mostraValores ?? []).map((v) => `valor ${B.valores[v]}`),
  ].filter((marca) => !acusou(marca));
}

// ─────────── rota ───────────

export type CasoRota = {
  /** `arquivo#MÉTODO` */
  rota: string;
  cabecalhos?: Record<string, string>;
  /** o que a resposta tem que ser, para saber que a rota rodou até o fim */
  responde: RegExp;
};

/** Rota pública não sabe de Família: nenhum marcador, nem de A nem de B, e nada muda. */
export async function controleDaRota(mundo: Mundo, caso: CasoRota): Promise<string[]> {
  const { A, B } = mundo;
  return comparandoBancos(mundo, {}, async () => {
    const resposta = await chamarRota(A, B, caso.rota, caso.cabecalhos);
    const texto = JSON.stringify(resposta.desfecho);
    return [
      ...falhasDeSempre(B, resposta),
      ...vestigios(A, resposta).map((v) => `marcador de A em ${v}`),
      ...(caso.responde.test(texto) ? [] : [`resposta inesperada: ${texto}`]),
    ];
  });
}

// ─────────── ação ───────────

export type CasoAcao = {
  /** o que este caso prova, quando a ação tem mais de um */
  nome?: string;
  /** `arquivo#função` */
  acao: string;
  /**
   * Um formulário válido da Família, com todo campo de id preenchido. O arnês cria as variantes com id de B e id
   * inexistente. Id gerado no próprio caso entra antes em `A.ids` e `B.ids`.
   */
  formulario: (f: Fixtura) => FormData;
  /** campo que a ação lê e o formulário não manda → motivo */
  semCampo?: Record<string, string>;
  /** Obrigatório quando a ação lê o formulário inteiro (`Object.fromEntries`): os campos de id do esquema dela. */
  idsDoEsquema?: string[];
  /** o esquema dela não tem campo de id → motivo, no lugar de `idsDoEsquema` */
  semIdNoEsquema?: string;
  /** nenhum id entra nesta ação → motivo. Só o controle roda. */
  semId?: string;
  /**
   * Campo de id que a ação só repassa no endereço de destino → motivo. Não há o que recusar: com o id de B ou com um
   * inexistente, a ação faz a mesma coisa em A e vai para o mesmo endereço (ver `controleDaAcao`).
   */
  soNoDestino?: Record<string, string>;
  /** Ação que não recebe `FormData`: os argumentos saem dos mesmos campos, para a troca de id valer igual. */
  argumentos?: (fd: FormData) => unknown[];
  /** Muda o ponto de partida de A, quando o fixture não serve. Roda logo depois de A voltar ao molde. */
  preparo?: (mundo: Mundo) => Promise<void>;
  /** Cookies extras no pedido (ex.: tíquete da etapa de verificação). */
  cookies?: () => Record<string, string>;
  /** destino do redirecionamento quando dá certo; ausente = a ação devolve `ok: true` */
  destino?: RegExp;
  /**
   * A ação não devolve `ActionResult`: quando dá certo, devolve `null` ou nada → motivo. Erro devolve objeto e
   * reprova. Não anda junto com `destino`.
   */
  sucessoSemValor?: string;
} & Mudancas & { muda: readonly string[] };

export const nomeDaAcao = ({ acao, nome }: CasoAcao) => (nome ? `${acao} (${nome})` : acao);

const chamar = ({ A, B }: Mundo, caso: CasoAcao, formulario: FormData) =>
  chamarAcao(A, B, caso.acao, formulario, caso.argumentos, caso.cookies?.());

async function partirDoMolde(mundo: Mundo, caso: CasoAcao): Promise<void> {
  await mundo.recriar('A');
  await caso.preparo?.(mundo);
}

const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;

/**
 * Uma variante por campo e UUID, no valor ou no nome: trocar dois campos juntos deixaria a recusa de um esconder a
 * falta de conferência do outro. UUID que não dá para trocar vira falha.
 */
function trocas(formulario: FormData, a: Fixtura, b: Fixtura) {
  const campos = [...formulario];
  const variantes: {
    campo: string;
    rotulo: string;
    idDeB: string;
    comB: FormData;
    comInexistente: FormData;
  }[] = [];
  const falhas: string[] = [];
  campos.forEach(([campo, valor], posicao) => {
    const texto = typeof valor === 'string' ? `${campo} ${valor}` : campo;
    for (const de of new Set(texto.match(UUID))) {
      const chave = (Object.keys(a.ids) as Chave[]).find((c) => a.ids[c] === de.toLowerCase());
      if (!chave) {
        falhas.push(`[${campo}] UUID sem par em B: ${de}`);
        continue;
      }
      if (a.ids[chave] === b.ids[chave]) {
        falhas.push(`[${campo} ${chave}] id repetido nas duas não prova recusa`);
        continue;
      }
      const com = (para: string) => {
        const fd = new FormData();
        campos.forEach(([c, v], i) => {
          const trocar = (t: string) => (i === posicao ? t.replaceAll(de, para) : t);
          if (typeof v === 'string') fd.append(trocar(c), trocar(v));
          else fd.append(trocar(c), v);
        });
        return fd;
      };
      variantes.push({
        campo,
        // O id no nome do campo (`source:<lote>`) sai do rótulo.
        rotulo: `${campo.replace(UUID, '<id>')} ${chave}`,
        idDeB: b.ids[chave],
        comB: com(b.ids[chave]),
        comInexistente: com(ID_INEXISTENTE),
      });
    }
  });
  return { variantes, falhas };
}

/** Campo que a ação lê e o caso não manda preenchido: pode ser um id que ninguém testou. */
function camposNaoDeclarados(caso: CasoAcao, f: Fixtura, { campos }: Resposta): string[] {
  const enviados = new Set([...caso.formulario(f)].filter(([, valor]) => valor !== '').map(([nome]) => nome));
  const declarado = (nome: string) => enviados.has(nome) || nome in (caso.semCampo ?? {});
  const falhas = [...campos.nomes]
    .filter((nome) => !declarado(nome))
    .map((nome) => `campo lido e não declarado: ${nome}`);
  // Lista vazia não vale: não dá para saber se o esquema não tem id ou se ninguém olhou.
  if (campos.todos && !caso.idsDoEsquema?.length && !caso.semIdNoEsquema) {
    falhas.push('a ação lê o formulário inteiro: o caso precisa de idsDoEsquema ou semIdNoEsquema');
  }
  const semValor = (caso.idsDoEsquema ?? []).filter((nome) => !declarado(nome));
  return [...falhas, ...semValor.map((nome) => `id do esquema sem valor: ${nome}`)];
}

const recusou = (d: Desfecho) =>
  d.tipo === 'respondeu' && (d.valor as ActionResult<unknown> | undefined)?.ok === false;

/**
 * Cada id de B no formulário = `ok: false`, idêntico a um id que não existe. Nada muda em banco nenhum. Parte de A
 * recriada do molde: se um caso anterior arquivou a linha de A, a ação recusaria por ela, e não pelo id de B.
 */
export async function recusasDaAcao(mundo: Mundo, caso: CasoAcao): Promise<string[]> {
  await partirDoMolde(mundo, caso);
  const { A, B } = mundo;
  return comparandoBancos(mundo, {}, async () => {
    const { variantes, falhas } = trocas(caso.formulario(A), A, B);
    const recusaveis = variantes.filter(({ campo }) => !(campo in (caso.soNoDestino ?? {})));
    if (recusaveis.length === 0) falhas.push('caso sem id para trocar');
    for (const { rotulo, idDeB, comB, comInexistente } of recusaveis) {
      const deB = await chamar(mundo, caso, comB);
      const inexistente = await chamar(mundo, caso, comInexistente);
      const problemas = falhasDeSempre(B, deB, [idDeB]);
      if (!recusou(deB.desfecho)) problemas.push(`id de B aceito: ${JSON.stringify(deB.desfecho)}`);
      if (!mesmaResposta(B, deB, idDeB, inexistente)) {
        problemas.push('id de B responde diferente de id inexistente');
      }
      falhas.push(...problemas.map((p) => `[${rotulo}] ${p}`));
    }
    return falhas;
  });
}

/** O formulário de A dá certo, muda só o que o caso declara e não toca em B. Parte de A recriada do molde. */
export async function controleDaAcao(mundo: Mundo, caso: CasoAcao): Promise<string[]> {
  const { A, B } = mundo;
  await partirDoMolde(mundo, caso);
  const falhas = await comparandoBancos(mundo, caso, async () => {
    const resposta = await chamar(mundo, caso, caso.formulario(A));
    return [
      ...falhasDeSempre(B, resposta),
      ...falhasDoSucesso(resposta, caso.destino, caso.sucessoSemValor),
      ...camposNaoDeclarados(caso, A, resposta),
    ];
  });
  const { variantes } = trocas(caso.formulario(A), A, B);
  if (caso.semId && variantes.length > 0) falhas.push('o caso declara semId e manda id');
  for (const campo of Object.keys(caso.soNoDestino ?? {})) {
    const variante = variantes.find((v) => v.campo === campo);
    if (!variante) falhas.push(`[${campo}] soNoDestino sem id para trocar`);
    else
      falhas.push(...(await falhasDoDestino(mundo, caso, variante)).map((f) => `[${variante.rotulo}] ${f}`));
  }
  return falhas;
}

/** O id que só vai no destino: de B ou inexistente, o efeito em A é o declarado e a resposta é a mesma. */
async function falhasDoDestino(
  mundo: Mundo,
  caso: CasoAcao,
  { idDeB, comB, comInexistente }: ReturnType<typeof trocas>['variantes'][number],
): Promise<string[]> {
  const { B } = mundo;
  const respostas: Resposta[] = [];
  const falhas: string[] = [];
  for (const formulario of [comB, comInexistente]) {
    await partirDoMolde(mundo, caso);
    falhas.push(
      ...(await comparandoBancos(mundo, caso, async () => {
        const resposta = await chamar(mundo, caso, formulario);
        respostas.push(resposta);
        return [
          ...falhasDeSempre(B, resposta, [idDeB]),
          ...falhasDoSucesso(resposta, caso.destino, caso.sucessoSemValor),
        ];
      })),
    );
  }
  const [deB, inexistente] = respostas as [Resposta, Resposta];
  if (!mesmaResposta(B, deB, idDeB, inexistente)) falhas.push('id de B responde diferente de id inexistente');
  return falhas;
}

export function falhasDoSucesso(
  { desfecho }: Resposta,
  destino?: RegExp,
  sucessoSemValor?: string,
): string[] {
  if (destino && sucessoSemValor) return ['caso declara destino e sucessoSemValor'];
  const deuCerto = destino
    ? desfecho.tipo === 'redirecionou' && destino.test(desfecho.destino)
    : sucessoSemValor
      ? desfecho.tipo === 'respondeu' && (desfecho.valor === null || desfecho.valor === undefined)
      : desfecho.tipo === 'respondeu' &&
        ((desfecho.valor as ActionResult<unknown> | undefined)?.ok === true ||
          (desfecho.valor as { situacao?: unknown } | undefined)?.situacao === 'ok');
  return deuCerto ? [] : [`não deu certo: ${JSON.stringify(desfecho)}`];
}

/** Formulário a partir de pares campo → valor. Lista = o mesmo campo repetido. */
export function formularioCom(campos: Record<string, string | File | string[]>): FormData {
  const fd = new FormData();
  for (const [campo, valores] of Object.entries(campos)) {
    for (const valor of [valores].flat()) fd.append(campo, valor);
  }
  return fd;
}
