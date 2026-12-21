import { describe, expect, it } from 'vitest';
import { internalReturnPath } from './internal-path';

const dentroDoSite = [
  '/',
  '/lancamentos',
  '/lancamentos?mes=2026-11',
  '/lancamentos?mes=2026-11&detalhe=00000000-0000-4000-8000-000000000001',
  '/beneficios/00000000-0000-4000-8000-000000000002',
  '/fixos/00000000-0000-4000-8000-000000000003',
  '/resumo/previsto?mes=2026-12',
  '/conta/conferencia',
  '/casa/estoque#topo',
  '/lancamentos?voltar=%2Ffixos%2Fabc',
  '/categorias?q=a%20b',
  '/resumo/a-pagar?x=http://y',
  '/categorias?q="mercado"',
  '/fixos/./lista',
];

const foraDoSite = [
  '',
  '//exemplo.invalid',
  '///exemplo.invalid',
  '/\\exemplo.invalid',
  '\\\\exemplo.invalid',
  '/\t/exemplo.invalid',
  '/\n/exemplo.invalid',
  '/\r/exemplo.invalid',
  '/ /exemplo.invalid',
  ' /lancamentos',
  '/lancamentos\u0000',
  'https://exemplo.invalid',
  'http:/exemplo.invalid',
  'javascript:alert(1)',
  'lancamentos',
  '/..//exemplo.invalid',
  '/.//exemplo.invalid',
  '/%2e%2e//exemplo.invalid',
  '/a//b',
  '/' + 'a'.repeat(2048),
];

describe('internalReturnPath', () => {
  it.each(dentroDoSite)('aceita caminho do próprio site: %s', (entrada) => {
    expect(internalReturnPath(entrada)).toBe(entrada);
  });

  it.each(foraDoSite.map((v) => [JSON.stringify(v).slice(0, 40), v]))(
    'recusa retorno fora do site: %s',
    (_nome, entrada) => {
      expect(internalReturnPath(entrada)).toBeNull();
    },
  );

  it.each([null, undefined, 123, {}, new File(['/x'], 'x.txt')])('recusa valor que não é texto: %o', (v) => {
    expect(internalReturnPath(v)).toBeNull();
  });

  it('todo caminho aceito continua no próprio site', () => {
    const base = 'http://interno.invalid';
    for (const entrada of dentroDoSite) {
      const r = internalReturnPath(entrada);
      expect(r).not.toBeNull();
      expect(new URL(r!, base).origin).toBe(base);
      expect(r!.startsWith('//')).toBe(false);
    }
  });
});
