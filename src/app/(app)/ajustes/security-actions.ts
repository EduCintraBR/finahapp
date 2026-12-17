'use server';

import { revalidatePath } from 'next/cache';
import QRCode from 'qrcode';
import { getCentralDb } from '@/db/central-client';
import { type ActionResult, fail, ok } from '@/lib/action-result';
import {
  changePassword,
  changePasswordInput,
  confirmAuthenticatorChange,
  logoutEverywhere,
  regenerateRecoveryCodes,
  startAuthenticatorChange,
} from '@/server/auth/account-security';
import { appKeys } from '@/server/auth/secret-box';
import { runAction } from '@/server/context';
import { requireCurrentUser } from '@/server/session';
import { signOutAndForget } from '@/server/sign-out';
import { firstIssue } from '@/server/zod-issues';

const deps = () => ({ ...appKeys(), nowMs: Date.now() });
const code = (fd: FormData) => String(fd.get('code') ?? '');

export async function changePasswordAction(
  _p: ActionResult<null> | null,
  fd: FormData,
): Promise<ActionResult<null>> {
  const parsed = changePasswordInput.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const r = await runAction(async () => {
    const user = await requireCurrentUser();
    await changePassword(getCentralDb(), user.id, parsed.data);
  });
  if (!r.ok) return r;
  await signOutAndForget(); // a sessão atual também caiu: entra de novo com a senha nova
  return ok(null);
}

export async function logoutEverywhereAction(): Promise<ActionResult<null>> {
  const r = await runAction(async () => {
    const user = await requireCurrentUser();
    await logoutEverywhere(getCentralDb(), user.id);
  });
  if (!r.ok) return r;
  await signOutAndForget();
  return ok(null);
}

/** "Sair" dos Ajustes. */
export async function logoutAction(): Promise<void> {
  await signOutAndForget();
}

export async function regenerateRecoveryCodesAction(
  _p: ActionResult<string[]> | null,
  fd: FormData,
): Promise<ActionResult<string[]>> {
  const r = await runAction(async () => {
    const user = await requireCurrentUser();
    return regenerateRecoveryCodes(getCentralDb(), user.id, code(fd), deps());
  });
  if (r.ok) revalidatePath('/ajustes'); // contagem e aviso de códigos antigos mudam na hora
  return r;
}

export type AuthenticatorChange = { secret: string; qrDataUrl: string } | { done: true };

export async function changeAuthenticatorAction(
  _p: ActionResult<AuthenticatorChange> | null,
  fd: FormData,
): Promise<ActionResult<AuthenticatorChange>> {
  return runAction(async (): Promise<AuthenticatorChange> => {
    const user = await requireCurrentUser();
    if (fd.get('stage') === 'confirm') {
      await confirmAuthenticatorChange(getCentralDb(), user.id, code(fd), deps());
      return { done: true };
    }
    const e = await startAuthenticatorChange(getCentralDb(), user.id, code(fd), deps());
    return { secret: e.secret, qrDataUrl: await QRCode.toDataURL(e.otpauthUri, { margin: 1, width: 220 }) };
  });
}
