/**
 * Nenhuma página, rota ou ação fica fora da prova de isolamento (EDU-90). Não usa banco: lê `src` e compara com as listas de
 * casos, nos dois sentidos.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CasoPagina, casoVazio, nomeDaAcao, nomeDoCaso, trocavel } from './isolamento/arnes';
import { ACOES, ACOES_DISPENSADAS } from './isolamento/casos-acoes';
import { PAGINAS, PAGINAS_DISPENSADAS, PARAMETRO_SEM_ID } from './isolamento/casos-paginas';
import { ROTAS, ROTAS_DISPENSADAS } from './isolamento/casos-rotas';
import { diferencas, parametrosDoCaminho, varrer } from './isolamento/varredura';

const paginasComCaso = [...PAGINAS.map((c) => c.arquivo), ...Object.keys(PAGINAS_DISPENSADAS)];
const rotasComCaso = [...ROTAS.map((c) => c.rota), ...Object.keys(ROTAS_DISPENSADAS)];
/** Parte entre colchetes do caminho que algum caso troca pelo id de B. */
const parametrosTrocados = (casos: CasoPagina[]) =>
  casos.flatMap(({ arquivo, parametros = {} }) =>
    Object.entries(parametros).flatMap(([nome, de]) => (trocavel(de) ? [`${arquivo} [${nome}]`] : [])),
  );
const parametrosComMotivo = Object.entries(PARAMETRO_SEM_ID).flatMap(([arquivo, motivos]) =>
  Object.entries(motivos).flatMap(([nome, motivo]) => (motivo.trim() ? [`${arquivo} [${nome}]`] : [])),
);
const semProva = (paginas: string[], casos: CasoPagina[]) =>
  diferencas(paginas.filter((arquivo) => !(arquivo in PAGINAS_DISPENSADAS)).flatMap(parametrosDoCaminho), [
    ...parametrosTrocados(casos),
    ...parametrosComMotivo,
  ]);
const acoesComCaso = [...ACOES.map((c) => c.acao), ...Object.keys(ACOES_DISPENSADAS)];

