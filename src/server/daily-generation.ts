/**
 * EDU-36 (Leva 2 · A2a): a geração de fixos e benefícios feita pelas telas roda no máximo uma vez por dia
 * (data de São Paulo) neste processo.
 *
 * - O dia só fica marcado como feito se a geração terminou sem nenhum item com erro (`failed` 0).
 * - Chamadas ao mesmo tempo esperam a mesma execução.
 * - Quem muda algo que gera ocorrência antiga (saldo inicial, cartão de benefícios) chama
 *   `invalidateDailyGeneration()` depois de gravar: a próxima tela gera o que falta no mesmo dia. Uma execução
 *   que estava rodando durante a mudança não marca o dia.
 * - É só economia, na memória do processo: reiniciar o app gera de novo uma vez. Quem impede duplicidade
 *   continua sendo o índice único do banco, e o worker segue gerando às 00:05 e ao subir.
 */
import type { ISODate } from '@/domain/dates';

let doneDay: ISODate | null = null;
let version = 0;
let running: { day: ISODate; version: number; promise: Promise<void> } | null = null;

/** Desmarca o dia: a próxima chamada gera de novo. */
export function invalidateDailyGeneration(): void {
  version++;
  doneDay = null;
}

/** Roda `run` (que devolve quantos itens falharam) se o dia ainda não foi feito. */
export function runOncePerDay(day: ISODate, run: () => Promise<number>): Promise<void> {
  if (doneDay === day) return Promise.resolve();
  if (running && running.day === day && running.version === version) return running.promise;
  const startVersion = version;
  const current = {
    day,
    version: startVersion,
    promise: run()
      .then((failed) => {
        if (failed === 0 && version === startVersion) doneDay = day;
      })
      .finally(() => {
        if (running === current) running = null;
      }),
  };
  running = current;
  return current.promise;
}
