import { CredentialsSignin } from 'next-auth';
import { signIn } from '@/auth';
import { getCentralDb } from '@/db/central-client';
import { preparation } from '@/server/auth/preparation';
import { readTicket, setTicket } from '@/server/auth/signup-cookies';

const headers = { 'Cache-Control': 'no-store' };
const empty = (status: number) => new Response(null, { status, headers });

async function unauthorized() {
  await setTicket('prepare');
  return empty(401);
}

async function respond(action: 'ler' | 'tentar' | 'entrar') {
  const ticket = await readTicket('prepare');
  if (!ticket) return unauthorized();
  const state = await preparation(getCentralDb(), ticket, action === 'tentar');
  if (!state) return unauthorized();
  if (action === 'entrar' && state.situacao === 'pronta') {
    try {
      await signIn('preparo', { redirect: false, redirectTo: '/' });
    } catch (err) {
      if (err instanceof CredentialsSignin) return unauthorized();
      throw err;
    }
    await setTicket('prepare');
  }
  return Response.json(state, { headers });
}

export async function GET() {
  try {
    return await respond('ler');
  } catch {
    return empty(503);
  }
}

function sameOrigin(req: Request) {
  const origin = req.headers.get('origin');
  if (!origin || origin === 'null') return false;
  const configured = process.env.AUTH_URL?.trim();
  if (configured) return origin === new URL(configured).origin;
  const host = req.headers.get('host')?.trim();
  return !!host && origin === 'https://' + host;
}

export async function POST(req: Request) {
  try {
    if (!sameOrigin(req)) return empty(403);
    if (req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
      return empty(415);
    const body: unknown = await req.json().catch(() => null);
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      ((body as { acao?: unknown }).acao !== 'entrar' && (body as { acao?: unknown }).acao !== 'tentar')
    )
      return empty(400);
    return await respond((body as { acao: 'entrar' | 'tentar' }).acao);
  } catch {
    return empty(503);
  }
}
