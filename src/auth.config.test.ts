import { describe, expect, it } from 'vitest';
import { isPublicPath } from './auth.config';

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