describe('varredura: tudo que existe tem caso (EDU-90)', () => {
  const existe = varrer(process.cwd());

  it('a varredura entende todos os arquivos', () => {
    expect(existe.falhas).toEqual([]);
  });
  it('toda página tem caso ou motivo', () => {
    expect(diferencas(existe.paginas, paginasComCaso)).toEqual([]);
  });
  it('toda rota tem caso ou motivo', () => {
    expect(diferencas(existe.rotas, rotasComCaso)).toEqual([]);
  });
  it('toda ação tem caso ou motivo', () => {
    expect(diferencas(existe.acoes, acoesComCaso)).toEqual([]);
  });

  it('todo parâmetro do caminho tem caso com id que dá para trocar, ou motivo (EDU-150)', () => {
    expect(semProva(existe.paginas, PAGINAS)).toEqual([]);
    const trocados = parametrosTrocados(PAGINAS);
    expect(parametrosComMotivo.filter((parametro) => trocados.includes(parametro))).toEqual([]);
  });
  it.each([
    ['valor fixo', { id: { fixo: '1' } }],
    ['id repetido nas duas Famílias', { id: 'cartaoRepetido' }],
    ['nenhum parâmetro', undefined],
  ] as const)('caso só com %s não vale como prova do parâmetro', (_nome, parametros) => {
    const arquivo = 'src/app/(app)/nova/[id]/page.tsx';
    const acusa = (caso: CasoPagina) => semProva([...existe.paginas, arquivo], [...PAGINAS, caso]);
    expect(acusa({ arquivo, parametros })).toEqual([`sem caso: ${arquivo} [id]`]);
    expect(acusa({ arquivo, parametros: { id: 'cartao' } })).toEqual([]);
  });
  it('cada parte entre colchetes conta', () => {
    expect(parametrosDoCaminho('a/[id]/b/[...partes]/[[...resto]]/page.tsx')).toEqual(
      ['id', 'partes', 'resto'].map((nome) => `a/[id]/b/[...partes]/[[...resto]]/page.tsx [${nome}]`),
    );
  });

  it('todo caso declara o que a tela mostra, ou por que não mostra nada', () => {
    expect(PAGINAS.filter(casoVazio).map(nomeDoCaso)).toEqual([]);
  });
  it('cada caso tem nome próprio, e nenhum item está nos casos e nas dispensas', () => {
    const nomes = [...PAGINAS.map(nomeDoCaso), ...ROTAS.map((c) => c.nome), ...ACOES.map(nomeDaAcao)];
    expect(nomes.filter((nome, i) => nomes.indexOf(nome) !== i)).toEqual([]);
    expect(PAGINAS.filter((c) => c.arquivo in PAGINAS_DISPENSADAS)).toEqual([]);
    expect(ROTAS.filter((c) => c.rota in ROTAS_DISPENSADAS)).toEqual([]);
    expect(ACOES.filter((c) => c.acao in ACOES_DISPENSADAS)).toEqual([]);
  });
  it('as páginas dispensadas são só estas (EDU-211)', () => {
    // Trocar um caso por dispensa muda esta lista, e a mudança passa pela revisão do Arquiteto e da Cibersecurity.
    expect(Object.keys(PAGINAS_DISPENSADAS).sort()).toEqual(['src/app/privacy/page.tsx']);
  });

  it('M5: página, rota e ação novas sem caso são acusadas pelo nome', () => {
    const raiz = mkdtempSync(join(tmpdir(), 'edu90-'));
    const novos = {
      'src/app/(app)/nova/page.tsx': `export default function Nova() {
        async function salvar() { 'use server'; }
        return <form action={salvar} />;
      }`,
      'src/app/(app)/nova/opengraph-image.tsx': 'export default function Imagem() {}',
      'src/app/(app)/nova/error.tsx': `'use client'; export default function Erro() {}`,
      'src/app/api/nova/route.ts': 'export const GET = async () => new Response(); export function POST() {}',
      'src/app/(app)/nova/actions.ts': `'use server';
        import 'server-only';
        export type Tipo = string;
        export async function criar() {}
        export const apagar = async () => {};
        export { outra } from './outra';`,
    };
    try {
      for (const [arquivo, conteudo] of Object.entries(novos)) {
        mkdirSync(dirname(join(raiz, arquivo)), { recursive: true });
        writeFileSync(join(raiz, arquivo), conteudo);
      }
      const extra = varrer(raiz);
      expect(diferencas([...existe.paginas, ...extra.paginas], paginasComCaso)).toEqual([
        'sem caso: src/app/(app)/nova/opengraph-image.tsx',
        'sem caso: src/app/(app)/nova/page.tsx',
      ]);
      expect(diferencas([...existe.rotas, ...extra.rotas], rotasComCaso)).toEqual([
        'sem caso: src/app/api/nova/route.ts#GET',
        'sem caso: src/app/api/nova/route.ts#POST',
      ]);
      expect(diferencas([...existe.acoes, ...extra.acoes], acoesComCaso)).toEqual([
        'sem caso: src/app/(app)/nova/actions.ts#criar',
        'sem caso: src/app/(app)/nova/actions.ts#apagar',
        'sem caso: src/app/(app)/nova/page.tsx#inline1',
      ]);
      expect(extra.falhas).toEqual([expect.stringContaining('src/app/(app)/nova/actions.ts#outra')]);
    } finally {
      rmSync(raiz, { recursive: true });
    }
    // E o contrário: a página sumiu e o caso ficou.
    const [primeira, ...resto] = existe.paginas;
    expect(diferencas(resto, paginasComCaso)).toEqual([`caso sem item no código: ${primeira}`]);
  });
});
