/**
 * B6 (EDU-105): pedido ao handler real do Auth.js (`/api/auth/callback/preparo`), com CSRF de verdade.
 * Só o banco central (PGlite) e o `cookies()` do Next são trocados: o cookie lido é o do próprio pedido.
 * Dados fictícios.
 */
import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, households, memberships } from '@/db/central-schema';
import { signTicket } from '@/server/auth/signup-ticket';
import { freshCentralDb } from './helpers';

const ORIGIN = 'https://app.example';
// O next-auth lê o segredo ao montar a configuração (no import de @/auth).
const state = vi.hoisted(() => {
  const previous = { secret: process.env.AUTH_SECRET, url: process.env.AUTH_URL };
  // Gerado a cada execução: nenhum segredo, nem de teste, fica escrito no repositório.
  const authSecret = globalThis.crypto.randomUUID() + globalThis.crypto.randomUUID();
  process.env.AUTH_SECRET = authSecret;
  process.env.AUTH_URL = 'https://app.example';
  return {
    previous,
    authSecret,
    centralDb: null as AnyCentralDB | null,
    requestCookies: new Map<string, string>(),
  };
});

const AUTH_SECRET = state.authSecret;

vi.mock('@/db/central-client', () => ({
  getCentralDb: () => {
    if (!state.centralDb) throw new Error('centralDb não inicializado no teste');
    return state.centralDb;
  },
}));

// Fora do servidor do Next não há contexto de pedido: `cookies()` devolve os cookies do pedido em curso.
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-real-ip': '127.0.0.1' }),
  cookies: async () => ({
    get: (name: string) => {
      const value = state.requestCookies.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    set: () => undefined,
  }),
}));

const { handlers } = await import('@/auth');

let pg: PGlite;
let db: AnyCentralDB;

beforeEach(async () => {
  vi.stubEnv('AUTH_SECRET', AUTH_SECRET);
  vi.stubEnv('AUTH_URL', ORIGIN);
  ({ pg, db } = await freshCentralDb());
  state.centralDb = db;
});

afterEach(async () => {
  state.centralDb = null;
  state.requestCookies.clear();
  vi.unstubAllEnvs();
  await pg.close();
});

afterAll(() => {
  for (const [key, value] of [
    ['AUTH_SECRET', state.previous.secret],
    ['AUTH_URL', state.previous.url],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const setCookies = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]!);

async function send(
  path: string,
  cookies: string[],
  init: { method?: string; body?: string; headers?: HeadersInit } = {},
) {
  state.requestCookies = new Map(
    cookies.map((c) => {
      const i = c.indexOf('=');
      return [c.slice(0, i), c.slice(i + 1)] as [string, string];
    }),
  );
  const headers = new Headers(init.headers);
  if (cookies.length) headers.set('cookie', cookies.join('; '));
  const req = new NextRequest(ORIGIN + path, { ...init, headers });
  return init.method === 'POST' ? handlers.POST(req) : handlers.GET(req);
}

/** Fluxo do `signIn('preparo')`: pega o CSRF e faz o POST no callback do provider. */
async function callbackPreparo(ticketCookie?: string) {
  const csrf = await send('/api/auth/csrf', []);
  const { csrfToken } = (await csrf.json()) as { csrfToken: string };
  const cookies = setCookies(csrf);
  if (ticketCookie !== undefined) cookies.push(ticketCookie);
  const res = await send('/api/auth/callback/preparo', cookies, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN },
    body: new URLSearchParams({ csrfToken, callbackUrl: ORIGIN + '/' }).toString(),
  });
  const session = setCookies(res).find((c) => /authjs\.session-token=/.test(c) && !c.endsWith('='));
  return { res, session };
}

async function preparingAccount() {
  const [acc] = await db
    .insert(accounts)
    .values({
      email: 'preparo-b6@example.com',
      name: 'Titular Fictício',
      passwordHash: 'login-no-central',
      totpEnabledAt: new Date(),
    })
    .returning({ id: accounts.id, sessionVersion: accounts.sessionVersion });
  const [h] = await db.insert(households).values({ status: 'provisioning' }).returning({ id: households.id });
  await db.insert(memberships).values({ accountId: acc!.id, householdId: h!.id, role: 'titular' });
  return { subject: { id: acc!.id, sessionVersion: acc!.sessionVersion }, householdId: h!.id };
}

const versionOf = async (id: string) =>
  (await db.select({ v: accounts.sessionVersion }).from(accounts).where(eq(accounts.id, id)))[0]!.v;

describe('B6 · handler real do Auth.js no provider preparo', () => {
  it('sem tíquete, com finalidade errada e com Família em preparo: sem sessão e versão intacta', async () => {
    const { subject, householdId } = await preparingAccount();

    const refused = async (name: string, cookie?: string) => {
      const { res, session } = await callbackPreparo(cookie);
      expect(res.status, name).toBe(302);
      expect(res.headers.get('location'), name).toContain('error=CredentialsSignin');
      expect(session, name).toBeUndefined();
      expect(await versionOf(subject.id), name).toBe(subject.sessionVersion);
    };

    await refused('Família em preparo', `finah-prepare=${signTicket('prepare', subject)}`);

    // Com a Família pronta, só o tíquete certo serviria.
    await db.update(households).set({ status: 'active' }).where(eq(households.id, householdId));
    await refused('sem tíquete');
    await refused('tíquete da Tela 1', `finah-verify=${signTicket('verify', subject)}`);
    await refused(
      'tíquete de verificação no nome do preparo',
      `finah-prepare=${signTicket('verify', subject)}`,
    );
    await refused(
      'tíquete de versão antiga',
      `finah-prepare=${signTicket('prepare', { ...subject, sessionVersion: subject.sessionVersion - 1 })}`,
    );

    // Sem o CSRF do Auth.js, nem o tíquete certo com Família pronta abre sessão.
    const noCsrf = await send(
      '/api/auth/callback/preparo',
      [`finah-prepare=${signTicket('prepare', subject)}`],
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN },
        body: new URLSearchParams({ callbackUrl: ORIGIN + '/' }).toString(),
      },
    );
    expect(setCookies(noCsrf).some((c) => /authjs\.session-token=./.test(c))).toBe(false);
    expect(await versionOf(subject.id)).toBe(subject.sessionVersion);
  });

  it('Família pronta: abre a sessão uma vez, com a versão nova; o mesmo tíquete não abre outra', async () => {
    const { subject, householdId } = await preparingAccount();
    await db.update(households).set({ status: 'active' }).where(eq(households.id, householdId));
    const ticket = `finah-prepare=${signTicket('prepare', subject)}`;

    const ok = await callbackPreparo(ticket);
    expect(ok.res.status).toBe(302);
    expect(ok.res.headers.get('location')).toBe(ORIGIN + '/');
    expect(ok.session).toBeDefined();
    expect(await versionOf(subject.id)).toBe(subject.sessionVersion + 1);

    const session = await send('/api/auth/session', [ok.session!]);
    expect(await session.json()).toMatchObject({
      user: { id: subject.id },
      sessionVersion: subject.sessionVersion + 1,
    });

    const again = await callbackPreparo(ticket);
    expect(again.session).toBeUndefined();
    expect(again.res.headers.get('location')).toContain('error=CredentialsSignin');
    expect(await versionOf(subject.id)).toBe(subject.sessionVersion + 1);
  });
});
