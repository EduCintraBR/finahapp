import 'server-only';
import { headers } from 'next/headers';
import QRCode from 'qrcode';
import { getCentralDb } from '@/db/central-client';
import { clientIp } from '@/server/auth/authenticate';
import { loginLimiter } from '@/server/auth/limiter';
import { appKeys } from '@/server/auth/secret-box';
import { readTicket } from '@/server/auth/signup-cookies';
import { verificationData } from '@/server/auth/signup-verification';

/** Sem redirecionamento: um novo render depois do POST não deve apagar os códigos exibidos. */
export async function loadVerification() {
  const ticket = await readTicket('verify');
  if (!ticket) return null;
  const result = await verificationData(
    getCentralDb(),
    ticket,
    loginLimiter(),
    clientIp(await headers()),
    appKeys().key,
  );
  if (result.situacao !== 'ok') return result;
  const { secret, prazo, uri } = result;
  return {
    situacao: 'ok',
    secret,
    prazo,
    qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 220 }),
  } as const;
}
