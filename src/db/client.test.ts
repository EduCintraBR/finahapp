import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb, getDb } from './client';

const URL_BASE = 'postgres://finah_app:x@localhost:5432/finah';
const g = globalThis as unknown as { __finahDb?: unknown };

describe('conexão principal (EDU-139)', () => {
  afterEach(() => {
    delete g.__finahDb;
    vi.unstubAllEnvs();
  });

  it.each(['dbname=outro', 'database=outro', 'user=outro', 'password=y', 'options=-c%20role%3Doutro'])(
    'recusa query param %s em createDb e na DATABASE_URL de getDb',
    (qs) => {
      const bad = `${URL_BASE}?${qs}`;
      expect(() => createDb(bad)).toThrow(/não permitido/);
      vi.stubEnv('DATABASE_URL', bad);
      expect(() => getDb()).toThrow(/não permitido/);
    },
  );

  it('tira parâmetro desconhecido e mantém sslmode, banco, usuário e as opções de quem chama', () => {
    // Lazy: o postgres.js só conecta na primeira consulta.
    const { options } = createDb(`${URL_BASE}?sslmode=require&foo=bar`, { max: 3 }).client;
    expect(options).toMatchObject({ database: 'finah', user: 'finah_app', ssl: 'require', max: 3 });
    expect(options.connection).not.toHaveProperty('foo');
  });
});
