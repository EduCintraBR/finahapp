/**
 * EDU-36 (Leva 2 · A2a): a geração de fixos e benefícios feita pelas telas roda no máximo uma vez por dia
 * (data de São Paulo) neste processo, por Família (EDU-85: um estado por `householdId`).
 *
 * - O dia só fica marcado como feito se a geração terminou sem nenhum item com erro (`failed` 0).
 * - Chamadas ao mesmo tempo esperam a mesma execução.
 * - Quem muda algo que gera ocorrência antiga (saldo inicial, cartão de benefícios) chama
 *   `invalidateDailyGeneration(householdId)` depois de gravar: a próxima tela gera o que falta no mesmo dia. Uma execução
 *   que estava rodando durante a mudança não marca o dia.
 * - É só economia, na memória do processo: reiniciar o app gera de novo uma vez. Quem impede duplicidade
 *   continua sendo o índice único do banco, e o worker segue gerando às 00:05 e ao subir.
 */
import type { ISODate } from '@/domain/dates';

type State = {
  doneDay: ISODate | null;
  version: number;
  running: { day: ISODate; version: number; promise: Promise<void> } | null;
};

/** Um estado por Família (EDU-85): o dia feito numa Família não vale para outra. */
const states = new Map<string, State>();

function stateOf(householdId: string): State {
  let state = states.get(householdId);
  if (!state) {
    state = { doneDay: null, version: 0, running: null };
    states.set(householdId, state);
  }
  return state;
}

function invalidate(state: State): void {
  state.version++;
  state.doneDay = null;
}

/** Desmarca o dia da Família (ou de todas, sem id): a próxima chamada gera de novo. */
export function invalidateDailyGeneration(householdId?: string): void {
  if (householdId === undefined) {
    for (const state of states.values()) invalidate(state);
    return;
  }
  invalidate(stateOf(householdId));
}

/** Roda `run` (que devolve quantos itens falharam) se o dia ainda não foi feito nesta Família. */
export function runOncePerDay(householdId: string, day: ISODate, run: () => Promise<number>): Promise<void> {
  if (typeof householdId !== 'string' || householdId === '') {
    return Promise.reject(new Error('householdId é obrigatório.'));
  }
  const state = stateOf(householdId);
  if (state.doneDay === day) return Promise.resolve();
  if (state.running && state.running.day === day && state.running.version === state.version) {
    return state.running.promise;
  }
  const startVersion = state.version;
  const current = {
    day,
    version: startVersion,
    promise: run()
      .then((failed) => {
        if (failed === 0 && state.version === startVersion) state.doneDay = day;
      })
      .finally(() => {
        if (state.running === current) state.running = null;
      }),
  };
  state.running = current;
  return current.promise;
}
