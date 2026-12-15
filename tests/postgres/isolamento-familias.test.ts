/**
 * Prova de isolamento entre duas Famílias (EDU-90): páginas e Server Actions de verdade, em processo, contra
 * Postgres 16 e conectadas como `finah_app`. O fixture está em `isolamento/familias.ts`, o arnês em `isolamento/arnes.ts`
 * e os casos em `isolamento/casos-*.ts`.
 *
 * Primeira etapa: infraestrutura e três casos (página do cartão, arquivar cartão e importar fatura).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ROLES } from '@/db/roles';
import {
  abrirPagina,
  capturarConsole,
  controleDaAcao,
  controleDaPagina,
  recusasDaAcao,
  recusasDaPagina,
  vestigios,
} from './isolamento/arnes';
import {
  arquivarCartao,
  arquivarCartaoRepetido,
  listaDeCartoes,
  paginaDoCartao,
  paginaDoCartaoRepetido,
} from './isolamento/casos-cartoes';
import { enviarFatura, mesmoArquivoNasDuas } from './isolamento/casos-importacao';
import { criarMundo, type Mundo } from './isolamento/familias';

vi.mock('@/auth', async () => (await import('./isolamento/arnes')).simularAuth());
vi.mock('next/headers', async () => (await import('./isolamento/arnes')).simularHeaders());
vi.mock('next/cache', async () => (await import('./isolamento/arnes')).simularCache());
vi.mock('next/server', async (o) => (await import('./isolamento/arnes')).simularServer(o));
vi.mock('react/jsx-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));
vi.mock('react/jsx-dev-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));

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
    it('página do cartão', async () => {
      expect(await recusasDaPagina(mundo, paginaDoCartao)).toEqual([]);
    });
    it('arquivar cartão', async () => {
      expect(await recusasDaAcao(mundo, arquivarCartao)).toEqual([]);
    });
    it('importar fatura', async () => {
      expect(await recusasDaAcao(mundo, enviarFatura)).toEqual([]);
    });
  });

  describe('controles: o mesmo caso com os ids de A funciona', () => {
    it.each([
      ['lista de cartões', listaDeCartoes],
      ['página do cartão', paginaDoCartao],
      ['página do cartão com o mesmo UUID nas duas', paginaDoCartaoRepetido],
    ])('%s', async (_nome, caso) => {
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
});
