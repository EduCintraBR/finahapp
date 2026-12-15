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
};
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

export const simularAuth = () => ({
  auth: async () => ({ user: { id: pedidoAtual().contaId }, sessionVersion: 1 }),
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

type Resposta = { desfecho: Desfecho; propriedades: string[]; console: string[]; revalidados: string[] };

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
  };
  const desfecho = await pedidos.run(pedido, async () => {
    try {
      return await fn();
    } catch (erro) {
      return desfechoDoErro(erro);
    }
  });
  const { propriedades, console: linhas, revalidados } = pedido;
  return { desfecho, propriedades, console: linhas, revalidados };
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
    const completo = new FormData();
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
  const limpar = (texto: string) =>
    (enviado ? texto.replaceAll(enviado, '<id enviado>') : texto).toLowerCase();
  const { desfecho, ...resto } = resposta;
  const lugares = { resposta: JSON.stringify(desfecho), ...resto };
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

/** Compara os bancos antes e depois de `fn`. `mudaEmA` são as únicas tabelas de A que podem, e têm que, mudar. */
export async function comparandoBancos(
  mundo: Mundo,
  mudaEmA: readonly string[],
  fn: () => Promise<string[]>,
): Promise<string[]> {
  const antes = await mundo.resumo();
  const falhas = await fn();
  const depois = await mundo.resumo();
  const emA = tabelasAlteradas(antes.A, depois.A);
  if (emA.join() !== [...mudaEmA].sort().join()) {
    falhas.push(`banco de A: mudou [${emA.join()}], esperado [${[...mudaEmA].sort().join()}]`);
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
  return comparandoBancos(mundo, [], async () => {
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
  return comparandoBancos(mundo, [], async () => {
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
  /** um formulário válido da Família; o arnês cria as variantes com id de B e id inexistente */
  formulario: (f: Fixtura) => FormData;
  /** destino do redirecionamento quando dá certo; ausente = a ação devolve `ok: true` */
  destino?: RegExp;
  /** tabelas de A que mudam quando dá certo, e só elas */
  muda: string[];
};

/** Uma variante por UUID de A que aparece no formulário, no valor ou no nome do campo. */
function trocas(formulario: FormData, a: Fixtura, b: Fixtura) {
  const campos = [...formulario];
  return (Object.keys(a.ids) as Chave[]).flatMap((chave) => {
    const de = a.ids[chave];
    if (de === b.ids[chave]) return [];
    const citam = campos.filter(([campo, valor]) => campo.includes(de) || String(valor).includes(de));
    if (citam.length === 0) return [];
    const com = (para: string) => {
      const fd = new FormData();
      for (const [campo, valor] of campos) {
        const nome = campo.replaceAll(de, para);
        if (typeof valor === 'string') fd.append(nome, valor.replaceAll(de, para));
        else fd.append(nome, valor);
      }
      return fd;
    };
    return [{ chave, comB: com(b.ids[chave]), comInexistente: com(ID_INEXISTENTE) }];
  });
}

const recusou = (d: Desfecho) =>
  d.tipo === 'respondeu' && (d.valor as ActionResult<unknown> | undefined)?.ok === false;

/** Cada id de B no formulário = `ok: false`, idêntico a um id que não existe. Nem A nem B mudam. */
export async function recusasDaAcao(mundo: Mundo, caso: CasoAcao): Promise<string[]> {
  const { A, B } = mundo;
  return comparandoBancos(mundo, [], async () => {
    const falhas: string[] = [];
    const variantes = trocas(caso.formulario(A), A, B);
    if (variantes.length === 0) falhas.push('caso sem id para trocar');
    for (const { chave, comB, comInexistente } of variantes) {
      const deB = await chamarAcao(A, B, caso.acao, comB);
      const inexistente = await chamarAcao(A, B, caso.acao, comInexistente);
      const problemas = falhasDeSempre(B, deB, B.ids[chave]);
      if (!recusou(deB.desfecho)) problemas.push(`id de B aceito: ${JSON.stringify(deB.desfecho)}`);
      if (!mesmaResposta(deB, B.ids[chave], inexistente, ID_INEXISTENTE)) {
        problemas.push('id de B responde diferente de id inexistente');
      }
      falhas.push(...problemas.map((p) => `[${chave}] ${p}`));
    }
    return falhas;
  });
}

/** O formulário de A dá certo, muda só o que o caso declara e não toca em B. Parte de A recriada do molde. */
export async function controleDaAcao(mundo: Mundo, caso: CasoAcao): Promise<string[]> {
  await mundo.recriar('A');
  const { A, B } = mundo;
  return comparandoBancos(mundo, caso.muda, async () => {
    const resposta = await chamarAcao(A, B, caso.acao, caso.formulario(A));
    return [...falhasDeSempre(B, resposta), ...falhasDoSucesso(resposta, caso.destino)];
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
