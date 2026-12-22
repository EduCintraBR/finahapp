import { describe, expect, it } from 'vitest';
import {
  columnGrantKey,
  hasFixedSearchPath,
  normalizeFunctionSignature,
  tableGrantKey,
  triggerDescriptor,
} from './catalog-audit';

describe('catalog-audit helpers', () => {
  it('normaliza assinatura de função preservando o schema quando presente', () => {
    expect(normalizeFunctionSignature('f()')).toBe('public.f()');
    expect(normalizeFunctionSignature('f(integer, text)')).toBe('public.f(integer, text)');
    expect(normalizeFunctionSignature('public.f()')).toBe('public.f()');
    expect(normalizeFunctionSignature('drizzle.f(integer)')).toBe('drizzle.f(integer)');
    expect(normalizeFunctionSignature('pgboss.create_queue(text, jsonb)')).toBe(
      'pgboss.create_queue(text, jsonb)',
    );
  });

  it('reconhece search_path fixo no proconfig', () => {
    expect(hasFixedSearchPath(null)).toBe(false);
    expect(hasFixedSearchPath(undefined)).toBe(false);
    expect(hasFixedSearchPath([])).toBe(false);
    expect(hasFixedSearchPath(['work_mem=4MB'])).toBe(false);
    expect(hasFixedSearchPath(['search_path=pg_catalog, pg_temp'])).toBe(true);
    expect(hasFixedSearchPath(['search_path='])).toBe(true);
  });

  it('descritor do gatilho leva a configuração da função ordenada (EDU-140)', () => {
    const base = { fn: 'public.g()', tgtype: 7, bodySha256: 'ab' };
    expect(triggerDescriptor({ ...base, config: [] })).toBe(
      'public.g() type=7 enabled=O when=no cols=0 body=ab config=[]',
    );
    expect(triggerDescriptor({ ...base, config: ['work_mem=4MB', 'search_path=pg_catalog, pg_temp'] })).toBe(
      'public.g() type=7 enabled=O when=no cols=0 body=ab config=["search_path=pg_catalog, pg_temp","work_mem=4MB"]',
    );
  });

  it('monta chaves estáveis de privilégio de tabela e coluna', () => {
    expect(tableGrantKey('public', 'users', 'finah_app', 'SELECT')).toBe('public.users|finah_app|SELECT');
    expect(columnGrantKey('public', 'accounts', 'status', 'finah_admin', 'UPDATE')).toBe(
      'public.accounts(status)|finah_admin|UPDATE',
    );
  });
});
