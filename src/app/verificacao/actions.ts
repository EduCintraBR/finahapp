'use server';
import { headers } from 'next/headers';
import { getCentralDb } from '@/db/central-client';
import { clientIp } from '@/server/auth/authenticate';
import { loginLimiter } from '@/server/auth/limiter';
import { appKeys } from '@/server/auth/secret-box';
import { readTicket, setTicket } from '@/server/auth/signup-cookies';
import { confirmSignup, verificationData } from '@/server/auth/signup-verification';

export type VerificationState =
  | { situacao: 'ok'; recoveryCodes: string[]; conjunto: string; prazo: string }
  | { situacao: 'etapa-expirada' | 'cadastro-vencido' | 'muitas-tentativas' | 'codigo-invalido' };

export async function confirmVerificationAction(
  _prev: VerificationState | null,
  form: FormData,
): Promise<VerificationState> {
  const ticket = await readTicket('verify');
  if (!ticket) return { situacao: 'etapa-expirada' };
  const result = await confirmSignup(
    getCentralDb(),
    ticket,
    loginLimiter(),
    clientIp(await headers()),
    appKeys(),
    String(form.get('code') ?? '').trim(),
  );
  if (result.situacao === 'codigo-invalido' || result.situacao === 'muitas-tentativas') return result;
  await setTicket('verify');
  if (result.situacao !== 'ok') return result;
  await setTicket('prepare', result.subject);
  return {
    situacao: 'ok',
    recoveryCodes: result.recoveryCodes,
    conjunto: result.conjunto,
    prazo: result.prazo,
  };
}

/**
 * Abertura com cadastro vencido ou etapa expirada: apaga o tíquete de verificação (a página não muda cookies).
 * Com verificação ainda válida, não mexe (outra aba pode estar no meio dela). Não devolve dados da conta.
 */
export async function clearVerificationTicketAction(): Promise<void> {
  const ticket = await readTicket('verify');
  if (ticket) {
    const result = await verificationData(
      getCentralDb(),
      ticket,
      loginLimiter(),
      clientIp(await headers()),
      appKeys().key,
    );
    if (result.situacao === 'ok' || result.situacao === 'muitas-tentativas') return;
  }
  await setTicket('verify');
}
