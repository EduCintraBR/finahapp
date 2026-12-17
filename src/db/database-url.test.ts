import { describe, expect, it } from 'vitest';
import { sanitizeDatabaseUrl } from './database-url';

const URL_BASE = 'postgres://finah_app@localhost:5432/finah';

describe('sanitizeDatabaseUrl (EDU-139)', () => {
  it.each(['ssl', 'sslrootcert', 'sslcert', 'sslkey', 'sslnegotiation', 'SSL'])('recusa %s', (param) => {
    expect(() => sanitizeDatabaseUrl(`${URL_BASE}?${param}=x`)).toThrow(
      'Parâmetro de conexão não permitido na URL do banco.',
    );
    expect(() => sanitizeDatabaseUrl(`${URL_BASE}?sslmode=require&${param}=x`)).toThrow(/não permitido/);
  });

  it('mantém sslmode e connect_timeout', () => {
    const url = `${URL_BASE}?sslmode=require&connect_timeout=5`;
    expect(sanitizeDatabaseUrl(url)).toBe(url);
  });
});
