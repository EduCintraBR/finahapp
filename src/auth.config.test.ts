import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { authConfig, isPublicPath } from './auth.config';

describe('isPublicPath', () => {
  it('libera o login, o convite e a página de privacidade', () => {
    expect(isPublicPath('/login')).toBe(true);
    expect(isPublicPath('/convite')).toBe(true);
    expect(isPublicPath('/privacy')).toBe(true);
  });

  it.each([
    '/privacy/',
    '/privacy/x',
    '/privacy/../ajustes',
    '/privacyx',
    '/privacy.rsc',
    '/privacy;x',
    '/privacy%2fx',
    '/%70rivacy',
    '/Privacy',
    '/PRIVACY',
    '//privacy',
    '/x/privacy',
    '/api/privacy',
  ])('só o caminho exato de /privacy é público: %s exige login', (path) => {
    expect(isPublicPath(path)).toBe(false);
  });

  it.each([
    '/convite/',
    '/convite/x',
    '/convite/../ajustes',
    '/convitex',
    '/convites',
    '/convite.rsc',
    '/convite;x',
    '/convite%2fx',
    '/Convite',
    '//convite',
    '/x/convite',
    '/api/convite',
  ])('só o caminho exato de /convite é público: %s exige login', (path) => {
    expect(isPublicPath(path)).toBe(false);
  });

  it.each(['/', '/ajustes', '/lancamentos', '/cartoes', '/casa', '/relatorios', '/login/x', '/api/entries'])(
    '%s continua exigindo login',
    (path) => {
      expect(isPublicPath(path)).toBe(false);
    },
  );
});

describe.each(['/verificacao', '/preparando', '/api/preparo'])('rota pública %s', (path) => {
  it('libera somente o caminho exato', () => {
    expect(isPublicPath(path)).toBe(true);
    for (const variant of [
      path + '/',
      path + '/x',
      path + '/../ajustes',
      path + 'x',
      path + '.rsc',
      path + ';x',
      path + '%2Fx',
      path.toUpperCase(),
      '/' + path,
      '/x' + path,
      '/api' + path,
      path.replace('p', '%70').replace('v', '%76'),
    ]) {
      expect(isPublicPath(variant), variant).toBe(false);
    }
  });
});

describe.each(['finah-verify', 'finah-prepare'])('sem sessão, com %s', (name) => {
  function authorize(path: string) {
    const request = new NextRequest('https://example.test' + path, {
      headers: { cookie: name + '=ficticio' },
    });
    return authConfig.callbacks.authorized({ auth: null, request });
  }

  it.each(['/', '/ajustes', '/lancamentos'])('nega a página %s', (path) => {
    expect(authorize(path)).toBe(false);
  });

  it.each(['/api/entries', '/api/preparo/x'])('nega a API %s', async (path) => {
    const response = authorize(path);
    if (!(response instanceof Response)) throw new Error('Esperava uma resposta HTTP');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: 'Não autenticado.' });
  });
});
