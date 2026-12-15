/**
 * Prova de isolamento entre duas Famílias (EDU-90): páginas e Server Actions de verdade, em processo, contra
 * Postgres 16 e conectadas como `finah_app`. O fixture está em `isolamento/familias.ts`, o arnês em `isolamento/arnes.ts`
 * e os casos em `isolamento/casos-*.ts`.
 * Que nenhuma página ou rota ficou sem caso, quem confere é `isolamento-varredura.test.ts`.
 *
 * Etapas 1 e 2: todas as páginas e rotas, e duas ações (arquivar cartão e importar fatura).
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
  nomeDoCaso,
  recusasDaAcao,
  recusasDaPagina,
  vestigios,
} from './isolamento/arnes';
import { arquivarCartao, arquivarCartaoRepetido, paginaDoCartao } from './isolamento/casos-cartoes';
import { enviarFatura, mesmoArquivoNasDuas } from './isolamento/casos-importacao';
import { PAGINAS } from './isolamento/casos-paginas';
import { ROTAS, TOKEN_DE_SAUDE } from './isolamento/casos-rotas';
import { criarMundo, type Mundo } from './isolamento/familias';

vi.mock('@/auth', async () => (await import('./isolamento/arnes')).simularAuth());
vi.mock('next-auth', async () => (await import('./isolamento/arnes')).simularNextAuth());
vi.mock('next/headers', async () => (await import('./isolamento/arnes')).simularHeaders());
vi.mock('next/cache', async () => (await import('./isolamento/arnes')).simularCache());
vi.mock('next/server', async (o) => (await import('./isolamento/arnes')).simularServer(o));
vi.mock('react/jsx-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));
vi.mock('react/jsx-dev-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));

const paginas = PAGINAS.map((caso) => [nomeDoCaso(caso), caso] as const);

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
        for (const marca of ['ZZB-cartao', 'ZZB-compra', B.ids.cartao, 'valor 924019', 'valor 765431']) {
          expect(achados).toContain(`${lugar}: ${marca}`);
        }
      }
    });
  });

  describe('recusas: id de B na sessão de A', () => {
    // Quem troca id declara algum parâmetro com chave do fixture que não seja repetida nas duas.
    it.each(paginas)('%s', async (_nome, caso) => {
      if (idsParaTrocar(mundo, caso).length === 0) return;
      expect(await recusasDaPagina(mundo, caso)).toEqual([]);
    });
    it('arquivar cartão', async () => {
      expect(await recusasDaAcao(mundo, arquivarCartao)).toEqual([]);
    });
    it('importar fatura', async () => {
      expect(await recusasDaAcao(mundo, enviarFatura)).toEqual([]);
    });
  });

  describe('controles: o mesmo caso com os ids de A funciona', () => {
    it.each(paginas)('%s', async (_nome, caso) => {
      expect(await controleDaPagina(mundo, caso)).toEqual([]);
    });
    it.each([
      ['arquivar cartão', arquivarCartao],
      ['arquivar cartão com o mesmo UUID nas duas', arquivarCartaoRepetido],
      ['importar fatura', enviarFatura],
    ])('%s', async (_nome, caso) => {
      expect(await controleDaAcao(mundo, caso)).toEqual([]);
    });
    it('o mesmo OFX entra nas duas Famílias, e a repetição é recusada só em quem já tem', async () => {
      expect(await mesmoArquivoNasDuas(mundo)).toEqual([]);
    });
  });

  it('a moldura do app mostra o nome de A, do central, e nada de B', async () => {
    const { A, B } = mundo;
    const falhas = await comparandoBancos(mundo, {}, async () => {
      const resposta = await abrirPagina(A, B, 'src/app/(app)/layout.tsx');
      expect(String((resposta.desfecho as { valor?: unknown }).valor)).toContain('ZZA-pessoa');
      return vestigios(B, resposta);
    });
    expect(falhas).toEqual([]);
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

  describe('rotas: sem dado de Família nenhuma', () => {
    beforeAll(() => void vi.stubEnv('OPS_HEALTH_TOKEN', TOKEN_DE_SAUDE));
    afterAll(() => void vi.unstubAllEnvs());
    it.each(ROTAS.map((caso) => [caso.nome, caso] as const))('%s', async (_nome, caso) => {
      expect(await controleDaRota(mundo, caso)).toEqual([]);
    });
  });
});
