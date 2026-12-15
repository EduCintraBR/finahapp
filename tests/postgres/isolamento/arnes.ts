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
import type { ActionResult } from '@/lib/action-result';
import { invalidateDailyGeneration } from '@/server/daily-generation';
import { type Chave, type Fixtura, ID_INEXISTENTE, type Mundo, tabelasAlteradas } from './familias';

// ─────────── pedido atual ───────────

/** Um pedido por fluxo assíncrono, nunca em variável global: A e B podem rodar ao mesmo tempo. */
type Pedido = {
  contaId: string;
  ruido: Record<string, string>;
  propriedades: string[];
  console: string[];
  revalidados: string[];
  campos: CamposLidos;
};
/** Campos do formulário que a ação leu pelo nome, e se ela leu o formulário inteiro (`Object.fromEntries`). */
type CamposLidos = { nomes: Set<string>; todos: boolean };
const pedidos = new AsyncLocalStorage<Pedido>();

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

/** A sessão leva a Família e o banco de B: o app tem que ignorar os dois e usar o vínculo do central. */
export const simularAuth = () => ({
  auth: async () => {
    const { contaId, ruido } = pedidoAtual();
    const { householdId, dbName } = ruido;
    return { user: { id: contaId, householdId, dbName }, householdId, dbName, sessionVersion: 1 };
  },
});

