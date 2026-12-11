import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnyDB } from './client';
import { assertSeedAllowed, runSeedCli, seed, seedConfigFromEnv } from './seed';

const ROOT = join(import.meta.dirname, '..', '..');
const SEED_SCRIPT = join(ROOT, 'src', 'db', 'seed.ts');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const VALID_ENV = {
  DATABASE_URL: 'postgres://invalido:invalido@127.0.0.1:1/invalido',
  SEED_USER1_NAME: 'Eduardo',
  SEED_USER1_EMAIL: 'eduardo@example.com',
  SEED_USER1_PASSWORD: 'senha-ficticia-1',
  SEED_USER2_NAME: 'Viviane',
  SEED_USER2_EMAIL: 'viviane@example.com',
  SEED_USER2_PASSWORD: 'senha-ficticia-2',
  SEED_OPENING_BALANCE: '1.000,00',
  SEED_OPENING_BALANCE_DATE: '2026-10-01',
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('guarda de produção do seed (EDU-78)', () => {
  it('recusa NODE_ENV=production com mensagem clara', () => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production' })).toThrow(/NODE_ENV=production/);
    expect(() => assertSeedAllowed({ NODE_ENV: ' PRODUCTION ' })).toThrow(/NODE_ENV=production/);
  });

  it('permite desenvolvimento, teste e NODE_ENV ausente', () => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'development' })).not.toThrow();
    expect(() => assertSeedAllowed({ NODE_ENV: 'test' })).not.toThrow();
    expect(() => assertSeedAllowed({})).not.toThrow();
  });

  it('runSeedCli sai com erro antes de conectar quando NODE_ENV=production', async () => {
    const createDb = vi.fn();
    const error = vi.fn();
    const log = vi.fn();

    const code = await runSeedCli({ ...VALID_ENV, NODE_ENV: 'production' }, { createDb, log, error });

    expect(code).toBe(1);
    expect(createDb).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NODE_ENV=production'));
  });

  it('seed() recusa rodar com NODE_ENV=production sem tocar no banco', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const transaction = vi.fn();
    const fakeDb = { transaction } as unknown as AnyDB;

    await expect(seed(fakeDb, seedConfigFromEnv(VALID_ENV))).rejects.toThrow(/NODE_ENV=production/);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('processo CLI sai com erro antes de tentar conectar quando NODE_ENV=production', () => {
    const res = spawnSync(process.execPath, [TSX, SEED_SCRIPT], {
      cwd: ROOT,
      env: { ...process.env, ...VALID_ENV, NODE_ENV: 'production' },
      encoding: 'utf8',
    });

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('NODE_ENV=production');
    expect(res.stdout).toBe('');
  });
});
