/** Tíquetes do cadastro (EDU-105): validade, finalidade, assinatura, marcador de senha e rotas públicas. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPublicPath } from '@/auth.config';
import { CENTRAL_LOGIN_PASSWORD_MARKER, verifyPassword } from './password';
import { parseTicket, signTicket, ticketPaths, ticketSeconds } from './signup-ticket';

const ID = '00000000-0000-4000-8000-000000000001';
const T0 = 1_800_000_000_000;

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', 'segredo-ficticio-para-teste-de-tiquete');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('C18 · marcador de senha do banco da Família', () => {
  it('verifyPassword real devolve false para vazio, marcador, senha comum e 200 letras', async () => {
    expect(CENTRAL_LOGIN_PASSWORD_MARKER).toBe('login-no-central');
    expect(CENTRAL_LOGIN_PASSWORD_MARKER.startsWith('$argon2')).toBe(false);
    for (const candidate of ['', CENTRAL_LOGIN_PASSWORD_MARKER, 'senha1234567', 'x'.repeat(200)]) {
      expect(await verifyPassword(CENTRAL_LOGIN_PASSWORD_MARKER, candidate), candidate.slice(0, 20)).toBe(
        false,
      );
    }
  });
});

describe('C20 e C25 · tíquetes de /verificacao e /api/preparo', () => {
  it('caminhos dos cookies são os mais curtos possíveis', () => {
    expect(ticketPaths).toEqual({ verify: '/verificacao', prepare: '/api/preparo' });
    expect(ticketSeconds).toBe(1800);
  });

  it('C20 · tíquete de uma finalidade é recusado na outra, nos dois sentidos', () => {
    const verify = signTicket('verify', { id: ID, sessionVersion: 1 }, T0);
    const prepare = signTicket('prepare', { id: ID, sessionVersion: 1 }, T0);

    expect(parseTicket('verify', verify, T0 + 1_000)).toEqual({
      purpose: 'verify',
      id: ID,
      sessionVersion: 1,
      expires: T0 + 1_800_000,
    });
    expect(parseTicket('prepare', prepare, T0 + 1_000)).toEqual({
      purpose: 'prepare',
      id: ID,
      sessionVersion: 1,
      expires: T0 + 1_800_000,
    });
    expect(parseTicket('prepare', verify, T0 + 1_000)).toBeNull();
    expect(parseTicket('verify', prepare, T0 + 1_000)).toBeNull();
  });

  it('C25 · vence em 30 min sem renovar, e recusa alteração de corpo ou assinatura', () => {
    for (const purpose of ['verify', 'prepare'] as const) {
      const token = signTicket(purpose, { id: ID, sessionVersion: 2 }, T0);
      expect(parseTicket(purpose, token, T0 + 1_799_999)).not.toBeNull();
      // Ler o tíquete perto do fim não estende a validade.
      expect(parseTicket(purpose, token, T0 + 1_800_000)).toBeNull();

      const [body, mac] = token.split('.');
      const tamperedBody = Buffer.from(
        JSON.stringify({ purpose, id: ID, sessionVersion: 3, expires: T0 + 1_800_000 }),
      ).toString('base64url');
      const badMac = (mac![0] === 'A' ? 'B' : 'A') + mac!.slice(1);

      expect(parseTicket(purpose, `${tamperedBody}.${mac}`, T0 + 1_000)).toBeNull();
      expect(parseTicket(purpose, `${body}.${badMac}`, T0 + 1_000)).toBeNull();
      expect(parseTicket(purpose, `${token}.extra`, T0 + 1_000)).toBeNull();
      expect(parseTicket(purpose, '', T0 + 1_000)).toBeNull();
      expect(parseTicket(purpose, undefined, T0 + 1_000)).toBeNull();
    }
  });
});

describe('rotas públicas do cadastro por caminho exato', () => {
  it('libera só /verificacao, /preparando e /api/preparo exatos', () => {
    for (const path of ['/verificacao', '/preparando', '/api/preparo']) {
      expect(isPublicPath(path), path).toBe(true);
      expect(isPublicPath(`${path}/extra`), `${path}/extra`).toBe(false);
    }
  });
});
