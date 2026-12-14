import { afterEach, describe, expect, it } from 'vitest';
import { getCentralDb } from './central-client';

describe('getCentralDb (B1/B7)', () => {
  const prevCentral = process.env.CENTRAL_DATABASE_URL;
  const prevDb = process.env.DATABASE_URL;
  const g = globalThis as unknown as { __finahCentralDb?: unknown };

  afterEach(() => {
    delete g.__finahCentralDb;
    if (prevCentral === undefined) delete process.env.CENTRAL_DATABASE_URL;
    else process.env.CENTRAL_DATABASE_URL = prevCentral;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  });

  it('falha fechado sem CENTRAL_DATABASE_URL, mesmo com DATABASE_URL definida', () => {
    delete g.__finahCentralDb;
    delete process.env.CENTRAL_DATABASE_URL;
    process.env.DATABASE_URL = 'postgres://finah_app:x@localhost:5432/finah';
    expect(() => getCentralDb()).toThrow('CENTRAL_DATABASE_URL não definida');
  });
});
