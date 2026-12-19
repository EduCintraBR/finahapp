/** C27 · rota /api/preparo: conferência de Origin (T2), JSON, no-store, 401 sem corpo e troca de sessão. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signTicket } from '@/server/auth/signup-ticket';

const state = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  setCalls: [] as { name: string; value: string; options: Record<string, unknown> }[],
  prepCalls: 0,
  prepResult: null as unknown,
  signInCalls: 0,
  signInError: null as unknown,
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = state.cookies.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    set: (name: string, value: string, options: Record<string, unknown>) => {
      state.setCalls.push({ name, value, options });
      if (options.maxAge === 0) state.cookies.delete(name);
      else state.cookies.set(name, value);
    },
  }),
}));

vi.mock('@/db/central-client', () => ({ getCentralDb: () => ({}) }));
vi.mock('@/server/auth/preparation', () => ({
  preparation: async () => {
    state.prepCalls++;
    return state.prepResult;
  },
}));
vi.mock('@/auth', () => ({
  signIn: async () => {
    state.signInCalls++;
    if (state.signInError) throw state.signInError;
    return '/';
  },
}));

vi.mock('next-auth', () => {
  class AuthError extends Error {}
  class CredentialsSignin extends AuthError {}
  return { AuthError, CredentialsSignin };
});

import { CredentialsSignin } from 'next-auth';
import { GET, POST } from './route';

const ACCOUNT_ID = '00000000-0000-4000-8000-0000000000aa';

function postReq(headers: Record<string, string>, body = JSON.stringify({ acao: 'tentar' })) {
  return new Request('https://app.example/api/preparo', { method: 'POST', headers, body });
}

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', 'segredo-ficticio-para-rota-preparo');
  vi.stubEnv('AUTH_URL', 'https://app.example');
  state.cookies.clear();
  state.setCalls = [];
  state.prepCalls = 0;
  state.prepResult = null;
  state.signInCalls = 0;
  state.signInError = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/preparo · T2 Origin e formato antes de ler tíquete ou banco', () => {
  it('recusa Origin ausente, null, de outro site e X-Forwarded-Host sem ler o banco', async () => {
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    state.prepResult = { situacao: 'preparando' };

    const badHeaders: Record<string, string>[] = [
      { 'content-type': 'application/json' },
      { origin: 'null', 'content-type': 'application/json' },
      { origin: 'https://evil.example', 'content-type': 'application/json' },
      {
        origin: 'https://evil.example',
        'x-forwarded-host': 'evil.example',
        'content-type': 'application/json',
      },
    ];
    for (const headers of badHeaders) {
      const res = await POST(postReq(headers));
      expect(res.status).toBe(403);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.text()).toBe('');
    }
    expect(state.prepCalls).toBe(0);
  });

  it('quando AUTH_URL está vazia, compara Origin só com https://Host e ignora X-Forwarded-Host', async () => {
    vi.stubEnv('AUTH_URL', '');
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    state.prepResult = { situacao: 'preparando' };

    const spoofed = await POST(
      postReq({
        origin: 'https://evil.example',
        host: 'app.example',
        'x-forwarded-host': 'evil.example',
        'content-type': 'application/json',
      }),
    );
    expect(spoofed.status).toBe(403);
    expect(state.prepCalls).toBe(0);

    const httpOrigin = await POST(
      postReq({
        origin: 'http://app.example',
        host: 'app.example',
        'content-type': 'application/json',
      }),
    );
    expect(httpOrigin.status).toBe(403);
    expect(state.prepCalls).toBe(0);

    const ok = await POST(
      postReq({
        origin: 'https://app.example',
        host: 'app.example',
        'content-type': 'application/json',
      }),
    );
    expect(ok.status).toBe(200);
    expect(state.prepCalls).toBe(1);
  });

  it('recusa conteúdo que não seja application/json e corpo fora do formato', async () => {
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    for (const ct of ['text/plain', 'application/x-www-form-urlencoded', '']) {
      const headers: Record<string, string> = { origin: 'https://app.example' };
      if (ct) headers['content-type'] = ct;
      const res = await POST(postReq(headers));
      expect(res.status).toBe(415);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.text()).toBe('');
    }
    for (const badBody of ['{', '[]', '{}', '{"acao":"outra"}', '{"acao":"tentar","extra":1}']) {
      const res = await POST(
        postReq({ origin: 'https://app.example', 'content-type': 'application/json' }, badBody),
      );
      expect(res.status).toBe(400);
      expect(await res.text()).toBe('');
    }
    expect(state.prepCalls).toBe(0);
  });
});

describe('GET e POST /api/preparo · respostas e cookie', () => {
  it('sem tíquete válido devolve 401 sem corpo, no-store e apaga o cookie em /api/preparo', async () => {
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('');
    expect(state.setCalls.at(-1)).toEqual({
      name: 'finah-prepare',
      value: '',
      options: { httpOnly: true, secure: true, sameSite: 'strict', path: '/api/preparo', maxAge: 0 },
    });
  });

  it('tíquete da Tela 1 não serve em /api/preparo', async () => {
    state.cookies.set('finah-prepare', signTicket('verify', { id: ACCOUNT_ID, sessionVersion: 1 }));
    const res = await GET();
    expect(res.status).toBe(401);
    expect(state.prepCalls).toBe(0);
  });

  it('entrar com Família ainda em preparo devolve situação sem chamar signIn nem apagar o tíquete', async () => {
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    state.prepResult = { situacao: 'preparando' };

    const res = await POST(
      postReq(
        { origin: 'https://app.example', 'content-type': 'application/json' },
        JSON.stringify({ acao: 'entrar' }),
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ situacao: 'preparando' });
    expect(state.signInCalls).toBe(0);
    expect(state.setCalls).toEqual([]);
  });

  it('entrar com Família pronta abre a sessão e apaga o tíquete; zero linhas no provider vira 401', async () => {
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    state.prepResult = { situacao: 'pronta' };

    const ok = await POST(
      postReq(
        { origin: 'https://app.example', 'content-type': 'application/json' },
        JSON.stringify({ acao: 'entrar' }),
      ),
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ situacao: 'pronta' });
    expect(state.signInCalls).toBe(1);
    expect(state.setCalls.at(-1)).toMatchObject({ name: 'finah-prepare', value: '', options: { maxAge: 0 } });

    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    state.signInError = new CredentialsSignin();
    const lost = await POST(
      postReq(
        { origin: 'https://app.example', 'content-type': 'application/json' },
        JSON.stringify({ acao: 'entrar' }),
      ),
    );
    expect(lost.status).toBe(401);
    expect(await lost.text()).toBe('');
  });
});
