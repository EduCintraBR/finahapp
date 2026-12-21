import { cookies } from 'next/headers';
import {
  parseTicket,
  type Purpose,
  signTicket,
  type Subject,
  ticketPaths,
  ticketSeconds,
} from './signup-ticket';

export async function readTicket(purpose: Purpose) {
  return parseTicket(purpose, (await cookies()).get('finah-' + purpose)?.value);
}

/** Sem conta, apaga inclusive quando o caminho do pedido não trouxe o cookie. */
export async function setTicket(purpose: Purpose, subject?: Subject) {
  (await cookies()).set('finah-' + purpose, subject ? signTicket(purpose, subject) : '', {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: ticketPaths[purpose],
    maxAge: subject ? ticketSeconds : 0,
  });
}

export async function clearTickets() {
  await setTicket('verify');
  await setTicket('prepare');
}
