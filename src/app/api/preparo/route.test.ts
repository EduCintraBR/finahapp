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
  saveCalls: 0,
  renewCalls: 0,
  renewResult: null as { codigos: string[]; conjunto: string } | null,
  saveArgs: [] as unknown[],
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
  saveRecoveryCodes: async (...args: unknown[]) => {
    state.saveCalls++;
    state.saveArgs = args;
    return true;
  },
  renewPendingRecoveryCodes: async () => {
    state.renewCalls++;
    return state.renewResult;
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
import { PREPARATION_LIMITS, resetPreparationQuotas } from '@/server/auth/request-quota';
import { GET, POST } from './route';

const ACCOUNT_ID = '00000000-0000-4000-8000-0000000000aa';

const getReq = (ip = '10.0.0.1') =>
  new Request('https://app.example/api/preparo', { headers: { 'x-real-ip': ip } });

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
  state.saveCalls = 0;
  state.renewCalls = 0;
  state.renewResult = null;
  state.saveArgs = [];
  resetPreparationQuotas();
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
    for (const badBody of [
      '{',
      '[]',
      '{}',
      '{"acao":"outra"}',
      '{"acao":"tentar","extra":1}',
      '{"acao":"guardei"}',
      '{"acao":"guardei","conjunto":"curto"}',
      '{"acao":"guardei","conjunto":"conjunto com espaço  1"}',
      '{"acao":"guardei","conjunto":"conjuntoFicticio_A-123","extra":1}',
      '{"acao":"tentar","conjunto":"conjuntoFicticio_A-123"}',
    ]) {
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
    const res = await GET(getReq());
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
    const res = await GET(getReq());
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

const CONJUNTO = 'conjuntoFicticio_A-123';
const jsonPost = (acao: string, ip = '10.0.0.1') =>
  postReq(
    { origin: 'https://app.example', 'content-type': 'application/json', 'x-real-ip': ip },
    JSON.stringify(acao === 'guardei' ? { acao, conjunto: CONJUNTO } : { acao }),
  );

describe('POST /api/preparo · Guardei e novos códigos', () => {
  it('guardei grava a marca antes de ler o estado', async () => {
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    state.prepResult = { situacao: 'preparando' };
    const res = await POST(jsonPost('guardei'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ situacao: 'preparando' });
    expect([state.saveCalls, state.prepCalls]).toEqual([1, 1]);
    expect(state.saveArgs[2]).toBe(CONJUNTO);
  });

  it('novos-codigos só devolve códigos no estado codigos-pendentes', async () => {
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    const codigos = Array.from({ length: 10 }, (_, i) => `ficticio-${i}`);
    state.renewResult = { codigos, conjunto: CONJUNTO };
    state.prepResult = { situacao: 'codigos-pendentes', conjunto: CONJUNTO };
    const pend = await POST(jsonPost('novos-codigos'));
    expect(await pend.json()).toEqual({ situacao: 'codigos-pendentes', conjunto: CONJUNTO, codigos });

    // Outra aba trocou os códigos entre a gravação e a leitura: não devolve códigos que já não valem.
    state.prepResult = { situacao: 'codigos-pendentes', conjunto: 'outroConjuntoFicticio1' };
    const other = await POST(jsonPost('novos-codigos'));
    expect(await other.json()).toEqual({ situacao: 'codigos-pendentes', conjunto: 'outroConjuntoFicticio1' });

    state.renewResult = null;
    state.prepResult = { situacao: 'preparando' };
    const done = await POST(jsonPost('novos-codigos'));
    expect(await done.json()).toEqual({ situacao: 'preparando' });
  });

  it('sem tíquete, guardei e novos-codigos dão 401 sem gravar', async () => {
    for (const acao of ['guardei', 'novos-codigos']) expect((await POST(jsonPost(acao))).status).toBe(401);
    expect([state.saveCalls, state.renewCalls, state.prepCalls]).toEqual([0, 0, 0]);
  });
});

describe('/api/preparo · cotas antes do banco', () => {
  const expect429 = async (res: Response) => {
    expect(res.status).toBe(429);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(Number(res.headers.get('retry-after')))).toBe(true);
    expect(await res.text()).toBe('');
  };

  it('por conta: pedido 60 passa, 61 recebe 429 sem ler o banco nem apagar o tíquete', async () => {
    expect(PREPARATION_LIMITS.perAccount).toBe(60);
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    state.prepResult = { situacao: 'preparando' };
    for (let i = 0; i < 60; i++) expect((await GET(getReq(`10.1.0.${i}`))).status).toBe(200);
    await expect429(await GET(getReq('10.2.0.1')));
    expect(state.prepCalls).toBe(60);
    expect(state.setCalls).toEqual([]);
    expect(state.cookies.has('finah-prepare')).toBe(true);
  });

  it('por IP: pedido 120 passa, 121 recebe 429 antes de ler o tíquete', async () => {
    expect(PREPARATION_LIMITS.perIp).toBe(120);
    for (let i = 0; i < 120; i++) expect((await GET(getReq('10.3.0.1'))).status).toBe(401);
    const setBefore = state.setCalls.length;
    await expect429(await GET(getReq('10.3.0.1')));
    expect(state.setCalls.length).toBe(setBefore);
    expect((await GET(getReq('10.3.0.2'))).status).toBe(401);
  });

  it('novos-codigos: 3 em 10 min por conta, o 4º recebe 429 sem gerar códigos', async () => {
    state.cookies.set('finah-prepare', signTicket('prepare', { id: ACCOUNT_ID, sessionVersion: 1 }));
    state.prepResult = { situacao: 'codigos-pendentes', conjunto: CONJUNTO };
    state.renewResult = { codigos: ['ficticio'], conjunto: CONJUNTO };
    for (let i = 0; i < 3; i++) expect((await POST(jsonPost('novos-codigos'))).status).toBe(200);
    await expect429(await POST(jsonPost('novos-codigos')));
    expect(state.renewCalls).toBe(3);
  });
});
