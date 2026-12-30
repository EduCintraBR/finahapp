/**
 * Prova de isolamento entre duas Famílias (EDU-90): páginas e Server Actions de verdade, em processo, contra
 * Postgres 16 e conectadas como `finah_app`. O fixture está em `isolamento/familias.ts`, o arnês em `isolamento/arnes.ts`
 * e os casos em `isolamento/casos-*.ts`.
 * Que nenhuma página, rota ou ação ficou sem caso, quem confere é `isolamento-varredura.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ROLES } from '@/db/roles';
import {
  abrirPagina,
  capturarConsole,
  comparandoBancos,
  controleDaAcao,
  controleDaPagina,
  controleDaRota,
  idsParaTrocar,
  nomeDaAcao,
  nomeDoCaso,
  recusasDaAcao,
  recusasDaPagina,
  trocaAlgumId,
  vestigios,
} from './isolamento/arnes';
import { ACOES } from './isolamento/casos-acoes';
import { paginaDoCartao } from './isolamento/casos-cartoes';
import {
  ENVIOS,
  linhaDeForaNaoConta,
  LINHAS_DE_FORA,
  mesmoArquivoNasDuas,
  NADA_A_FAZER,
  sugestoesSoDeA,
} from './isolamento/casos-importacao';
import { PAGINAS } from './isolamento/casos-paginas';
import { ROTAS, ROTAS_DA_FAMILIA, TOKEN_DE_SAUDE } from './isolamento/casos-rotas';
import {
  segredoDeBNaoServe,
  SEGREDOS_TROCADOS,
  sessaoNaoAbre,
  SESSOES_BARRADAS,
} from './isolamento/casos-seguranca';
import { acoesAoMesmoTempo, nomeDoPar, PARES, telasAoMesmoTempo } from './isolamento/concorrencia';
import { criarMundo, type Mundo } from './isolamento/familias';

vi.mock('@/auth', async () => (await import('./isolamento/arnes')).simularAuth());
// A fonte é trocada na compilação do Next; fora dela, o módulo não é uma função.
vi.mock('next/font/local', () => ({ default: () => ({ variable: '' }) }));
vi.mock('next-auth', async () => (await import('./isolamento/arnes')).simularNextAuth());
vi.mock('next/headers', async () => (await import('./isolamento/arnes')).simularHeaders());
vi.mock('next/cache', async () => (await import('./isolamento/arnes')).simularCache());
vi.mock('next/server', async (o) => (await import('./isolamento/arnes')).simularServer(o));
vi.mock('react/jsx-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));
vi.mock('react/jsx-dev-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));

/** As rotas com dado da Família (EDU-30) passam pelas mesmas provas das páginas. */
const TELAS = [...PAGINAS, ...ROTAS_DA_FAMILIA];
const paginas = TELAS.map((caso) => [nomeDoCaso(caso), caso] as const);
const acoes = ACOES.map((caso) => [nomeDaAcao(caso), caso] as const);

