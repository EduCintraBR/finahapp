/**
 * Varredura do código (EDU-90): toda página, rota e Server Action que existe em `src`, lida da árvore do TypeScript.
 * A prova compara esta lista com a lista de casos, nos dois sentidos: tela ou ação nova sem caso reprova o CI.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

export type Varredura = {
  /** `src/app/…/page.tsx`, e as outras partes de tela que rodam no servidor: `layout`, `loading`, `sitemap`… */
  paginas: string[];
  /** `src/app/…/route.ts#GET`: um item por método, porque um método novo num arquivo que já tem caso também é porta nova */
  rotas: string[];
  /** `arquivo#função`; dentro de outra função, `arquivo#inline1` */
  acoes: string[];
  /** o que a varredura não sabe listar, e por isso reprova */
  falhas: string[];
};

/**
 * Nomes de arquivo que o Next transforma em tela ou em arquivo público. `error` e `global-error` ficam de fora: são
 * obrigatoriamente `'use client'`, sem sessão nem banco.
 */
const TELA =
  /^src\/app\/(?:.*\/)?(?:page|layout|template|default|loading|(?:global-)?not-found|forbidden|unauthorized|(?:icon|apple-icon|opengraph-image|twitter-image)\d?|sitemap|robots|manifest)\.[jt]sx?$/;

const METODOS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

/** `raiz` é a pasta que contém `src`. */
export function varrer(raiz: string): Varredura {
  const achados: Varredura = { paginas: [], rotas: [], acoes: [], falhas: [] };
  const arquivos = existsSync(join(raiz, 'src')) ? readdirSync(join(raiz, 'src'), { recursive: true }) : [];
  for (const arquivo of arquivos.map((nome) => `src/${String(nome).replaceAll('\\', '/')}`).sort()) {
    if (!/\.[cm]?[jt]sx?$/.test(arquivo) || /\.(?:test|d)\.[cm]?tsx?$/.test(arquivo)) continue;
    const fonte = ts.createSourceFile(
      arquivo,
      readFileSync(join(raiz, arquivo), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    if (TELA.test(arquivo)) achados.paginas.push(arquivo);
    if (/^src\/app\/(?:.*\/)?route\.[jt]sx?$/.test(arquivo)) anotarRotas(fonte, achados);
    anotarAcoes(fonte, achados);
  }
  return achados;
}

function anotarRotas(fonte: ts.SourceFile, { rotas, falhas }: Varredura) {
  const metodos = exportados(fonte).filter(({ nome }) => nome === '*' || METODOS.includes(nome));
  if (metodos.length === 0) falhas.push(`${fonte.fileName}: rota sem método reconhecido`);
  for (const { nome } of metodos) {
    if (nome === '*') falhas.push(`${fonte.fileName}: export * esconde os métodos da rota`);
    else rotas.push(`${fonte.fileName}#${nome}`);
  }
}

function anotarAcoes(fonte: ts.SourceFile, { acoes, falhas }: Varredura) {
  if (usaServidor(fonte.statements)) {
    for (const { nome, funcao } of exportados(fonte)) {
      if (funcao) acoes.push(`${fonte.fileName}#${nome}`);
      else
        falhas.push(
          `${fonte.fileName}#${nome}: export de arquivo 'use server' que não é função declarada nele`,
        );
    }
  }
  let internas = 0;
  const visitar = (no: ts.Node) => {
    if (ts.isFunctionLike(no) && 'body' in no && no.body && ts.isBlock(no.body)) {
      if (usaServidor(no.body.statements)) acoes.push(`${fonte.fileName}#inline${++internas}`);
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
}

/** As diretivas são os textos soltos no começo do arquivo ou da função; `'use server'` pode não ser a primeira. */
function usaServidor(instrucoes: readonly ts.Statement[]): boolean {
  for (const instrucao of instrucoes) {
    if (!ts.isExpressionStatement(instrucao) || !ts.isStringLiteral(instrucao.expression)) return false;
    if (instrucao.expression.text === 'use server') return true;
  }
  return false;
}

type Exportado = { nome: string; funcao: boolean };

/** Tudo que o arquivo exporta em tempo de execução. Tipo não conta. */
function exportados(fonte: ts.SourceFile): Exportado[] {
  return fonte.statements.flatMap((no): Exportado[] => {
    if (ts.isExportDeclaration(no)) {
      if (no.isTypeOnly) return [];
      if (!no.exportClause || !ts.isNamedExports(no.exportClause)) return [{ nome: '*', funcao: false }];
      return no.exportClause.elements
        .filter((e) => !e.isTypeOnly)
        .map((e) => ({ nome: e.name.text, funcao: false }));
    }
    if (ts.isExportAssignment(no)) return [{ nome: 'default', funcao: ehFuncao(no.expression) }];
    const marcas = ts.canHaveModifiers(no) ? (ts.getModifiers(no) ?? []) : [];
    const tem = (marca: ts.SyntaxKind) => marcas.some((m) => m.kind === marca);
    if (!tem(ts.SyntaxKind.ExportKeyword) || tem(ts.SyntaxKind.DeclareKeyword)) return [];
    if (ts.isTypeAliasDeclaration(no) || ts.isInterfaceDeclaration(no)) return [];
    if (ts.isFunctionDeclaration(no)) {
      if (!no.body) return []; // assinatura de sobrecarga
      const nome = tem(ts.SyntaxKind.DefaultKeyword) ? 'default' : no.name!.text;
      return [{ nome, funcao: true }];
    }
    if (ts.isVariableStatement(no)) {
      return no.declarationList.declarations.flatMap((d) => nomesDe(d.name, ehFuncao(d.initializer)));
    }
    return [{ nome: ts.SyntaxKind[no.kind], funcao: false }];
  });
}

/** `const x = …` ou `const { GET, POST } = …` */
function nomesDe(nome: ts.BindingName, funcao: boolean): Exportado[] {
  if (ts.isIdentifier(nome)) return [{ nome: nome.text, funcao }];
  return nome.elements.flatMap((e) => (ts.isBindingElement(e) ? nomesDe(e.name, false) : []));
}

const ehFuncao = (no: ts.Expression | undefined): boolean =>
  no !== undefined && (ts.isArrowFunction(no) || ts.isFunctionExpression(no));

/** Compara nos dois sentidos, sem número fixo: o que existe sem caso e o caso de algo que sumiu. */
export function diferencas(existem: readonly string[], comCaso: readonly string[]): string[] {
  const casos = new Set(comCaso);
  return [
    ...existem.filter((item) => !casos.has(item)).map((item) => `sem caso: ${item}`),
    ...[...casos].filter((item) => !existem.includes(item)).map((item) => `caso sem item no código: ${item}`),
  ];
}

/** `…/[id]/page.tsx` → `…/[id]/page.tsx [id]`: um item por parte entre colchetes, inclusive `[...partes]`. */
export const parametrosDoCaminho = (arquivo: string): string[] =>
  [...arquivo.matchAll(/\[+(?:\.{3})?([^\][]+)\]/g)].map(([, nome]) => `${arquivo} [${nome}]`);
