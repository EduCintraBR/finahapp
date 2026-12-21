import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const ticketPaths = { verify: '/verificacao', prepare: '/api/preparo' } as const;
export type Purpose = keyof typeof ticketPaths;
export const ticketSeconds = 1800;
export type Subject = { id: string; sessionVersion: number };
/** Hora fixa (testes) ou relógio. Com relógio, quem espera uma trava lê a hora de novo depois dela. */
export type Clock = number | (() => number);
export const clockOf = (clock: Clock): (() => number) => (typeof clock === 'number' ? () => clock : clock);

const schema = z.strictObject({
  purpose: z.enum(['verify', 'prepare']),
  id: z.uuid(),
  sessionVersion: z.int().positive(),
  expires: z.int().positive(),
});
export type Ticket = z.infer<typeof schema>;

function signature(body: string, purpose: Purpose) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET não definido.');
  const key = Buffer.from(hkdfSync('sha256', secret, 'finah', 'signup-' + purpose, 32));
  return createHmac('sha256', key).update(body).digest('base64url');
}

export function signTicket(purpose: Purpose, subject: Subject, nowMs: number = Date.now()) {
  const body = Buffer.from(
    JSON.stringify({
      purpose,
      id: subject.id,
      sessionVersion: subject.sessionVersion,
      expires: nowMs + ticketSeconds * 1000,
    }),
  ).toString('base64url');
  return body + '.' + signature(body, purpose);
}

export function parseTicket(
  purpose: Purpose,
  value: string | undefined,
  nowMs: number = Date.now(),
): Ticket | null {
  if (!value || value.length > 512) return null;
  const [body, mac, extra] = value.split('.');
  if (!body || !mac || extra !== undefined || !/^[\w-]{43}$/.test(mac)) return null;
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(signature(body, purpose)))) return null;
  try {
    const ticket = schema.parse(JSON.parse(Buffer.from(body, 'base64url').toString()));
    return ticket.purpose === purpose && ticket.expires > nowMs ? ticket : null;
  } catch {
    return null;
  }
}
