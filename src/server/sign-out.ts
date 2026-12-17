import { cookies } from 'next/headers';
import { signOut } from '@/auth';
import { FIRST_STEP_COOKIE } from '@/lib/first-step-cookie';

/**
 * Toda saída da conta passa por aqui: apaga a escolha dos primeiros passos (EDU-106) e a sessão, e volta ao login.
 * O "Ocultar valores" fica de propósito (a página de privacidade promete isso).
 */
export async function signOutAndForget(): Promise<void> {
  (await cookies()).delete(FIRST_STEP_COOKIE);
  await signOut({ redirectTo: '/login' });
}
