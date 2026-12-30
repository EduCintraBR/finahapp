import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnyDB } from './client';
import { assertSeedAllowed, describeSeedError, runSeedCli, seed, seedConfigFromEnv } from './seed';

const ROOT = join(import.meta.dirname, '..', '..');
const SEED_SCRIPT = join(ROOT, 'src', 'db', 'seed.ts');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
// o tsx compila o seed a cada processo: com o cache frio, passa dos 5 s padrão
const SPAWN_TIMEOUT = 30_000;

const VALID_ENV = {
  DATABASE_URL: 'postgres://invalido:invalido@127.0.0.1:1/invalido',
  SEED_USER1_NAME: 'Rodrigo',
  SEED_USER1_EMAIL: 'rodrigo@example.com',
  SEED_USER1_PASSWORD: 'senha-ficticia-1',
  SEED_USER2_NAME: 'Tatiane',
  SEED_USER2_EMAIL: 'tatiane@example.com',
  SEED_USER2_PASSWORD: 'senha-ficticia-2',
  SEED_OPENING_BALANCE: '1.000,00',
  SEED_OPENING_BALANCE_DATE: '2026-10-01',
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('guarda de produção do seed (EDU-78, lista de permissão da EDU-113)', () => {
  it('recusa NODE_ENV=production com mensagem clara', () => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production' })).toThrow(/recebido: NODE_ENV="production"/);
    expect(() => assertSeedAllowed({ NODE_ENV: ' PRODUCTION ' })).toThrow(
      /recebido: NODE_ENV=" PRODUCTION "/,
    );
  });

  it('recusa NODE_ENV ausente, vazio ou fora da lista, dizendo o valor recebido', () => {
    expect(() => assertSeedAllowed({})).toThrow(/recebido: NODE_ENV ausente/);
    expect(() => assertSeedAllowed({ NODE_ENV: undefined })).toThrow(/recebido: NODE_ENV ausente/);
    expect(() => assertSeedAllowed({ NODE_ENV: '' })).toThrow(/recebido: NODE_ENV=""/);
    expect(() => assertSeedAllowed({ NODE_ENV: '   ' })).toThrow(/recebido: NODE_ENV="   "/);
    expect(() => assertSeedAllowed({ NODE_ENV: 'staging' })).toThrow(/recebido: NODE_ENV="staging"/);
    expect(() => assertSeedAllowed({ NODE_ENV: 'dev' })).toThrow(/recebido: NODE_ENV="dev"/);
    expect(() => assertSeedAllowed({ NODE_ENV: 'development-x' })).toThrow(
      /NODE_ENV=development ou NODE_ENV=test/,
    );
  });

  it('permite só development e test, sem diferença de maiúsculas e espaços', () => {
    for (const v of ['development', 'test', ' Development ', 'TEST']) {
      expect(() => assertSeedAllowed({ NODE_ENV: v })).not.toThrow();
    }
  });

  it('runSeedCli sai com erro antes de conectar quando NODE_ENV=production', async () => {
    const createDb = vi.fn();
    const error = vi.fn();
    const log = vi.fn();

    const code = await runSeedCli({ ...VALID_ENV, NODE_ENV: 'production' }, { createDb, log, error });

    expect(code).toBe(1);
    expect(createDb).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NODE_ENV="production"'));
  });

  it('runSeedCli sai com erro antes de conectar quando NODE_ENV está ausente', async () => {
    const createDb = vi.fn();
    const error = vi.fn();

    const code = await runSeedCli({ ...VALID_ENV }, { createDb, log: vi.fn(), error });

    expect(code).toBe(1);
    expect(createDb).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NODE_ENV ausente'));
  });

  it('seed() recusa rodar com NODE_ENV=production sem tocar no banco', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const transaction = vi.fn();
    const fakeDb = { transaction } as unknown as AnyDB;

    await expect(seed(fakeDb, seedConfigFromEnv(VALID_ENV))).rejects.toThrow(/NODE_ENV="production"/);
    expect(transaction).not.toHaveBeenCalled();
  });

  it(
    'processo CLI sai com erro antes de tentar conectar quando NODE_ENV=production',
    () => {
      const res = spawnSync(process.execPath, [TSX, SEED_SCRIPT], {
        cwd: ROOT,
        env: { ...process.env, ...VALID_ENV, NODE_ENV: 'production' },
        encoding: 'utf8',
      });

      expect(res.status).toBe(1);
      expect(res.stderr).toContain('NODE_ENV="production"');
      expect(res.stdout).toBe('');
    },
    SPAWN_TIMEOUT,
  );

  it(
    'processo CLI sem NODE_ENV sai com erro antes de tentar conectar',
    () => {
      const env: Record<string, string | undefined> = { ...process.env, ...VALID_ENV };
      delete env.NODE_ENV;
      const res = spawnSync(process.execPath, [TSX, SEED_SCRIPT], {
        cwd: ROOT,
        env: env as NodeJS.ProcessEnv,
        encoding: 'utf8',
      });

      expect(res.status).toBe(1);
      expect(res.stderr).toContain('NODE_ENV ausente');
      expect(res.stdout).toBe('');
    },
    SPAWN_TIMEOUT,
  );

  it(
    'o padrão do pnpm db:seed é development, mas um NODE_ENV=production do ambiente vence',
    () => {
      const script = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts[
        'db:seed'
      ] as string;
      // o arquivo de padrão vem antes do .env: o .env e o ambiente podem sobrescrevê-lo
      expect(script).toMatch(/--env-file=scripts\/seed-dev\.env --env-file-if-exists=\.env /);
      expect(readFileSync(join(ROOT, 'scripts', 'seed-dev.env'), 'utf8')).toMatch(/^NODE_ENV=development$/m);

      const run = (nodeEnv: string | undefined) => {
        const env: Record<string, string | undefined> = { ...process.env, ...VALID_ENV, NODE_ENV: nodeEnv };
        if (nodeEnv === undefined) delete env.NODE_ENV;
        return spawnSync(process.execPath, [TSX, '--env-file=scripts/seed-dev.env', SEED_SCRIPT], {
          cwd: ROOT,
          env: env as NodeJS.ProcessEnv,
          encoding: 'utf8',
        });
      };
      // sem NODE_ENV, o padrão deixa passar da guarda e o seed só falha ao conectar no banco inválido
      const semEnv = run(undefined);
      expect(semEnv.stderr).not.toContain('O seed só roda');
      expect(semEnv.stderr).toContain('[seed] falhou');
      // com NODE_ENV=production no ambiente, a guarda recusa antes de conectar
      const prod = run('production');
      expect(prod.status).toBe(1);
      expect(prod.stderr).toContain('NODE_ENV="production"');
      expect(prod.stderr).not.toContain('[seed] falhou');
    },
    SPAWN_TIMEOUT,
  );
});

