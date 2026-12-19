'use server';

import { headers } from 'next/headers';
import { getCentralDb } from '@/db/central-client';
import { acceptInvite, type AcceptInviteField } from '@/server/auth/accept-invite';
import { clientIp } from '@/server/auth/authenticate';
import { inviteLimiter } from '@/server/auth/limiter';
import { appKeys } from '@/server/auth/secret-box';
import { setTicket } from '@/server/auth/signup-cookies';
import { errorCode } from '@/server/error-code';

export type AcceptInviteState =
  | { ok: true }
  /** Corrigir campos: uma mensagem por campo. */
  | { ok: false; reason: 'fields'; fields: Partial<Record<AcceptInviteField, string>> }
  /** `refused`: convite ou e-mail que não serve, sem dizer qual. */
  | { ok: false; reason: 'refused' | 'rate_limited' | 'failed'; error: string };

const MESSAGES = {
  refused:
    'Não foi possível usar este convite. Confira o link, o e-mail informado ou fale com quem enviou o convite.',
  rate_limited: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
  failed: 'Não foi possível criar a conta agora. Confira a internet e tente de novo.',
} as const;

/** Cria a conta a partir do convite. O token só vem no corpo do POST; a resposta nunca devolve token nem senha. */
export async function acceptInviteAction(
  _prev: AcceptInviteState | null,
  formData: FormData,
): Promise<AcceptInviteState> {
  try {
    const result = await acceptInvite(
      getCentralDb(),
      inviteLimiter(),
      {
        token: formData.get('token'),
        name: formData.get('name'),
        email: formData.get('email'),
        password: formData.get('password'),
        passwordRepeat: formData.get('passwordRepeat'),
        ip: clientIp(await headers()),
      },
      appKeys().key,
    );
    if (result.ok) {
      await setTicket('prepare');
      await setTicket('verify', { id: result.accountId, sessionVersion: result.sessionVersion });
      return { ok: true };
    }
    if (result.reason === 'fields') return result;
    return { ok: false, reason: result.reason, error: MESSAGES[result.reason] };
  } catch (err) {
    console.error(`[convite] erro inesperado: ${errorCode(err)}`);
    return { ok: false, reason: 'failed', error: MESSAGES.failed };
  }
}