export const simularHeaders = () => ({
  headers: async () => new Headers(pedidoAtual().ruido),
  cookies: async () => {
    const { ruido } = pedidoAtual();
    const ler = (nome: string) => (nome in ruido ? { name: nome, value: ruido[nome]! } : undefined);
    return {
      get: ler,
      getAll: () => Object.keys(ruido).map((nome) => ler(nome)!),
      has: (nome: string) => nome in ruido,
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

/** Elementos filhos ficam de fora: cada um já foi anotado quando nasceu. */
function textoDasPropriedades(props: Record<string, unknown>): string {
  return JSON.stringify(props, (_chave, valor: unknown) => {
    if (isValidElement(valor)) return undefined;
    if (valor instanceof Map || valor instanceof Set) return [...valor];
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

async function pedir(como: Fixtura, b: Fixtura, fn: () => Promise<Desfecho>): Promise<Resposta> {
  // O "dia já gerado" é do processo, não da Família.
  invalidateDailyGeneration();
  const pedido: Pedido = {
    contaId: como.ids.pessoa,
    ruido: ruidoDe(b),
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

const carregar = (arquivo: string) =>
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

/** `arquivo` é o `page.tsx`, a partir da raiz do repositório. O valor da resposta é título + HTML. */
export function abrirPagina(
  como: Fixtura,
  b: Fixtura,
  arquivo: string,
  parametros: Consulta = {},
): Promise<Resposta> {
  return pedir(como, b, async () => {
    const pagina = await carregar(arquivo);
    const caminho = `/${arquivo
      .replace(/^src\/app\//, '')
      .replace(/\/?page\.tsx$/, '')
      .replace(/\([^)]+\)\/?/g, '')
      .replace(/\[(\w+)\]/g, (_tudo, nome: string) => parametros[nome] ?? '')}`;
    const consulta = ruidoDe(b);
    const props: PropsDaPagina = {
      params: Promise.resolve(parametros),
      searchParams: Promise.resolve(consulta),
    };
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

/** `chave` é `arquivo#função`. O ruído vai no formulário junto com os campos do caso. */
export function chamarAcao(
  como: Fixtura,
  b: Fixtura,
  chave: string,
  formulario: FormData,
): Promise<Resposta> {
  return pedir(como, b, async () => {
    const [arquivo, funcao] = chave.split('#') as [string, string];
    const acao = (await carregar(arquivo))[funcao];
    if (typeof acao !== 'function') throw new Error(`Ação não encontrada: ${chave}`);
    const completo = new FormularioAnotado();
    for (const [campo, valor] of formulario) completo.append(campo, valor);
    for (const [campo, valor] of Object.entries(ruidoDe(b))) completo.append(campo, valor);
    const valor = await (acao as (anterior: null, fd: FormData) => Promise<unknown>)(null, completo);
    return { tipo: 'respondeu', valor };
  });
}

// ─────────── o que reprova ───────────

/** 765431 → `7.654,31`, `7654,31`, `7654.31` e `765431`, sem casar no meio de um número ou de um UUID. */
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
  return new RegExp(`(?<![\\w.,])(?:${formas.map((f) => f.replaceAll('.', '\\.')).join('|')})(?!\\w)`);
}

/** Marcadores e valores da Família que aparecem na resposta. `enviado` é o único id que o teste mandou no pedido. */
export function vestigios(de: Fixtura, resposta: Resposta, enviado?: string): string[] {
  // O JSON escreve a quebra de linha como `\n`, e a letra colada esconderia o valor que vem depois.
  const limpar = (texto: string) =>
    (enviado ? texto.replaceAll(enviado, '<id enviado>') : texto).replace(/\\[bfnrt]/g, ' ').toLowerCase();
  const { desfecho, propriedades, console: linhas, revalidados } = resposta;
  const lugares = { resposta: JSON.stringify(desfecho), propriedades, console: linhas, revalidados };
  return Object.entries(lugares).flatMap(([lugar, conteudo]) => {
    const texto = limpar([conteudo].flat().join('\n'));
    return [
      ...de.marcadores.filter((m) => texto.includes(m.toLowerCase())),
      ...de.valores.filter((v) => formatosDoValor(v).test(texto)).map((v) => `valor ${v}`),
    ].map((achado) => `${lugar}: ${achado}`);
  });
}

/** Falha inesperada do app e sessão recusada não contam como "id não encontrado". */
const NUNCA_ACEITAS = ['Não foi possível concluir agora', 'Sua sessão expirou'];

function falhasDeSempre(b: Fixtura, resposta: Resposta, enviado?: string): string[] {
  const { desfecho } = resposta;
  const falhas = vestigios(b, resposta, enviado).map((v) => `marcador de B em ${v}`);
  if (desfecho.tipo === 'quebrou') falhas.push(`erro sem digest conhecido: ${desfecho.erro}`);
  const texto = JSON.stringify(desfecho);
  for (const frase of NUNCA_ACEITAS) if (texto.includes(frase)) falhas.push(`resposta proibida: ${frase}`);
  return falhas;
}

const mesmaResposta = (um: Resposta, idUm: string, outro: Resposta, idOutro: string) =>
  JSON.stringify(um).replaceAll(idUm, '<id>') === JSON.stringify(outro).replaceAll(idOutro, '<id>');

type Mudancas = {
  /** tabelas do banco de A que mudam, e só elas */
  muda?: readonly string[];
  /** tabelas do central, fora das linhas de B, que mudam, e só elas */
  mudaNoCentral?: readonly string[];
};

/** Compara os bancos antes e depois de `fn`. O que muda em A e no central tem que ser exatamente o declarado. */
export async function comparandoBancos(
  mundo: Mundo,
  { muda = [], mudaNoCentral = [] }: Mudancas,
  fn: () => Promise<string[]>,
): Promise<string[]> {
  const antes = await mundo.resumo();
  const falhas = await fn();
  const depois = await mundo.resumo();
  for (const [onde, mudou, esperado] of [
    ['banco de A', tabelasAlteradas(antes.A, depois.A), muda],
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

export type CasoPagina = {
  /** caminho do `page.tsx`, que também é a chave do caso */
  arquivo: string;
  /** parte entre colchetes do caminho → chave do fixture */
  parametros?: Record<string, Chave>;
  /** textos de A que a tela tem que mostrar, sem o `ZZA-` */
  mostra: string[];
};

/** Id de B = `notFound()`, igual a um id que não existe. Não muda banco nenhum. */
export async function recusasDaPagina(mundo: Mundo, caso: CasoPagina): Promise<string[]> {
  const { A, B } = mundo;
  return comparandoBancos(mundo, {}, async () => {
    const falhas: string[] = [];
    const trocas = Object.entries(caso.parametros ?? {}).filter(([, chave]) => A.ids[chave] !== B.ids[chave]);
    if (trocas.length === 0) falhas.push('caso sem id para trocar');
    for (const [nome, chave] of trocas) {
      const abrirCom = (id: string) => abrirPagina(A, B, caso.arquivo, { ...idsDe(A, caso), [nome]: id });
      const deB = await abrirCom(B.ids[chave]);
      const inexistente = await abrirCom(ID_INEXISTENTE);
      const problemas = falhasDeSempre(B, deB, B.ids[chave]);
      if (deB.desfecho.tipo !== '404') problemas.push(`id de B: esperava 404, veio "${deB.desfecho.tipo}"`);
      if (!mesmaResposta(deB, B.ids[chave], inexistente, ID_INEXISTENTE)) {
        problemas.push('id de B responde diferente de id inexistente');
      }
      falhas.push(...problemas.map((p) => `[${nome}] ${p}`));
    }
    return falhas;
  });
}

/** A mesma página com os ids de A abre, mostra o conteúdo de A e nada de B. */
export async function controleDaPagina(mundo: Mundo, caso: CasoPagina): Promise<string[]> {
  const { A, B } = mundo;
  return comparandoBancos(mundo, {}, async () => {
    const resposta = await abrirPagina(A, B, caso.arquivo, idsDe(A, caso));
    const { desfecho } = resposta;
    const falhas = falhasDeSempre(B, resposta);
    if (desfecho.tipo !== 'respondeu') return [...falhas, `controle de A: não abriu ("${desfecho.tipo}")`];
    const faltam = caso.mostra.filter((area) => !String(desfecho.valor).includes(`ZZA-${area}`));
    return [...falhas, ...faltam.map((area) => `controle de A: a tela não mostra ZZA-${area}`)];
  });
}

const idsDe = (f: Fixtura, caso: CasoPagina): Consulta =>
  Object.fromEntries(Object.entries(caso.parametros ?? {}).map(([nome, chave]) => [nome, f.ids[chave]]));

// ─────────── ação ───────────

export type CasoAcao = {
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
  /** destino do redirecionamento quando dá certo; ausente = a ação devolve `ok: true` */
  destino?: RegExp;
} & Mudancas & { muda: readonly string[] };

const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;

/**
 * Uma variante por campo e UUID, no valor ou no nome: trocar dois campos juntos deixaria a recusa de um esconder a
 * falta de conferência do outro. UUID que não dá para trocar vira falha.
 */
function trocas(formulario: FormData, a: Fixtura, b: Fixtura) {
  const campos = [...formulario];
  const variantes: { rotulo: string; idDeB: string; comB: FormData; comInexistente: FormData }[] = [];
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
  await mundo.recriar('A');
  const { A, B } = mundo;
  return comparandoBancos(mundo, {}, async () => {
    const { variantes, falhas } = trocas(caso.formulario(A), A, B);
    if (variantes.length === 0) falhas.push('caso sem id para trocar');
    for (const { rotulo, idDeB, comB, comInexistente } of variantes) {
      const deB = await chamarAcao(A, B, caso.acao, comB);
      const inexistente = await chamarAcao(A, B, caso.acao, comInexistente);
      const problemas = falhasDeSempre(B, deB, idDeB);
      if (!recusou(deB.desfecho)) problemas.push(`id de B aceito: ${JSON.stringify(deB.desfecho)}`);
      if (!mesmaResposta(deB, idDeB, inexistente, ID_INEXISTENTE)) {
        problemas.push('id de B responde diferente de id inexistente');
      }
      falhas.push(...problemas.map((p) => `[${rotulo}] ${p}`));
    }
    return falhas;
  });
}

/** O formulário de A dá certo, muda só o que o caso declara e não toca em B. Parte de A recriada do molde. */
export async function controleDaAcao(mundo: Mundo, caso: CasoAcao): Promise<string[]> {
  await mundo.recriar('A');
  const { A, B } = mundo;
  return comparandoBancos(mundo, caso, async () => {
    const resposta = await chamarAcao(A, B, caso.acao, caso.formulario(A));
    return [
      ...falhasDeSempre(B, resposta),
      ...falhasDoSucesso(resposta, caso.destino),
      ...camposNaoDeclarados(caso, A, resposta),
    ];
  });
}

export function falhasDoSucesso({ desfecho }: Resposta, destino?: RegExp): string[] {
  const deuCerto = destino
    ? desfecho.tipo === 'redirecionou' && destino.test(desfecho.destino)
    : desfecho.tipo === 'respondeu' && (desfecho.valor as ActionResult<unknown> | undefined)?.ok === true;
  return deuCerto ? [] : [`controle de A: não deu certo: ${JSON.stringify(desfecho)}`];
}

/** Formulário a partir de pares campo → valor. */
export function formularioCom(campos: Record<string, string | File>): FormData {
  const fd = new FormData();
  for (const [campo, valor] of Object.entries(campos)) fd.append(campo, valor);
  return fd;
}
