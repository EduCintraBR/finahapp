import type { AnyDB } from '@/db/client';
import type { ISODate } from '@/domain/dates';
import type { People } from '@/domain/people';
import { type ActionResult, fail, ok } from '@/lib/action-result';
import { errorCode } from './error-code';

/**
 * Tudo que um serviço precisa: banco, quem está agindo e "hoje" (injetável nos testes).
 * `people` (EDU-107): pessoas da Família da sessão, lidas do central só quando alguém pede (uma vez por requisição).
 * Dentro de uma transação, passe o `tx`: os nomes vêm do banco da Família pela mesma conexão.
 */
export type ServiceCtx = {
  db: AnyDB;
  userId: string;
  householdId: string;
  today: ISODate;
  people?: (tx?: Tx) => Promise<People>;
};

export type Tx = Parameters<Parameters<AnyDB['transaction']>[0]>[0];

/** Erro de regra de negócio com mensagem pronta para o usuário (pt-BR). */
export class UserError extends Error {
  override name = 'UserError';
  constructor(
    message: string,
    /** repassado à tela junto da mensagem (ver ActionFailure.details) */
    readonly details?: Record<string, number>,
  ) {
    super(message);
  }
}

/** Executa um serviço e converte em ActionResult (Server Actions nunca lançam para o cliente). */
export async function runAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return ok(await fn());
  } catch (err) {
    if (err instanceof UserError) return fail(err.message, err.details);
    console.error(`[action] erro inesperado: ${errorCode(err)}`);
    return fail('Não foi possível concluir agora. Tente de novo.');
  }
}

/** Converte soma BIGINT/NUMERIC do Postgres (string) em centavos, sem float. */
export function centsFromDb(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`Valor monetário inválido vindo do banco: ${value}`);
  return n;
}
