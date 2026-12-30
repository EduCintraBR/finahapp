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
  'FINAH_PROVISIONER_DB_PASSWORD=senha-prov-ficticia',
  'SEED_USER1_NAME=Rodrigo',
  'SEED_USER1_EMAIL=rodrigo@example.com',
  'SEED_USER1_PASSWORD=senha-ficticia-1',
  'SEED_USER2_NAME=Tatiane',
  'SEED_USER2_EMAIL=tatiane@example.com',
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
      'if [ "$1" = run ]; then n=$(ls "$T"/run-env-* 2>/dev/null | wc -l); env > "$T/run-env-$n"; fi',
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

  it('roda o seed em dois passos mínimos (provisioner para household, finah_app para seed), sem senha na linha de comando', () => {
    const r = run(['finah-dev'], DEV_ENV);
    expect(r.status, r.stderr).toBe(0);
    const c = calls();
    expect(c).toContain('build --target build');
    expect(c).toMatch(
      /run --rm --network container:abc123 -e NODE_ENV=development -e DATABASE_URL -e CENTRAL_DATABASE_URL finah-seed-dev:local node dist\/seed\.mjs household/,
    );
    expect(c).toMatch(
      /run --rm --network container:abc123 -e NODE_ENV=development -e DATABASE_URL -e CENTRAL_DATABASE_URL -e SEED_SKIP_HOUSEHOLD=1 .*node dist\/seed\.mjs\b/,
    );
    expect(c).not.toContain('senha-');

    const provEnv = readFileSync(join(dir, 'run-env-0'), 'utf8');
    expect(provEnv).toContain(
      'DATABASE_URL=postgres://finah_provisioner:senha-prov-ficticia@db:5432/finah_dev',
    );
    expect(provEnv).toContain(
      'CENTRAL_DATABASE_URL=postgres://finah_provisioner:senha-prov-ficticia@db:5432/finah_central',
    );
    expect(provEnv).not.toContain('senha-app-ficticia');

    const appEnv = readFileSync(join(dir, 'run-env-1'), 'utf8');
    expect(appEnv).toContain('DATABASE_URL=postgres://finah_app:senha-app-ficticia@db:5432/finah_dev');
    expect(appEnv).toContain(
      'CENTRAL_DATABASE_URL=postgres://finah_app:senha-app-ficticia@db:5432/finah_central',
    );
    expect(appEnv).toContain('SEED_USER2_PASSWORD=senha-ficticia-2');
    expect(appEnv).not.toContain('senha-prov-ficticia');
  });

  it('recusa quando falta FINAH_PROVISIONER_DB_PASSWORD no .env', () => {
    const noProv = DEV_ENV.split('\n')
      .filter((l) => !l.startsWith('FINAH_PROVISIONER_DB_PASSWORD='))
      .join('\n');
    const r = run(['finah-dev'], noProv);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FINAH_PROVISIONER_DB_PASSWORD');
    expect(calls()).toBe('');
  });

  it('codifica as senhas nas quatro URLs do seed (caracteres especiais não quebram a URL)', () => {
    const app = 'p@ss:w/rd%#?& é';
    const prov = 'pr@v:s/nha%#?& ã';
    const r = run(
      ['finah-dev'],
      DEV_ENV.replace('=senha-app-ficticia', `=${app}`).replace('=senha-prov-ficticia', `=${prov}`),
    );
    expect(r.status, r.stderr).toBe(0);
    const passos = [
      { arquivo: 'run-env-0', papel: 'finah_provisioner', senha: prov },
      { arquivo: 'run-env-1', papel: 'finah_app', senha: app },
    ];
    for (const { arquivo, papel, senha } of passos) {
      const linhas = readFileSync(join(dir, arquivo), 'utf8').split('\n');
      for (const [nome, banco] of [
        ['DATABASE_URL', '/finah_dev'],
        ['CENTRAL_DATABASE_URL', '/finah_central'],
      ]) {
        const url = new URL(linhas.find((l) => l.startsWith(`${nome}=`))!.slice(`${nome}=`.length));
        expect(url.username).toBe(papel);
        expect(url.host).toBe('db:5432');
        expect(url.pathname).toBe(banco);
        expect(decodeURIComponent(url.password)).toBe(senha);
        expect(url.password).toBe(encodeURIComponent(senha));
      }
    }
  });
});
