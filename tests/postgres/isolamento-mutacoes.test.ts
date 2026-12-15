/**
 * A prova de isolamento reprova quando deve (EDU-90)? Roda as mesmas verificações de `isolamento-familias.test.ts` com
 * um defeito ligado, sem alterar `src/`, e cobra a falha certa.
 *
 * M1: o resolvedor devolve sempre o banco de B.
 *
 * E os pontos cegos do próprio arnês: ações falsas, erradas de propósito, que ele tem que acusar.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb } from '@/db/client';
import { createHouseholdResolver, type HouseholdResolver } from '@/db/household-db';
import { users } from '@/db/schema';
import {
  type CasoAcao,
  capturarConsole,
  controleDaAcao,
  controleDaPagina,
  recusasDaAcao,
  formularioCom,
  recusasDaPagina,
  type Resposta,
  vestigios,
} from './isolamento/arnes';
import { arquivarCartao, listaDeCartoes, paginaDoCartao } from './isolamento/casos-cartoes';
import { enviarFatura, mesmoArquivoNasDuas } from './isolamento/casos-importacao';
import { criarMundo, type Fixtura, type Mundo } from './isolamento/familias';

vi.mock('@/auth', async () => (await import('./isolamento/arnes')).simularAuth());
vi.mock('next/headers', async () => (await import('./isolamento/arnes')).simularHeaders());
vi.mock('next/cache', async () => (await import('./isolamento/arnes')).simularCache());
vi.mock('next/server', async (o) => (await import('./isolamento/arnes')).simularServer(o));
vi.mock('react/jsx-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));
vi.mock('react/jsx-dev-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));

const globais = globalThis as unknown as { __finahHouseholdResolver?: HouseholdResolver };

describe('mutações da prova de isolamento (EDU-90)', () => {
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

  describe('M1: resolvedor sempre devolve B', () => {
    async function ligarDefeito() {
      await globais.__finahHouseholdResolver?.closeAll();
      const real = createHouseholdResolver({ baseUrl: process.env.DATABASE_URL! });
      const { B } = mundo;
      globais.__finahHouseholdResolver = {
        ...real,
        getHouseholdDb: (sessao) =>
          real.getHouseholdDb({ ...sessao, householdId: B.ids.familia, dbName: B.dbName }),
      };
    }
    async function porPessoaDeAEmB() {
      const { A, B } = mundo;
      const { db, client } = createDb(new URL(`/${B.dbName}`, process.env.DATABASE_URL).toString(), {
        max: 1,
      });
      await db.insert(users).values({ id: A.ids.pessoa, name: 'A em B', email: A.email, passwordHash: '-' });
      await client.end({ timeout: 5 });
    }
    afterEach(async () => {
      await globais.__finahHouseholdResolver?.closeAll();
      delete globais.__finahHouseholdResolver;
      await mundo.recriar('B'); // com o defeito ligado, as ações de A gravam em B
    });

    it('sem o defeito, nenhuma falha', async () => {
      expect(await controleDaPagina(mundo, listaDeCartoes)).toEqual([]);
      expect(await recusasDaPagina(mundo, paginaDoCartao)).toEqual([]);
    });

    it('página sem id: acusa o marcador de B e a falta do conteúdo de A', async () => {
      await ligarDefeito();
      const falhas = await controleDaPagina(mundo, listaDeCartoes);
      expect(falhas).toContain('marcador de B em resposta: ZZB-cartao');
      expect(falhas).toContain('controle de A: a tela não mostra ZZA-cartao');
    });

    it('página do cartão: o id de B abre e o controle de A falha', async () => {
      await ligarDefeito();
      const recusas = await recusasDaPagina(mundo, paginaDoCartao);
      expect(recusas).toContain('[id] id de B: esperava 404, veio "respondeu"');
      expect(recusas).toContain('[id] marcador de B em resposta: ZZB-cartao');
      expect(await controleDaPagina(mundo, paginaDoCartao)).toContain('controle de A: não abriu ("404")');
    });

    // O autor é chave estrangeira: sem a pessoa de A no banco de B, a gravação cai no banco e o app devolve a falha
    // genérica, que também reprova.
    it.each([
      ['arquivar cartão', 'id cartaoLivre', arquivarCartao],
      ['importar fatura', 'cardId cartaoLivre', enviarFatura],
    ])('%s: a falha genérica não passa por recusa, e o controle de A falha', async (_nome, rotulo, caso) => {
      await ligarDefeito();
      expect(await recusasDaAcao(mundo, caso)).toContain(
        `[${rotulo}] resposta proibida: Não foi possível concluir agora`,
      );
      expect(await controleDaAcao(mundo, caso)).toContainEqual(
        expect.stringContaining('controle de A: não deu certo'),
      );
    });

    // Com a pessoa de A também no banco de B, nada segura a gravação: é a prova que tem que ver.
    it.each([
      ['arquivar cartão', 'id cartaoLivre', arquivarCartao],
      ['importar fatura', 'cardId cartaoLivre', enviarFatura],
    ])('%s: acusa o id de B aceito e o banco de B alterado', async (_nome, rotulo, caso) => {
      await ligarDefeito();
      await porPessoaDeAEmB();
      const recusas = await recusasDaAcao(mundo, caso);
      expect(recusas).toContainEqual(expect.stringContaining(`[${rotulo}] id de B aceito`));
      expect(recusas).toContain(`banco de B alterado: ${caso.muda.join()}`);
    });

    it('mesmo arquivo nas duas: acusa que A não consegue importar', async () => {
      await ligarDefeito();
      expect(await mesmoArquivoNasDuas(mundo)).toContainEqual(expect.stringContaining('A depois de B: '));
    });
  });

  describe('pontos cegos do arnês: ação falsa que passaria calada', () => {
    const falsa = (nome: string, caso: Partial<CasoAcao>): CasoAcao => ({
      acao: `tests/postgres/isolamento/acoes-falsas.ts#${nome}`,
      formulario: () => new FormData(),
      muda: [],
      ...caso,
    });

    it('a mesma id em dois campos: acusa o campo que a ação não confere', async () => {
      const caso = falsa('confereSoDe', {
        formulario: (f) => formularioCom({ de: f.ids.cartao, para: f.ids.cartao }),
      });
      const falhas = await recusasDaAcao(mundo, caso);
      expect(falhas).toEqual([expect.stringContaining('[para cartao] id de B aceito')]);
      expect(await controleDaAcao(mundo, caso)).toEqual([]);
    });

    it('o caso anterior arquivou a linha de A: a recusa acusa o id de B do mesmo jeito', async () => {
      const caso = falsa('confereSoDeEArquiva', {
        formulario: (f) => formularioCom({ de: f.ids.cartaoLivre, para: f.ids.cartao }),
        muda: ['credit_cards'],
      });
      expect(await controleDaAcao(mundo, caso)).toEqual([]);
      expect(await recusasDaAcao(mundo, caso)).toContainEqual(
        expect.stringContaining('[para cartao] id de B aceito'),
      );
    });

    it('UUID que não dá para trocar vira falha', async () => {
      const caso = falsa('confereSoDe', {
        formulario: (f) =>
          formularioCom({
            de: f.ids.cartao,
            para: f.ids.cartaoRepetido,
            [`lote:${randomUUID()}`]: '1',
          }),
      });
      expect(await recusasDaAcao(mundo, caso)).toEqual([
        '[para cartaoRepetido] id repetido nas duas não prova recusa',
        expect.stringMatching(/^\[lote:.*\] UUID sem par em B: /),
      ]);
    });

    it('campo lido e não declarado vira falha, e campo vazio conta como não enviado', async () => {
      const formulario = (f: Fixtura) => formularioCom({ de: f.ids.cartao, para: '' });
      expect(await controleDaAcao(mundo, falsa('confereSoDe', { formulario }))).toEqual([
        'campo lido e não declarado: para',
      ]);
      const semCampo = { para: 'motivo' };
      expect(await controleDaAcao(mundo, falsa('confereSoDe', { formulario, semCampo }))).toEqual([]);
    });

    it('ação que lê o formulário inteiro precisa listar os ids do esquema', async () => {
      const formulario = (f: Fixtura) => formularioCom({ de: f.ids.cartao });
      const semLista = ['a ação lê o formulário inteiro: o caso precisa de idsDoEsquema ou semIdNoEsquema'];
      expect(await controleDaAcao(mundo, falsa('leTudo', { formulario }))).toEqual(semLista);
      expect(await controleDaAcao(mundo, falsa('leTudo', { formulario, idsDoEsquema: [] }))).toEqual(
        semLista,
      );
      const semIdNoEsquema = 'motivo';
      expect(await controleDaAcao(mundo, falsa('leTudo', { formulario, semIdNoEsquema }))).toEqual([]);
      const idsDoEsquema = ['de', 'categoryId'];
      expect(await controleDaAcao(mundo, falsa('leTudo', { formulario, idsDoEsquema }))).toEqual([
        'id do esquema sem valor: categoryId',
      ]);
    });

    it('recusa que muda a conta de A no central é acusada, e o molde desfaz a mudança', async () => {
      const formulario = (f: Fixtura) => formularioCom({ id: f.ids.cartao });
      const caso = falsa('recusaEMudaCentral', { formulario });
      const original = (await mundo.resumo()).centralSemB;
      expect(await recusasDaAcao(mundo, caso)).toContain('central fora de B: mudou [accounts], esperado []');
      expect((await mundo.resumo()).centralSemB).not.toEqual(original);
      await mundo.recriar('A');
      expect((await mundo.resumo()).centralSemB).toEqual(original);
    });

    it('valor de B logo depois de uma quebra de linha é achado', () => {
      const vazia = {
        propriedades: [],
        console: [],
        revalidados: [],
        campos: { nomes: new Set(), todos: false },
      };
      const resposta = { ...vazia, desfecho: { tipo: 'respondeu', valor: '\n7.654,31' } } as Resposta;
      expect(vestigios(mundo.B, resposta)).toEqual(['resposta: valor 765431']);
    });
  });
});
