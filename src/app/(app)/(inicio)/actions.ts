'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { z } from 'zod';
import type { ActionResult } from '@/lib/action-result';
import { FIRST_BALANCE_FAILED, type FirstBalanceState } from '@/lib/first-balance';
import { FIRST_STEP_COOKIE, FIRST_STEP_MAX_AGE, isFirstStepChoice } from '@/lib/first-step-cookie';
import type { FirstStepChoice } from '@/domain/first-step';
import { updateOpeningBalance } from '@/server/account-settings';
import { runAction, UserError } from '@/server/context';
import { errorCode } from '@/server/error-code';
import { firstBalanceInput } from '@/server/schemas';
import { getServiceCtx, requireCurrentUser } from '@/server/session';
import { markTourSeen } from '@/server/tour';

/** "Vamos começar" (EDU-106): grava o saldo inicial da conta principal. Cada erro volta no seu campo. */
export async function saveFirstBalanceAction(
  _p: FirstBalanceState,
  fd: FormData,
): Promise<FirstBalanceState> {
  try {
    const ctx = await getServiceCtx();
    const parsed = firstBalanceInput(ctx.today).safeParse(Object.fromEntries(fd));
    if (!parsed.success) {
      const { fieldErrors } = z.flattenError(parsed.error);
      return { amount: fieldErrors.amount?.[0], date: fieldErrors.date?.[0] };
    }
    await updateOpeningBalance(ctx, { ...parsed.data, reason: 'EDU-106' });
  } catch (err) {
    if (err instanceof UserError) return { form: err.message };
    console.error(`[action] erro inesperado: ${errorCode(err)}`);
    return { form: FIRST_BALANCE_FAILED };
  }
  revalidatePath('/', 'layout');
  return null;
}

/** "Agora não" e "Dispensar" (EDU-106): a escolha fica só neste aparelho. O Next refaz a tela ao gravar o cookie. */
export async function chooseFirstStepAction(choice: FirstStepChoice): Promise<void> {
  if (!isFirstStepChoice(choice)) return;
  await requireCurrentUser();
  (await cookies()).set(FIRST_STEP_COOKIE, choice, {
    path: '/',
    maxAge: FIRST_STEP_MAX_AGE,
    sameSite: 'lax',
    httpOnly: true,
    secure: (process.env.AUTH_URL ?? '').startsWith('https://'),
  });
}

/**
 * Tour guiado (EDU-162): marca "visto" para a pessoa da sessão, quando a parada 1 aparece. Sem argumento: a pessoa
 * vem só da sessão. Repetir não muda nada. Nunca lança: com falha, o tour segue e pode voltar na próxima visita.
 * Não refaz a tela. "Ver o tour de novo" não chama esta ação.
 */
export async function markTourSeenAction(): Promise<ActionResult<null>> {
  return runAction(async () => {
    await markTourSeen(await getServiceCtx());
    return null;
  });
}
