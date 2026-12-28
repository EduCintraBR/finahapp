'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, fail, ok } from '@/lib/action-result';
import { updateOpeningBalance } from '@/server/account-settings';
import { runAction } from '@/server/context';
import { openingBalanceInput } from '@/server/schemas';
import { firstIssue } from '@/server/zod-issues';
import { getServiceCtx } from '@/server/session';

/** D44: corrige o saldo inicial da conta principal (fica no audit_log). */
export async function updateOpeningBalanceAction(
  _p: ActionResult<null> | null,
  fd: FormData,
): Promise<ActionResult<null>> {
  const parsed = openingBalanceInput.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const r = await runAction(async () => updateOpeningBalance(await getServiceCtx(), parsed.data));
  if (r.ok) revalidatePath('/', 'layout');
  return r.ok ? ok(null) : r;
}
