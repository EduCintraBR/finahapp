import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorDigest, reportError, safeErrorSummary } from './report-error';

describe('errorDigest', () => {
  it('lê o digest que o Next.js põe nos erros de Server Component', () => {
    expect(errorDigest(Object.assign(new Error('x'), { digest: '123456' }))).toBe('123456');
  });

  it('ignora digest ausente, vazio ou que não é texto', () => {
    expect(errorDigest(new Error('x'))).toBeUndefined();
    expect(errorDigest(Object.assign(new Error('x'), { digest: '' }))).toBeUndefined();
    expect(errorDigest({ digest: 42 })).toBeUndefined();
    expect(errorDigest('falhou')).toBeUndefined();
    expect(errorDigest(null)).toBeUndefined();
  });
});

describe('safeErrorSummary', () => {
  it('nunca leva a mensagem nem o stack (podem conter valores)', () => {
    const error = Object.assign(new Error('saldo R$ 1.234,56 do Fulano'), { digest: 'abc' });
    const summary = safeErrorSummary(error, 'app');
    expect(summary).toEqual({ boundary: 'app', name: 'Error', digest: 'abc' });
    expect(JSON.stringify(summary)).not.toContain('1.234,56');
  });

  it('aceita valores que não são Error (lançados por componente cliente)', () => {
    expect(safeErrorSummary('R$ 10,00', 'root')).toEqual({
      boundary: 'root',
      name: 'string',
      digest: undefined,
    });
  });
});

describe('reportError', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('em produção escreve só o resumo seguro', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportError(new Error('R$ 99,90 no mercado'), 'global');
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls[0])).not.toContain('99,90');
  });
});
