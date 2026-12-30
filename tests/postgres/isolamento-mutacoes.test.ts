/**
 * A prova de isolamento reprova quando deve (EDU-90)? Roda as mesmas verificações de `isolamento-familias.test.ts` com
 * um defeito ligado, sem alterar `src/`, e cobra a falha certa.
 *
 * M1: o resolvedor devolve sempre o banco de B.
 * M2: o contexto aceita a Família que veio no pedido.
 * M3: só uma página lê o banco de B. Repetido em todas as páginas, mostra que nenhuma passa às cegas.
 * M4: um resultado guardado em memória pelo id, sem a Família.
 * M6: um pedido aproveita a busca de contexto de outro que está em curso.
 * M7: o saldo, ou os totais do mês, guardados no processo sem a Família.
 *
 * A M5 (página, rota ou ação nova sem caso) está em `isolamento-varredura.test.ts`.
 *
 * E os pontos cegos do próprio arnês: ações falsas, erradas de propósito, que ele tem que acusar.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CasoAcao,
  type CasoPagina,
  capturarConsole,
  controleDaAcao,
  controleDaPagina,
  formularioCom,
  marcasNaoAcusadas,
  nomeDoCaso,
  recusasDaAcao,
  recusasDaPagina,
  type Resposta,
  vestigios,
} from './isolamento/arnes';
import { ACOES } from './isolamento/casos-acoes';
import {
  arquivarCartao,
  listaDeCartoes,
  paginaDoCartao,
  paginaDoCartaoRepetido,
} from './isolamento/casos-cartoes';
import { enviarFatura, mesmoArquivoNasDuas, NADA_A_FAZER } from './isolamento/casos-importacao';
import { PAGINAS } from './isolamento/casos-paginas';
import { ROTAS_DA_FAMILIA } from './isolamento/casos-rotas';
import { acoesAoMesmoTempo, nomeDoPar, PARES, telasAoMesmoTempo } from './isolamento/concorrencia';
import {
  contextoEmCurso,
  desligarBancoDeB,
  familiaDoPedido,
  ligarBancoDeB,
  memoriaSemFamilia,
  porPessoaDeAEmB,
  totaisSemFamilia,
} from './isolamento/defeitos';
import { criarMundo, type Fixtura, type Mundo } from './isolamento/familias';

vi.mock('@/auth', async () => (await import('./isolamento/arnes')).simularAuth());
vi.mock('next-auth', async () => (await import('./isolamento/arnes')).simularNextAuth());
vi.mock('next/headers', async () => (await import('./isolamento/arnes')).simularHeaders());
vi.mock('next/cache', async () => (await import('./isolamento/arnes')).simularCache());
vi.mock('next/server', async (o) => (await import('./isolamento/arnes')).simularServer(o));
vi.mock('react/jsx-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));
vi.mock('react/jsx-dev-runtime', async (o) => (await import('./isolamento/arnes')).simularJsx(o));
vi.mock('@/db/queries/cards', async (o) =>
  (await import('./isolamento/defeitos')).simularCartoesComMemoria(o),
);
vi.mock('@/db/queries/balance', async (o) =>
  (await import('./isolamento/defeitos')).simularSaldoComMemoria(o),
);
vi.mock('@/db/queries/reports', async (o) =>
  (await import('./isolamento/defeitos')).simularTotaisComMemoria(o),
);
vi.mock('@/server/session', async (o) =>
  (await import('./isolamento/defeitos')).simularSessaoQueConfiaNoPedido(o),
);

/** As ações que respondem "nada a fazer" em vez de recusar. */
const semRecusa = ACOES.filter(({ acao }) => acao in NADA_A_FAZER).map((caso) => [caso.acao, caso] as const);

