import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** scripts/seed-dev.sh (EDU-113) com um `docker` falso no PATH: grava cada chamada e o ambiente do `docker run`. */
const SCRIPT = join(import.meta.dirname, 'seed-dev.sh');

let dir: string;

const DEV_ENV = [
  'POSTGRES_DB=finah_dev',
  'FINAH_APP_DB_PASSWORD=senha-app-ficticia',
  'SEED_USER1_NAME=Eduardo',
  'SEED_USER1_EMAIL=eduardo@example.com',
  'SEED_USER1_PASSWORD=senha-ficticia-1',
  'SEED_USER2_NAME=Viviane',
  'SEED_USER2_EMAIL=viviane@example.com',
  'SEED_USER2_PASSWORD=senha-ficticia-2',
  'SEED_OPENING_BALANCE=1.000,00',
  'SEED_OPENING_BALANCE_DATE=2026-10-01',
].join('\n');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seed-dev-'));
  mkdirSync(join(dir, 'bin'));
  const fake = join(dir, 'bin', 'docker');
  writeFileSync(
    fake,
    [
      '#!/usr/bin/env bash',
      'echo "$*" >> "$T/calls"',
      'if [ "$1 $2" = "compose -p" ] && [ "$4 $5" = "ps -q" ]; then [ "${NO_APP:-0}" = 1 ] || echo abc123; fi',
      'if [ "$1" = run ]; then env > "$T/run-env"; fi',
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(fake, 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const run = (args: string[], envFile: string | null, extra: Record<string, string> = {}) => {
  if (envFile !== null) writeFileSync(join(dir, '.env'), envFile);
  return spawnSync('bash', [SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { NODE_ENV: 'test', PATH: `${join(dir, 'bin')}:${process.env.PATH}`, T: dir, ...extra },
  });
};
const calls = () => {
  try {
    return readFileSync(join(dir, 'calls'), 'utf8');
  } catch {
    return '';
  }
};

describe('scripts/seed-dev.sh', () => {
  it('sem projeto: recusa e não chama o docker', () => {
    const r = run([], DEV_ENV);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('uso: bash scripts/seed-dev.sh');
    expect(calls()).toBe('');
  });

  it.each([
    'finah',
    'finah-ensaio-f0',
    'finah-devx',
    'finah-dev-',
    'FINAH-DEV',
    'x-finah-dev',
    'finah-dev/x',
  ])('recusa o projeto %s (fora da lista finah-dev / finah-dev-*) sem chamar o docker', (project) => {
    const r = run([project], DEV_ENV);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`o projeto '${project}' não é de desenvolvimento`);
    expect(calls()).toBe('');
  });

  it.each(['finah-dev', 'finah-dev-x', 'finah-dev-edu_2'])('aceita o projeto %s', (project) => {
    const r = run([project], DEV_ENV);
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toContain(`compose -p ${project} ps -q app`);
  });

  it.each(['NODE_ENV=production', "NODE_ENV=' Production '"])('recusa .env com %s', (line) => {
    const r = run(['finah-dev'], `${DEV_ENV}\n${line}\n`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('NODE_ENV=production');
    expect(calls()).toBe('');
  });

  it('recusa quando o app do projeto não está no ar, antes do build', () => {
    const r = run(['finah-dev'], DEV_ENV, { NO_APP: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('não está no ar');
    expect(calls()).not.toContain('build');
  });

  it('roda o seed do estágio build com NODE_ENV=development, como finah_app, sem senha na linha de comando', () => {
    const r = run(['finah-dev'], DEV_ENV);
    expect(r.status, r.stderr).toBe(0);
    const c = calls();
    expect(c).toContain('build --target build');
    expect(c).toMatch(/run --rm --network container:abc123 .*-e NODE_ENV=development .*node dist\/seed\.mjs/);
    expect(c).not.toContain('senha-');
    const env = readFileSync(join(dir, 'run-env'), 'utf8');
    expect(env).toContain('DATABASE_URL=postgres://finah_app:senha-app-ficticia@db:5432/finah_dev');
    expect(env).toContain('SEED_USER2_PASSWORD=senha-ficticia-2');
  });

  it('codifica a senha do finah_app na URL do seed (caracteres especiais não quebram a URL)', () => {
    const senha = 'p@ss:w/rd%#?& é';
    const r = run(
      ['finah-dev'],
      DEV_ENV.replace('FINAH_APP_DB_PASSWORD=senha-app-ficticia', `FINAH_APP_DB_PASSWORD=${senha}`),
    );
    expect(r.status, r.stderr).toBe(0);
    const line = readFileSync(join(dir, 'run-env'), 'utf8')
      .split('\n')
      .find((l) => l.startsWith('DATABASE_URL='));
    const url = new URL(line!.slice('DATABASE_URL='.length));
    expect(url.username).toBe('finah_app');
    expect(url.host).toBe('db:5432');
    expect(url.pathname).toBe('/finah_dev');
    expect(decodeURIComponent(url.password)).toBe(senha);
    expect(url.password).toBe(encodeURIComponent(senha));
  });
});
