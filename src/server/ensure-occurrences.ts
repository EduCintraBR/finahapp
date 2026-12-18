import { connection } from 'next/server';
import type { AnyDB } from '@/db/client';
import type { ISODate } from '@/domain/dates';
import { generateBenefitCredits } from './benefits';
import type { ServiceCtx } from './context';
import { runOncePerDay } from './daily-generation';
import { errorCode } from './error-code';
import { generateOccurrences } from './recurring';

/**
 * Disparo "ao abrir o mês" (SPEC §4): garante as ocorrências até hoje caso o worker não tenha rodado.
 * Roda no máximo uma vez por dia (EDU-36, ver `daily-generation.ts`); uma falha aqui nunca derruba a tela.
 */
export async function ensureOccurrences(
  ctx: Pick<ServiceCtx, 'db' | 'today' | 'householdId'>,
): Promise<void> {
  if (!ctx?.db) throw new Error('ctx.db é obrigatório.');
  // Só com uma requisição de verdade: nunca escrever no banco durante o `next build`.
  await connection();
  await ensureOccurrencesOn(ctx.db, ctx.today, ctx.householdId);
}

/** Mesma coisa com banco, dia e Família explícitos (testes). */
export async function ensureOccurrencesOn(db: AnyDB, day: ISODate, householdId: string): Promise<void> {
  if (!db) throw new Error('db é obrigatório.');
  return runOncePerDay(householdId, day, async () => {
    let failed = 0;
    // Cada gerador já isola o erro de um item; aqui só garante que a falha geral de um não impede o outro.
    try {
      failed += (await generateOccurrences(db, day)).failed;
    } catch (err) {
      console.error(`[ocorrências] falha ao gerar: ${errorCode(err)}`);
      failed++;
    }
    try {
      failed += (await generateBenefitCredits(db, day)).failed; // créditos dos cartões de benefícios (D65)
    } catch (err) {
      console.error(`[benefícios] falha ao creditar: ${errorCode(err)}`);
      failed++;
    }
    return failed;
  });
}
