/**
 * As duas Famílias ao mesmo tempo, no mesmo processo (EDU-90). Um resultado guardado pelo id, ou um pedido que aproveita
 * a busca de outro, só aparece aqui. As verificações devolvem a lista de falhas: `isolamento-mutacoes.test.ts` roda as
 * mesmas com um defeito ligado.
 */
import {
  abrir,
  carregar,
  type CasoAcao,
  type CasoPagina,
  chamarAcao,
  falhasDeSempre,
  falhasDoSucesso,
  idsDe,
  nomeDaAcao,
  nomeDoCaso,
  oQueFalta,
} from './arnes';
import { ACOES } from './casos-acoes';
import { arquivarCartao, arquivarCartaoRepetido, paginaDoCartaoRepetido } from './casos-cartoes';
import { PAGINAS } from './casos-paginas';
import { type Fixtura, type Letra, type Mundo, resumirBanco, tabelasAlteradas } from './familias';

function achar<T>(lista: readonly T[], nomeDe: (caso: T) => string, nome: string): T {
  const caso = lista.find((c) => nomeDe(c) === nome);
  if (!caso) throw new Error(`Caso não encontrado: ${nome}`);
  return caso;
}
const pagina = (nome: string) => achar(PAGINAS, nomeDoCaso, `src/app/(app)/${nome}`);
const acao = (nome: string) => achar(ACOES, nomeDaAcao, `src/app/(app)/${nome}`);

const inicio = pagina('(inicio)/page.tsx');

/** O cartão, a categoria e o produto têm o mesmo UUID nas duas: cada uma tem que ver o próprio. */
const TELAS: CasoPagina[] = [
  inicio,
  pagina('lancamentos/page.tsx'),
  paginaDoCartaoRepetido,
  pagina('categorias/[id]/page.tsx (mesmo UUID nas duas)'),
  pagina('casa/produtos/[id]/page.tsx (mesmo UUID nas duas)'),
];

const outra = ({ A, B }: Mundo, f: Fixtura) => (f === A ? B : A);

/**
 * Dez pedidos juntos, A e B alternados, e depois B e A. Cada uma vê o que é seu, nada da outra, e banco nenhum muda.
 * A geração do dia é do processo, e não da Família: cada uma abre o início antes, e o teste não cobra a geração.
 */
export async function telasAoMesmoTempo(mundo: Mundo): Promise<string[]> {
  await mundo.recriar('A');
  await mundo.recriar('B');
  const { A, B } = mundo;
  const abrirDe = (f: Fixtura, caso: CasoPagina) => abrir(f, outra(mundo, f), caso, idsDe(f, caso));
  await abrirDe(A, inicio);
  await abrirDe(B, inicio);
  // O primeiro `import` de uma tela demora: com tudo carregado, os dez pedidos andam juntos.
  await Promise.all(TELAS.map(({ arquivo }) => carregar(arquivo)));

  const antes = await mundo.resumo();
  const falhas: string[] = [];
  for (const ordem of [
    [A, B],
    [B, A],
  ]) {
    const pedidos = TELAS.flatMap((caso) => ordem.map((f) => ({ f, caso })));
    const respostas = await Promise.all(pedidos.map(({ f, caso }) => abrirDe(f, caso)));
    for (const [i, { f, caso }] of pedidos.entries()) {
      falhas.push(
        ...[...falhasDeSempre(outra(mundo, f), respostas[i]!), ...oQueFalta(caso, f, respostas[i]!)].map(
          (falha) => `${f.letra} em ${nomeDoCaso(caso)}: ${falha}`,
        ),
      );
    }
  }
  const depois = await mundo.resumo();
  for (const banco of ['A', 'B', 'centralDeB', 'centralSemB'] as const) {
    const mudou = tabelasAlteradas(antes[banco], depois[banco]);
    if (mudou.length > 0) falhas.push(`${banco}: mudou [${mudou.join()}]`);
  }
  return falhas;
}

/** A ação de A e a de B que partem juntas. */
export type ParDeAcoes = Record<Letra, CasoAcao>;

const novaCategoria = acao('categorias/actions.ts#createCategoryAction');
const gastoNaConta = acao('lancamentos/actions.ts#saveEntryAction (novo)');
const compraNoCartao = acao('cartoes/actions.ts#cardPurchaseAction');

/** Tabelas diferentes em cada lado, para a gravação no banco errado aparecer. O primeiro par usa o mesmo UUID. */
export const PARES: ParDeAcoes[] = [
  { A: arquivarCartaoRepetido, B: arquivarCartaoRepetido },
  { A: arquivarCartao, B: novaCategoria },
  { A: novaCategoria, B: arquivarCartao },
  { A: gastoNaConta, B: compraNoCartao },
  { A: compraNoCartao, B: gastoNaConta },
];

export const nomeDoPar = ({ A, B }: ParDeAcoes) =>
  [A, B].map((caso, i) => `${'AB'[i]} ${nomeDaAcao(caso).replace(/^.*#/, '')}`).join(' × ');

/** As duas dão certo, cada uma muda só o que declara no próprio banco, e nenhuma linha passa a citar a outra Família. */
export async function acoesAoMesmoTempo(mundo: Mundo, par: ParDeAcoes): Promise<string[]> {
  await mundo.recriar('A');
  await mundo.recriar('B');
  const { A, B } = mundo;
  const citamAOutra = (letra: Letra) =>
    mundo.comoSuper(letra, (sql) => resumirBanco(sql, outra(mundo, mundo[letra]).marcadores));
  const fotografar = async () => ({
    ...(await mundo.resumo()),
    citam: { A: await citamAOutra('A'), B: await citamAOutra('B') },
  });
  await Promise.all([par.A, par.B].map((caso) => carregar(caso.acao.split('#')[0]!)));

  const antes = await fotografar();
  const respostas = await Promise.all(
    [A, B].map((f) => {
      const { acao: chave, formulario, argumentos } = par[f.letra];
      return chamarAcao(f, outra(mundo, f), chave, formulario(f), argumentos);
    }),
  );
  const depois = await fotografar();

  const falhas = [A, B].flatMap((f, i) => {
    const { letra } = f;
    const mudou = tabelasAlteradas(antes[letra], depois[letra]).join();
    const esperado = [...par[letra].muda].sort().join();
    const citam = tabelasAlteradas(antes.citam[letra], depois.citam[letra]);
    return [
      ...falhasDeSempre(outra(mundo, f), respostas[i]!),
      ...falhasDoSucesso(respostas[i]!, par[letra].destino, par[letra].sucessoSemValor),
      ...(mudou === esperado ? [] : [`mudou [${mudou}], esperado [${esperado}]`]),
      ...(citam.length > 0 ? [`linhas que citam a outra Família: ${citam.join()}`] : []),
    ].map((falha) => `${letra}: ${falha}`);
  });
  for (const banco of ['centralDeB', 'centralSemB'] as const) {
    const mudou = tabelasAlteradas(antes[banco], depois[banco]);
    if (mudou.length > 0) falhas.push(`${banco}: mudou [${mudou.join()}]`);
  }
  return falhas;
}
