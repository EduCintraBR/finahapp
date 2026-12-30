import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** scripts/sync-db-to-vps.sh com `docker`, `ssh` e `scp` falsos: nada sai da máquina (EDU-82). */
const SCRIPT = join(import.meta.dirname, 'sync-db-to-vps.sh');

let dir: string;
let remote: string;

const fake = (name: string, lines: string[]) => {
  const file = join(dir, 'bin', name);
  writeFileSync(file, ['#!/usr/bin/env bash', ...lines, ''].join('\n'));
  chmodSync(file, 0o755);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sync-vps-'));
  remote = join(dir, 'vps');
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(remote, 'backups'), { recursive: true });
  writeFileSync(join(dir, '.env'), 'POSTGRES_USER=finah\nPOSTGRES_DB=finah\n');
  writeFileSync(join(remote, '.env'), 'POSTGRES_USER=finah\nPOSTGRES_DB=finah\n');
  fake('docker', [
    'where=local; [ "$PWD" = "$VPS_DIR" ] && where=vps',
    'echo "$where $*" >> "$T/calls"',
    'case "$*" in',
    '  *"pg_restore --list"*) cat >/dev/null; seq 1 30 ;;',
    '  *pg_database*) [ "${CENTRAL:-0}" = erro ] && exit 2; echo "${CENTRAL:-0}" ;;',
    '  *"select count(*) from transactions"*) echo "${TX:-0}" ;;',
    '  *"ps app"*) echo healthy ;;',
    '  *pg_dump*) echo dump ;;',
    'esac',
    'exit 0',
  ]);
  // ssh host VAR=valor... bash -s: roda o bloco remoto aqui mesmo, dentro da pasta que faz de VPS.
  fake('ssh', ['shift', 'exec env "$@"']);
  fake('scp', ['cp "$2" "${3#*:}"']);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const run = (args: string[], extra: Record<string, string> = {}) =>
  spawnSync('bash', [SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      T: dir,
      VPS: 'deploy@vps.test',
      VPS_DIR: remote,
      REMOTE_DIR: remote,
      ...extra,
    },
  });
const vpsCalls = () =>
  readFileSync(join(dir, 'calls'), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('vps '));

describe('scripts/sync-db-to-vps.sh', () => {
  it.each([[[]], [['--force']]])(
    'VPS com o banco central: recusa antes de mexer em qualquer coisa (args %j)',
    (args) => {
      const r = run(args, { CENTRAL: '1', TX: '7' });
      expect(r.status, r.stderr).toBe(4);
      expect(r.stdout).toContain('já tem o banco central');
      expect(vpsCalls()).toHaveLength(1);
      expect(vpsCalls()[0]).toContain('pg_database');
      expect(existsSync(join(remote, 'backups', 'sync-incoming.dump'))).toBe(false);
    },
  );

  it('conferência do central com erro: para sem alterar nada', () => {
    const r = run(['--force'], { CENTRAL: 'erro' });
    expect(r.status).not.toBe(0);
    expect(vpsCalls()).toHaveLength(1);
  });

  it('VPS sem o central e com lançamentos: segue recusando sem --force', () => {
    const r = run([], { TX: '7' });
    expect(r.status, r.stderr).toBe(3);
    expect(vpsCalls().join('\n')).not.toMatch(/backup\.sh|stop|drop schema/);
  });

  it('VPS sem o central e vazia: faz o backup e depois a cópia, como antes', () => {
    const r = run([]);
    expect(r.status, r.stderr).toBe(0);
    const calls = vpsCalls().join('\n');
    expect(calls.indexOf('backup.sh')).toBeGreaterThan(0);
    expect(calls.indexOf('drop schema')).toBeGreaterThan(calls.indexOf('backup.sh'));
  });
});
