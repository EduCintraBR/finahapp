import { describe, expect, it } from 'vitest';
import { errorCode } from './error-code';

describe('errorCode: só o código vai para o log', () => {
  it('usa o SQLSTATE da causa, o código do Node ou o nome do erro, nunca a mensagem', () => {
    const drizzle = Object.assign(new Error('Failed query: insert ... params: Fixo Fictício,10000'), {
      name: 'DrizzleQueryError',
      cause: { code: 'P0001', message: 'falha' },
    });
    expect(errorCode(drizzle)).toBe('P0001');
    expect(errorCode(Object.assign(new Error('/x/y: not a directory'), { code: 'ENOTDIR' }))).toBe('ENOTDIR');
    expect(errorCode(new TypeError('Fixo Fictício R$ 100,00'))).toBe('TypeError');
    expect(errorCode(Object.assign(new Error('x'), { code: 'tem espaço e valor 10,00' }))).toBe('Error');
    expect(errorCode('texto solto')).toBe('desconhecido');
    expect(errorCode(null)).toBe('desconhecido');
  });
});