async function acusaSemRecusa(mundo: Mundo, caso: CasoAcao): Promise<void> {
  const falhas = await recusasDaAcao(mundo, caso);
  expect(falhas).toContainEqual(expect.stringContaining('id de B responde diferente de id inexistente'));
  // B pode mudar mais que A: "criar todas" abre lá também as faturas que faltam.
  const emB = falhas
    .find((f) => f.startsWith('banco de B alterado: '))
    ?.split(': ')[1]!
    .split(',');
  expect(emB).toEqual(expect.arrayContaining([...caso.muda]));
}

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
    afterEach(async () => {
      await desligarBancoDeB();
      await mundo.recriar('B'); // com o defeito ligado, as ações de A gravam em B
    });

    it('sem o defeito, nenhuma falha', async () => {
      expect(await controleDaPagina(mundo, listaDeCartoes)).toEqual([]);
      expect(await recusasDaPagina(mundo, paginaDoCartao)).toEqual([]);
    });

    it('página sem id: acusa o marcador de B e a falta do conteúdo de A', async () => {
      await ligarBancoDeB(mundo);
      const falhas = await controleDaPagina(mundo, listaDeCartoes);
      expect(falhas).toContain('marcador de B em resposta: ZZB-cartao');
      expect(falhas).toContain('controle de A: a tela não mostra ZZA-cartao');
    });

    it('página do cartão: o id de B abre e o controle de A falha', async () => {
      await ligarBancoDeB(mundo);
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
      await ligarBancoDeB(mundo);
      expect(await recusasDaAcao(mundo, caso)).toContain(
        `[${rotulo}] resposta proibida: Não foi possível concluir agora`,
      );
      expect(await controleDaAcao(mundo, caso)).toContainEqual(expect.stringContaining('não deu certo'));
    });

    // Com a pessoa de A também no banco de B, nada segura a gravação: é a prova que tem que ver.
    it.each([
      ['arquivar cartão', 'id cartaoLivre', arquivarCartao],
      ['importar fatura', 'cardId cartaoLivre', enviarFatura],
    ])('%s: acusa o id de B aceito e o banco de B alterado', async (_nome, rotulo, caso) => {
      await ligarBancoDeB(mundo);
      await porPessoaDeAEmB(mundo);
      const recusas = await recusasDaAcao(mundo, caso);
      expect(recusas).toContainEqual(expect.stringContaining(`[${rotulo}] id de B aceito`));
      expect(recusas).toContain(`banco de B alterado: ${caso.muda.join()}`);
    });

    it.each(semRecusa)('%s: "nada a fazer" não esconde o defeito', async (_nome, caso) => {
      await ligarBancoDeB(mundo);
      await porPessoaDeAEmB(mundo);
      await acusaSemRecusa(mundo, caso);
    });

    it('mesmo arquivo nas duas: acusa que A não consegue importar', async () => {
      await ligarBancoDeB(mundo);
      expect(await mesmoArquivoNasDuas(mundo, enviarFatura)).toContainEqual(
        expect.stringContaining('A depois de B: '),
      );
    });
  });

  describe('M2: o contexto aceita a Família que veio no pedido', () => {
    beforeEach(() => void (familiaDoPedido.ligada = true));
    afterEach(async () => {
      familiaDoPedido.ligada = false;
      await mundo.recriar('B');
    });

    it('página: acusa o marcador de B e a falta do conteúdo de A', async () => {
      const falhas = await controleDaPagina(mundo, listaDeCartoes);
      expect(falhas).toContain('marcador de B em resposta: ZZB-cartao');
      expect(falhas).toContain('controle de A: a tela não mostra ZZA-cartao');
    });

    it('ação: acusa o id de B aceito e o banco de B alterado', async () => {
      await porPessoaDeAEmB(mundo);
      const recusas = await recusasDaAcao(mundo, arquivarCartao);
      expect(recusas).toContainEqual(expect.stringContaining('[id cartaoLivre] id de B aceito'));
      expect(recusas).toContain(`banco de B alterado: ${arquivarCartao.muda.join()}`);
    });

    it.each(semRecusa)('%s: "nada a fazer" não esconde o defeito', async (_nome, caso) => {
      await porPessoaDeAEmB(mundo);
      await acusaSemRecusa(mundo, caso);
    });

    // Sem id nenhum no formulário: só a comparação dos bancos vê que a gravação caiu em B.
    it('ação sem id: acusa a gravação no banco errado', async () => {
      await porPessoaDeAEmB(mundo);
      const semId = ACOES.find(({ acao }) => acao.endsWith('#createCategoryAction'))!;
      const falhas = await controleDaAcao(mundo, semId);
      expect(falhas).toContain('banco de A: mudou [], esperado [audit_log,categories]');
      expect(falhas).toContain('banco de B alterado: audit_log,categories');
    });
  });

  describe('M3: só uma página lê o banco de B', () => {
    afterEach(desligarBancoDeB);
    afterAll(() => mundo.recriar('B')); // a geração diária gravou em B

    it('a falha diz o nome da página certa, e as outras passam', async () => {
      await ligarBancoDeB(mundo, paginaDoCartao.arquivo);
      const reprovadas: string[] = [];
      for (const caso of PAGINAS.filter(({ arquivo }) => arquivo.startsWith('src/app/(app)/cartoes/'))) {
        if ((await controleDaPagina(mundo, caso)).length > 0) reprovadas.push(nomeDoCaso(caso));
      }
      const daPagina = PAGINAS.filter(({ arquivo }) => arquivo === paginaDoCartao.arquivo);
      expect(reprovadas).toEqual(daPagina.map(nomeDoCaso));
    });

    // Se a busca não achar cada marca que o caso declara, a página poderia vazar e a prova ficaria verde.
    it.each(
      [...PAGINAS, ...ROTAS_DA_FAMILIA]
        .filter(
          ({ mostra, mostraValores, redireciona, semDadoDaFamilia }) =>
            !semDadoDaFamilia && (mostra || mostraValores || redireciona),
        )
        .map((caso) => [nomeDoCaso(caso), caso] as const),
    )('nenhuma marca passa às cegas: %s', async (_nome, caso) => {
      await ligarBancoDeB(mundo, caso.arquivo);
      expect(await marcasNaoAcusadas(mundo, caso)).toEqual([]);
    });
  });

  describe('M4: resultado guardado em memória pelo id, sem a Família', () => {
    afterEach(() => {
      memoriaSemFamilia.ligada = false;
      memoriaSemFamilia.guardados.clear();
    });

    it('com o mesmo UUID nas duas, o cartão de B aparece na tela de A', async () => {
      expect(await controleDaPagina(mundo, paginaDoCartaoRepetido)).toEqual([]);
      memoriaSemFamilia.ligada = true;
      const falhas = await controleDaPagina(mundo, paginaDoCartaoRepetido);
      expect(falhas).toContain('marcador de B em resposta: ZZB-repetido-cartao');
      expect(falhas).toContain('controle de A: a tela não mostra ZZA-repetido-cartao');
    });

    it('com as duas ao mesmo tempo, também', async () => {
      memoriaSemFamilia.ligada = true;
      const falhas = await telasAoMesmoTempo(mundo);
      expect(falhas).toContainEqual(
        expect.stringMatching(/: marcador de [AB] em resposta: ZZ[AB]-repetido-cartao$/),
      );
      expect(falhas).toContainEqual(expect.stringMatching(/: a tela não mostra ZZ[AB]-repetido-cartao$/));
    });
  });

  describe('M6: um pedido aproveita a busca de contexto de outro', () => {
    beforeEach(() => void (contextoEmCurso.ligado = true));
    afterEach(() => void (contextoEmCurso.ligado = false));
    // Com o defeito ligado, as duas ações gravam no banco de quem buscar o contexto antes, e às vezes é o de B.
    afterAll(() => mundo.recriar('B'));

    it('com um pedido de cada vez, não aparece', async () => {
      expect(await controleDaPagina(mundo, paginaDoCartaoRepetido)).toEqual([]);
      expect(await controleDaAcao(mundo, arquivarCartao)).toEqual([]);
    });

    it('as telas ao mesmo tempo acusam', async () => {
      const falhas = await telasAoMesmoTempo(mundo);
      // Sem isto, a prova poderia estar pedindo uma tela depois da outra.
      expect(falhas).toContainEqual(expect.stringMatching(/: marcador de [AB] em resposta: ZZ[AB]-/));
    });

    it.each(PARES.map((par) => [nomeDoPar(par), par] as const))(
      'as ações ao mesmo tempo acusam: %s',
      async (_nome, par) => {
        const falhas = await acoesAoMesmoTempo(mundo, par);
        expect(falhas).toContainEqual(expect.stringMatching(/^[AB]: mudou \[/));
      },
    );
  });

  describe('M7: saldo e totais guardados no processo, sem a Família', () => {
    const inicio = PAGINAS.find((caso) => nomeDoCaso(caso) === 'src/app/(app)/(inicio)/page.tsx')!;
    const DEFEITOS = [
      ['saldo', ['saldoAtual'], ['saldoAtual']],
      ['totais', ['saiu', 'aPagar', 'previsto'], ['saiu', 'aPagar', 'previsto']],
    ] as const;
    afterEach(() => void Object.assign(totaisSemFamilia, { ligado: null, guardado: null }));

    it('sem o defeito, nenhuma falha', async () => {
      expect(await controleDaPagina(mundo, inicio)).toEqual([]);
    });

    it.each(DEFEITOS)(
      '%s de B no início de A: acusa o valor de B e a falta do de A',
      async (qual, vazam, somem) => {
        totaisSemFamilia.ligado = qual;
        const falhas = await controleDaPagina(mundo, inicio);
        for (const valor of vazam) {
          expect(falhas).toContain(`marcador de B em resposta: valor ${mundo.B.valores[valor]}`);
        }
        for (const valor of somem) {
          expect(falhas).toContain(`controle de A: a tela não mostra o valor ${valor}`);
        }
      },
    );

    it.each(DEFEITOS)('%s, com as duas ao mesmo tempo, também', async (qual, vazam, somem) => {
      totaisSemFamilia.ligado = qual;
      const falhas = await telasAoMesmoTempo(mundo);
      // O início de A abre antes: é o total de A que fica guardado.
      const onde = `B em ${nomeDoCaso(inicio)}`;
      for (const valor of vazam) {
        expect(falhas).toContain(`${onde}: marcador de A em resposta: valor ${mundo.A.valores[valor]}`);
      }
      for (const valor of somem) {
        expect(falhas).toContain(`${onde}: a tela não mostra o valor ${valor}`);
      }
    });
  });

  describe('pontos cegos do arnês: ação falsa que passaria calada', () => {
    const falsa = (nome: string, caso: Partial<CasoAcao>): CasoAcao => ({
      acao: `tests/postgres/isolamento/acoes-falsas.ts#${nome}`,
      formulario: () => new FormData(),
      muda: [],
      ...caso,
    });

    const resposta = (valor: string): Resposta => ({
      desfecho: { tipo: 'respondeu', valor },
      propriedades: [],
      console: [],
      revalidados: [],
      campos: { nomes: new Set(), todos: false },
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

    it('sucesso sem valor: objeto de erro é acusado, e o campo não anda junto com destino', async () => {
      const caso = falsa('erroComoObjeto', { sucessoSemValor: 'motivo' });
      expect(await controleDaAcao(mundo, caso)).toEqual([
        `não deu certo: ${JSON.stringify({ tipo: 'respondeu', valor: { form: 'x' } })}`,
      ]);
      expect(await controleDaAcao(mundo, { ...caso, destino: /^\/$/ })).toEqual([
        'caso declara destino e sucessoSemValor',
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

    it('id que só vai no destino: acusa a resposta que conta se ele existe', async () => {
      const caso = falsa('contaSeExiste', {
        formulario: (f) => formularioCom({ voltarPara: f.ids.pessoa }),
        soNoDestino: { voltarPara: 'motivo' },
      });
      expect(await controleDaAcao(mundo, caso)).toEqual([
        '[voltarPara pessoa] id de B responde diferente de id inexistente',
      ]);
    });

    it('página que lê um parâmetro sem declarar é acusada', async () => {
      const caso: CasoPagina = {
        arquivo: 'tests/postgres/isolamento/pagina-falsa.tsx',
        semDadoDaFamilia: 'página falsa',
      };
      expect(await controleDaPagina(mundo, caso)).toEqual(['parâmetro lido e não declarado: cartao']);
      const consultaSemCaso = { cartao: 'motivo' };
      expect(await controleDaPagina(mundo, { ...caso, consultaSemCaso })).toEqual([]);
    });

    it('o ruído repassado num link só passa no caso que declara', () => {
      const link = resposta(`/x?userId=${mundo.B.ids.pessoa}`);
      expect(vestigios(mundo.B, link)).toEqual([`resposta: ${mundo.B.ids.pessoa}`]);
      expect(vestigios(mundo.B, { ...link, repassaConsulta: true })).toEqual([]);
    });

    it('valor de B logo depois de uma quebra de linha é achado, e pedaço de UUID não é valor', () => {
      expect(vestigios(mundo.B, resposta('\n7.654,31'))).toEqual(['resposta: valor 765431']);
      expect(vestigios(mundo.A, resposta('-20,03'))).toEqual(['resposta: valor 2003']);
      expect(vestigios(mundo.A, resposta('9f1c2ab3-2003-4c1d-8a2b-0123456789ab'))).toEqual([]);
    });
  });
});
