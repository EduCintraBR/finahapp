import { CredentialsSignin } from 'next-auth';
import { signIn } from '@/auth';
import { getCentralDb } from '@/db/central-client';
import { clientIp } from '@/server/auth/authenticate';
import { preparation, renewPendingRecoveryCodes, saveRecoveryCodes } from '@/server/auth/preparation';
import { preparationQuotas } from '@/server/auth/request-quota';
import { appKeys } from '@/server/auth/secret-box';
import { readTicket, setTicket } from '@/server/auth/signup-cookies';

type Action = 'ler' | 'tentar' | 'entrar' | 'guardei' | 'novos-codigos';
const POST_ACTIONS: readonly unknown[] = ['entrar', 'tentar', 'guardei', 'novos-codigos'];

const headers = { 'Cache-Control': 'no-store' };
const empty = (status: number) => new Response(null, { status, headers });

async function unauthorized() {
  await setTicket('prepare');
  return empty(401);
}

/** 429 vazio. Não apaga o tíquete: a tela espera e consulta de novo. */
const tooMany = (retryMs: number) =>
  new Response(null, {
    status: 429,
    headers: { ...headers, 'Retry-After': String(Math.max(1, Math.ceil(retryMs / 1000))) },
  });

async function respond(req: Request, action: Action, conjunto?: string) {
  // Cotas antes de qualquer consulta ao central.
  const quotas = preparationQuotas();
  const byIp = quotas.ip.take(clientIp(req.headers));
  if (byIp) return tooMany(byIp);
  const ticket = await readTicket('prepare');
  if (!ticket) return unauthorized();
  const byAccount = quotas.account.take(ticket.id);
  if (byAccount) return tooMany(byAccount);
  if (action === 'novos-codigos') {
    const byRenew = quotas.renew.take(ticket.id);
    if (byRenew) return tooMany(byRenew);
  }

  const db = getCentralDb();
  let renewed: { codigos: string[]; conjunto: string } | null = null;
  if (action === 'guardei' && conjunto) await saveRecoveryCodes(db, ticket, conjunto);
  if (action === 'novos-codigos')
    renewed = await renewPendingRecoveryCodes(db, ticket, appKeys().recoveryKey);
  const state = await preparation(db, ticket, action === 'tentar');
  if (!state) return unauthorized();
  // Só devolve os códigos novos se eles ainda são o conjunto pendente (outra aba pode ter trocado).
  if (renewed && state.situacao === 'codigos-pendentes' && state.conjunto === renewed.conjunto)
    return Response.json({ ...state, codigos: renewed.codigos }, { headers });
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

export async function GET(req: Request) {
  try {
    return await respond(req, 'ler');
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

/** JSON fechado: `{acao}`, ou `{acao:'guardei', conjunto}` com a marca do conjunto exibido. */
function parseBody(body: unknown): { acao: Action; conjunto?: string } | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { acao, conjunto, ...rest } = body as { acao?: unknown; conjunto?: unknown };
  if (Object.keys(rest).length > 0 || !POST_ACTIONS.includes(acao)) return null;
  if (acao === 'guardei')
    return typeof conjunto === 'string' && /^[\w-]{22}$/.test(conjunto) ? { acao, conjunto } : null;
  return conjunto === undefined ? { acao: acao as Action } : null;
}

export async function POST(req: Request) {
  try {
    if (!sameOrigin(req)) return empty(403);
    if (req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
      return empty(415);
    const body: unknown = await req.json().catch(() => null);
    const parsed = parseBody(body);
    if (!parsed) return empty(400);
    return await respond(req, parsed.acao, parsed.conjunto);
  } catch {
    return empty(503);
  }
}
