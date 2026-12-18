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

  it('recusa o projeto de produção (finah) sem chamar o docker', () => {
    const r = run(['finah'], DEV_ENV);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("o projeto 'finah' é o da produção");
    expect(calls()).toBe('');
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
});
