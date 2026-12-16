import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { psqlDoPapel } from './psql-papel';

// Roda o restore.sh e o ensaio.sh reais com psql e pg_restore falsos, que só anotam as chamadas.
// O efeito no Postgres de verdade é conferido no scripts/compose-smoke.sh.

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'banco-novo-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, 'bin'));
  mkdirSync(path.join(dir, 'daily'));
  for (const name of ['restore.sh', 'ensaio.sh', 'banco-novo.sh', 'restauracao.sh']) {
    const source = readFileSync(path.join('docker/backup', name), 'utf8');
    writeFileSync(
      path.join(dir, name),
      // O restore.sh usa pipefail: o sh do contêiner (busybox) aceita, o do CI pode não aceitar, o bash sempre.
      (name === 'restore.sh' ? source.replace('#!/bin/sh', '#!/bin/bash') : source)
        .replaceAll('/backups', dir)
        .replaceAll('/tmp/ensaio.lock', path.join(dir, 'ensaio.lock')),
    );
    chmodSync(path.join(dir, name), 0o755);
  }
  writeFileSync(path.join(dir, 'retrato.sql'), '');
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(dir, 'bin', name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(dir, 'bin', name), 0o755);
  };
  stub(
    'psql',
    `echo "psql $*" >> "$LOG"
case "$*" in
  *"create database"*) [ -z "\${FAIL_CREATE:-}" ] || exit 2 ;;
  *"revoke all on database"*) [ -z "\${FAIL_REVOKE:-}" ] || exit 2 ;;
  *"pg_database where datname"*) echo 0 ;;
  *"d.datname = "*) echo "\${TARGET_EXISTS:-f}" ;;
  *pg_catalog.pg_class*) echo users ;;
  *has_database_privilege*) echo "\${ABERTO:-f}" ;;
  *pg_database_size*) echo 1000 ;;
  *retrato.sql*) echo "tabela public.users 2" ;;
  *"count(*)"*) echo 2 ;;${psqlDoPapel('$LOG.sql')}
esac`,
  );
  stub('pg_restore', 'echo "pg_restore $*" >> "$LOG"');
  const dump = path.join(dir, 'daily', 'finah-20261213-030000.dump');
  writeFileSync(dump, 'x');
  writeFileSync(dump.replace('.dump', '.retrato'), 'data 2026-12-13\ntabela public.users 2\n');

  const run = (script: string, args: string[], env: Record<string, string> = {}) => {
    const log = path.join(dir, 'calls.log');
    writeFileSync(log, '');
    let code = 0;
    let out = '';
    try {
      out = execFileSync(path.join(dir, script), args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
          LOG: log,
          PGDATABASE: 'finah',
          DRILL_STATUS_FILE: path.join(dir, 'status', 'drill.json'),
          DRILL_RESERVE_MB: '0',
          ...env,
        },
      });
    } catch (error) {
      const failure = error as { status: number; stdout: string };
      code = failure.status;
      out = failure.stdout;
    }
    return { code, out, calls: readFileSync(log, 'utf8') };
  };
  return { dump, run };
}

const criado = (name: string) => `-c create database "${name}" template template0`;
const revogado = (name: string) => `-c revoke all on database "${name}" from public`;

describe('banco novo na restauração e no ensaio', () => {
  it('restore.sh cria fechado (PUBLIC e finah_admin), antes de restaurar, e confere depois', () => {
    const { dump, run } = sandbox();
    const { code, calls } = run('restore.sh', [dump, 'meu_teste']);
    expect(code).toBe(0);
    const create = calls.indexOf(criado('meu_teste'));
    const revoke = calls.indexOf(revogado('meu_teste'));
    const restore = calls.indexOf('pg_restore ');
    const check = calls.indexOf('has_database_privilege');
    expect(create).toBeGreaterThan(-1);
    expect(revoke).toBeGreaterThan(create);
    expect(calls).toContain('from finah_admin');
    expect(restore).toBeGreaterThan(revoke);
    expect(check).toBeGreaterThan(restore);
    expect(calls).toContain("rolname = 'finah_admin'");
  });

  it('criar_banco_fechado apaga o banco recém-criado se o revoke falhar e não apaga se o create falhar', () => {
    const { dump, run } = sandbox();
    const revokeFail = run('restore.sh', [dump, 'meu_teste'], { FAIL_REVOKE: '1' });
    expect(revokeFail.code).not.toBe(0);
    expect(revokeFail.calls).toContain('drop database if exists "meu_teste" with (force)');

    const createFail = run('restore.sh', [dump, 'meu_teste'], { FAIL_CREATE: '1' });
    expect(createFail.code).not.toBe(0);
    expect(createFail.calls).not.toContain('drop database if exists "meu_teste" with (force)');
  });

  it('restore.sh falha e apaga o banco se ele ficar aberto', () => {
    const { dump, run } = sandbox();
    const { code, out, calls } = run('restore.sh', [dump, 'meu_teste'], { ABERTO: 't' });
    expect(code).toBe(1);
    expect(out).toContain('ficou aberto');
    expect(calls).toContain('drop database if exists "meu_teste" with (force)');
  });

  it.each([
    'postgres',
    'template0',
    'template1',
    'finah',
    'Nome',
    '1abc',
    'a-b',
    'a"; b',
    'a\nb',
    'a'.repeat(64),
  ])('restore.sh recusa o destino %j sem chamar o banco', (target) => {
    const { dump, run } = sandbox();
    const { code, calls } = run('restore.sh', [dump, target]);
    expect(code).toBe(1);
    expect(calls).toBe('');
  });

  it('ensaio.sh cria o temporário fechado e passa', () => {
    const { run } = sandbox();
    const { code, out, calls } = run('ensaio.sh', []);
    expect(out).toContain('PASSOU');
    expect(code).toBe(0);
    expect(calls).toContain(criado('finah_ensaio'));
    expect(calls).toContain(revogado('finah_ensaio'));
    expect(calls).toContain("rolname = 'finah_admin'");
  });

  it('ensaio.sh falha e apaga o temporário se ele ficar aberto', () => {
    const { run } = sandbox();
    const { code, out, calls } = run('ensaio.sh', [], { ABERTO: 't' });
    expect(code).toBe(1);
    expect(out).toContain('ficou aberto');
    expect(calls.lastIndexOf('drop database if exists "finah_ensaio"')).toBeGreaterThan(
      calls.indexOf('pg_restore '),
    );
  });

  it('criar_banco_fechado e banco_fechado recusam nome inválido ou reservado sem chamar o psql', () => {
    const { dir, log } = (() => {
      const d = mkdtempSync(path.join(tmpdir(), 'banco-novo-helper-'));
      dirs.push(d);
      const l = path.join(d, 'calls.log');
      writeFileSync(l, '');
      const bin = path.join(d, 'bin');
      mkdirSync(bin);
      writeFileSync(path.join(bin, 'psql'), `#!/bin/sh\necho "psql $*" >> "${l}"\n`);
      chmodSync(path.join(bin, 'psql'), 0o755);
      return { dir: d, log: l };
    })();
    const helper = path.resolve('docker/backup/banco-novo.sh');
    for (const bad of ['', '1abc', 'Nome', 'a;b', 'postgres', 'template0', 'template1']) {
      let code = 0;
      try {
        execFileSync('sh', ['-c', `. "${helper}"; criar_banco_fechado "$1"`, '_', bad], {
          env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` },
        });
      } catch (error) {
        code = (error as { status: number }).status;
      }
      expect(code).toBe(1);
    }
    expect(readFileSync(log, 'utf8')).toBe('');
  });
});