describe('isolamento entre duas Famílias (EDU-90)', () => {
  let mundo: Mundo;
  let soltarConsole = () => {};

  beforeAll(async () => {
    mundo = await criarMundo();
    soltarConsole = capturarConsole();
  }, 120_000);
  afterAll(async () => {
    soltarConsole();
    await mundo?.encerrar();
  });

  describe('a própria prova', () => {
    it('o app usa o resolvedor e o papel da produção', async () => {
      const usuario = new URL(process.env.DATABASE_URL!).username;
      expect(usuario).toBe(ROLES.app);
      expect(new URL(process.env.CENTRAL_DATABASE_URL!).username).toBe(ROLES.app);
    });

    it('os marcadores de B aparecem quando a própria B abre a página dela', async () => {
      const { B } = mundo;
      const resposta = await abrirPagina(B, B, paginaDoCartao.arquivo, { id: B.ids.cartao });
      const achados = vestigios(B, resposta);
      // Texto, id e valor, no HTML e nas propriedades: sem isso, "não achei marcador de B" não prova nada.
      for (const lugar of ['resposta', 'propriedades']) {
        for (const marca of ['ZZB-cartao', 'ZZB-compra', B.ids.cartao, 'valor 2924021', 'valor 765431']) {
          expect(achados).toContain(`${lugar}: ${marca}`);
        }
      }
    });
  });

  describe('recusas: id de B na sessão de A', () => {
    // Página com `[` no caminho e sem caso aqui reprova em isolamento-varredura.test.ts.
    it.each(paginas.filter(([, caso]) => trocaAlgumId(caso)))('%s', async (_nome, caso) => {
      expect(await recusasDaPagina(mundo, caso)).toEqual([]);
    });
    it('toda página com id para trocar está na lista acima', () => {
      const comTroca = TELAS.filter((caso) => idsParaTrocar(mundo, caso).length > 0);
      expect(comTroca.length).toBeGreaterThan(0);
      expect(TELAS.filter(trocaAlgumId).map(nomeDoCaso)).toEqual(comTroca.map(nomeDoCaso));
    });
    const comId = acoes.filter(([, caso]) => !caso.semId);
    it.each(comId.filter(([, { acao }]) => !(acao in NADA_A_FAZER)))('%s', async (_nome, caso) => {
      expect(await recusasDaAcao(mundo, caso)).toEqual([]);
    });
    it('só estas quatro ações respondem "nada a fazer": outra pede nova decisão', () => {
      expect(Object.keys(NADA_A_FAZER).sort()).toEqual(
        ['acceptAllAccountAction', 'acceptAllAction', 'createAllAccountAction', 'createAllAction'].map(
          (funcao) => `src/app/(app)/importacoes/actions.ts#${funcao}`,
        ),
      );
    });
    it.each(comId.filter(([, { acao }]) => acao in NADA_A_FAZER))(
      '%s: nada a fazer, e nada muda',
      async (_nome, caso) => {
        const resposta = { tipo: 'respondeu', valor: { ok: true, data: NADA_A_FAZER[caso.acao] } };
        const falhas = await recusasDaAcao(mundo, caso);
        // Uma falha só, e exatamente esta: banco alterado, marcador de B ou resposta diferente reprovam.
        expect(falhas.map((f) => f.replace(/^\[batchId \w+\] /, ''))).toEqual([
          `id de B aceito: ${JSON.stringify(resposta)}`,
        ]);
      },
    );
  });

  describe('controles: o mesmo caso com os ids de A funciona', () => {
    it.each(paginas)('%s', async (_nome, caso) => {
      expect(await controleDaPagina(mundo, caso)).toEqual([]);
    });
    it.each(acoes)('%s', async (_nome, caso) => {
      expect(await controleDaAcao(mundo, caso)).toEqual([]);
    });
  });

  describe('importação', () => {
    it.each(ENVIOS.map((caso) => [nomeDaAcao(caso), caso] as const))(
      'o mesmo arquivo entra nas duas Famílias, e a repetição é recusada só em quem já tem: %s',
      async (_nome, caso) => {
        expect(await mesmoArquivoNasDuas(mundo, caso)).toEqual([]);
      },
    );
    it.each(LINHAS_DE_FORA.map((caso) => [caso.nome, caso] as const))(
      'ignorar as marcadas, linha de fora não conta: %s',
      async (_nome, caso) => {
        expect(await linhaDeForaNaoConta(mundo, caso)).toEqual([]);
      },
    );
    it('as sugestões de A só apontam para A', async () => {
      expect(await sugestoesSoDeA(mundo)).toEqual([]);
    });
  });

  describe('o que só B sabe não serve para A', () => {
    it.each(SEGREDOS_TROCADOS.map((caso) => [caso.nome, caso] as const))('%s', async (_nome, caso) => {
      expect(await segredoDeBNaoServe(mundo, caso)).toEqual([]);
    });
  });

  describe('sessão que não vale não abre Família nenhuma', () => {
    it.each(SESSOES_BARRADAS.map((caso) => [caso.nome, caso] as const))('%s', async (_nome, caso) => {
      expect(await sessaoNaoAbre(mundo, caso)).toEqual([]);
    });
  });

  it('a primeira tela do dia gera os fixos e os benefícios só no banco de A', async () => {
    await mundo.recriar('A');
    const { A, B } = mundo;
    const muda = ['audit_log', 'installment_plans', 'invoice_items', 'transactions'];
    const falhas = await comparandoBancos(mundo, { muda }, async () =>
      vestigios(B, await abrirPagina(A, B, 'src/app/(app)/(inicio)/page.tsx')),
    );
    expect(falhas).toEqual([]);
  });

  describe('as duas ao mesmo tempo', () => {
    it('dez telas juntas: cada uma vê o que é seu, também com o mesmo UUID', async () => {
      expect(await telasAoMesmoTempo(mundo)).toEqual([]);
    });
    it.each(PARES.map((par) => [nomeDoPar(par), par] as const))(
      'uma ação de cada, e cada uma muda só o próprio banco: %s',
      async (_nome, par) => {
        expect(await acoesAoMesmoTempo(mundo, par)).toEqual([]);
      },
    );
  });

  describe('rotas: sem dado de Família nenhuma', () => {
    beforeAll(() => void vi.stubEnv('OPS_HEALTH_TOKEN', TOKEN_DE_SAUDE));
    afterAll(() => void vi.unstubAllEnvs());
    it.each(ROTAS.map((caso) => [caso.nome, caso] as const))('%s', async (_nome, caso) => {
      expect(await controleDaRota(mundo, caso)).toEqual([]);
    });
  });
});