describe('mensagem de erro do seed (EDU-82)', () => {
  const failed = (cause: unknown) =>
    new Error(
      'Failed query: insert into "households" ("id") values ($1)\nparams: eduardo@example.com,$argon2id$hash-ficticio',
      { cause },
    );

  it('mostra a causa do Postgres e nunca os parâmetros da consulta', () => {
    const text = describeSeedError(failed(Object.assign(new Error('permission denied'), { code: '42501' })));
    expect(text).toBe('Failed query: insert into "households" ("id") values ($1) (causa: permission denied)');
  });

  it.each(['3D000', '42P01'])('banco ou tabela ausente (%s): manda rodar o db:migrate', (code) => {
    const text = describeSeedError(failed(Object.assign(new Error('does not exist'), { code })));
    expect(text).toContain('(causa: does not exist)');
    expect(text).toContain('Rode `pnpm db:migrate` antes');
    expect(text).not.toContain('eduardo@example.com');
    expect(text).not.toContain('argon2id');
  });

  it('sem mensagem na causa, usa o código; sem causa, só a mensagem', () => {
    expect(describeSeedError(failed({ message: '', code: 'ECONNREFUSED' }))).toContain(
      '(causa: ECONNREFUSED)',
    );
    expect(describeSeedError(new Error('Esperava 2 usuários'))).toBe('Esperava 2 usuários');
    expect(describeSeedError('texto')).toBe('texto');
  });

  it('o pnpm db:migrate local segue a ordem do compose: papéis, central, drizzle/ da Família, papéis (EDU-218)', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['db:migrate']!.split(' && ').map((s) => s.replace(/^tsx .* /, ''))).toEqual([
      'pnpm db:roles',
      'pnpm db:central prepare',
      'pnpm db:central migrate',
      'pnpm db:central grants',
      'src/db/migrate.ts',
      'pnpm db:roles',
    ]);
    expect(scripts['db:central']).toMatch(/src\/db\/central-setup\.ts$/);
  });
});
