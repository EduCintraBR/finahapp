// Os testes com banco (`pnpm test:roles`) só rodam contra um Postgres local informado em TEST_DATABASE_URL. Aqui não há
// Postgres: um servidor TCP local conta as conexões que a execução real do projeto `roles` tenta abrir.
import { spawn } from 'node:child_process';
import { globSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localTestDatabaseUrl } from '../tests/postgres/test-database-url';

const ROOT = join(import.meta.dirname, '..');
const VITEST = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
const REFUSAL = 'só rodam com TEST_DATABASE_URL';

describe('localTestDatabaseUrl', () => {
  it.each([
    'postgres://finah:finah@localhost:5432/finah',
    'postgresql://finah:finah@127.0.0.1:5432/finah',
    'postgres://finah:p%40ss@[::1]:5432/finah_test',
    'postgres://localhost/finah-test',
  ])('aceita %s', (url) => {
    expect(localTestDatabaseUrl(url)).toBe(url);
  });

  it.each([
    ['ausente', undefined],
    ['vazio', ''],
    ['só espaços', '  '],
    ['espaço em volta', ' postgres://u:p@localhost:5432/db'],
    ['quebra de linha no fim', 'postgres://u:p@localhost:5432/db\n'],
    ['nome remoto', 'postgres://u:p@db.example.com:5432/db'],
    ['IP remoto', 'postgres://u:p@192.0.2.10:5432/db'],
    ['nome que começa com localhost', 'postgres://u:p@localhost.example.com:5432/db'],
    ['nome que termina com localhost', 'postgres://u:p@db-localhost:5432/db'],
    ['localhost só no usuário', 'postgres://localhost:5432@db.example.com/db'],
    ['duas arrobas', 'postgres://u:p@localhost@db.example.com/db'],
    ['host codificado', 'postgres://u:p@%6cocalhost:5432/db'],
    ['outro endereço da rede local', 'postgres://u:p@0.0.0.0:5432/db'],
    ['dois servidores', 'postgres://u:p@localhost:5432,db.example.com:5432/db'],
    ['dois servidores locais', 'postgres://u:p@localhost:5432,127.0.0.1:5433/db'],
    ['sem host', 'postgres://u:p@/db'],
    ['sem host, com porta', 'postgres://u:p@:5432/db'],
    ['sem banco', 'postgres://u:p@localhost:5432/'],
    ['parâmetro host', 'postgres://u:p@localhost:5432/db?host=db.example.com'],
    ['qualquer parâmetro', 'postgres://u:p@localhost:5432/db?sslmode=disable'],
    ['interrogação sem parâmetro', 'postgres://u:p@localhost:5432/db?'],
    ['parâmetro antes da barra', 'postgres://u:p@localhost?host=db.example.com/db'],
    ['fragmento', 'postgres://u:p@localhost:5432/db#x'],
    ['barra invertida', 'postgres://u:p@db.example.com\\@localhost:5432/db'],
    ['outro protocolo', 'http://localhost:5432/db'],
    ['endereço local só no fim', 'http://db.example.com/postgres://localhost/db'],
    ['formato chave=valor', 'host=localhost dbname=db'],
  ])('recusa: %s', (_caso, url) => {
    expect(() => localTestDatabaseUrl(url)).toThrow(REFUSAL);
  });

  it('não mostra o endereço recebido na recusa', () => {
    expect(() => localTestDatabaseUrl('postgres://u:segredo@db.example.com/db')).not.toThrow(
      /segredo|db\.example\.com/,
    );
  });
});

describe('preparo do projeto roles', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('usa só o banco de teste: troca DATABASE_URL e esvazia CENTRAL_DATABASE_URL', async () => {
    const test = 'postgres://finah:finah@localhost:5432/finah_test';
    vi.stubEnv('TEST_DATABASE_URL', test);
    vi.stubEnv('DATABASE_URL', 'postgres://finah:finah@db.example.invalid:5432/finah');
    vi.stubEnv('CENTRAL_DATABASE_URL', 'postgres://finah:finah@db.example.invalid:5432/central');
    await import('../tests/postgres/setup');
    expect(process.env.DATABASE_URL).toBe(test);
    // Vazio, e não ausente: assim um `.env` lido depois também não a preenche.
    expect(process.env.CENTRAL_DATABASE_URL).toBe('');
  });
});

describe('projeto roles do vitest', () => {
  let dir: string;
  let server: Server;
  let url: string;
  let connections: number;
  let onConnection: () => void;

  beforeEach(async () => {
    connections = 0;
    onConnection = () => {};
    server = createServer((socket) => {
      connections++;
      socket.on('error', () => {});
      socket.destroy();
      onConnection();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `postgres://finah:finah@127.0.0.1:${(server.address() as AddressInfo).port}/finah`;
    // O `.env` desta pasta preenche tudo: ele não pode escolher o banco.
    dir = mkdtempSync(join(tmpdir(), 'finah-roles-'));
    writeFileSync(
      join(dir, '.env'),
      ['DATABASE_URL', 'CENTRAL_DATABASE_URL', 'TEST_DATABASE_URL'].map((k) => `${k}=${url}\n`).join(''),
    );
  });

  afterEach(async () => {
    await new Promise((done) => server.close(done));
    rmSync(dir, { recursive: true, force: true });
  });

  /** Roda o projeto `roles` de verdade, com o `.env` acima na pasta atual. Para na primeira conexão. */
  function runRoles(env: Record<string, string>) {
    return new Promise<{ status: number | null; output: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [VITEST, 'run', '--project', 'roles', '--root', ROOT], {
        cwd: dir,
        env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: process.env.HOME, NO_COLOR: '1', ...env },
      });
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, output }));
      onConnection = () => child.kill();
    });
  }

  const files = globSync('tests/postgres/**/*.test.ts', { cwd: ROOT });

  it.each([
    ['sem TEST_DATABASE_URL, com DATABASE_URL e .env preenchidos', () => ({ DATABASE_URL: url })],
    ['com parâmetro no endereço', () => ({ TEST_DATABASE_URL: `${url}?application_name=x` })],
  ])('recusa todos os arquivos sem abrir conexão: %s', { timeout: 60_000 }, async (_caso, env) => {
    const { status, output } = await runRoles(env());
    expect(connections).toBe(0);
    expect(status).toBe(1);
    expect(output).toContain(REFUSAL);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(output).toMatch(new RegExp(`FAIL .*${RegExp.escape(file)}`));
    expect(output).toMatch(new RegExp(`Test Files +${files.length} failed \\(${files.length}\\)`));
    expect(output).toMatch(/Tests +no tests/);
  });

  it('com TEST_DATABASE_URL local, é nele que os testes conectam', { timeout: 60_000 }, async () => {
    const remote = 'postgres://finah:finah@db.example.invalid:5432/finah';
    writeFileSync(join(dir, '.env'), `DATABASE_URL=${remote}\n`);
    await runRoles({ DATABASE_URL: remote, TEST_DATABASE_URL: url });
    expect(connections).toBeGreaterThan(0);
  });
});
