import { describe, expect, it } from 'vitest';
import { errorCode } from './error-code';

const MARCADOR = 'MARCADOR-FICTICIO-123';

/** Erro no formato do Drizzle: a mensagem traz a query e os parâmetros; a causa é o erro do driver. */
const drizzleError = (cause: Record<string, unknown>) =>
  Object.assign(new Error(`Failed query: insert into "transactions" ...\nparams: ${MARCADOR},10000`), {
    name: 'DrizzleQueryError',
    cause: Object.assign(new Error(`falha com ${MARCADOR}`), cause),
  });

describe('errorCode: log só com nome, código e regra', () => {
  it('formato de produção (postgres.js): regra em constraint_name', () => {
    const err = drizzleError({ code: '23514', constraint_name: 'recurring_amount_positive' });
    expect(errorCode(err)).toBe('DrizzleQueryError 23514 regra recurring_amount_positive');
    expect(errorCode(err)).not.toContain(MARCADOR);
  });

  it('formato dos testes (PGlite): regra em constraint', () => {
    expect(errorCode(drizzleError({ code: '23505', constraint: 'tx_recurring_occurrence' }))).toBe(
      'DrizzleQueryError 23505 regra tx_recurring_occurrence',
    );
  });

  it('sem regra: nome e código; nada de texto livre', () => {
    expect(errorCode(drizzleError({ code: 'P0001' }))).toBe('DrizzleQueryError P0001');
    expect(errorCode(Object.assign(new Error('/x/y: not a directory'), { code: 'ENOTDIR' }))).toBe(
      'Error ENOTDIR',
    );
    expect(errorCode(new TypeError(`${MARCADOR} R$ 100,00`))).toBe('TypeError');
    expect(errorCode(Object.assign(new Error('x'), { code: 'tem espaço e valor 10,00' }))).toBe('Error');
    expect(errorCode(drizzleError({ code: '23514', constraint_name: `regra ${MARCADOR}` }))).toBe(
      'DrizzleQueryError 23514',
    );
    expect(errorCode('texto solto')).toBe('desconhecido');
    expect(errorCode(null)).toBe('desconhecido');
  });
});
