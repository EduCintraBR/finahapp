import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * scripts/publicar.sh (EDU-151) com um `docker` falso no PATH. Como no deploy, o script entra pela entrada padrão
 * (`bash -s`), e o `run` falso lê a entrada: sem `</dev/null` ele engoliria o resto do script.
 */
const SCRIPT = readFileSync(join(import.meta.dirname, 'publicar.sh'), 'utf8');

let dir: string;
let state: string;
const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'publicar-'));
  state = join(dir, 'state');
  mkdirSync(state);
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'services'), 'db\nmigrate\napp\nworker\nbackup\ncaddy\n');
  writeFileSync(
    join(dir, 'bin/docker'),
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/calls"
case " $* " in
  *" run "*) cat >/dev/null; echo saida-do-migrate; exit "\${MIGRATE_EXIT:-0}" ;;
  *" config --services "*) cat "${dir}/services" ;;
esac
`,
  );
  chmodSync(join(dir, 'bin/docker'), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const publicar = (env: Record<string, string> = {}, args: string[] = []) =>
  spawnSync('bash', ['-s', '--', ...args], {
    input: SCRIPT,
    cwd: dir,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      STATE_DIR: state,
      ...env,
    },
  });
const calls = () => read('calls').split('\n').filter(Boolean);

describe('publicar.sh', () => {
  it('só troca os serviços depois do migrate, sem rodá-lo de novo', () => {
    const r = publicar();
    expect(r.status).toBe(0);
    expect(calls()).toEqual([
      'compose build',
      'compose up -d --no-build --no-recreate --no-deps --wait --wait-timeout 180 db',
      'compose run --rm --no-deps -T migrate',
      'compose config --services',
      'compose up -d --no-build --no-deps --remove-orphans db app worker backup caddy',
    ]);
    expect(existsSync(join(state, 'troca-iniciada'))).toBe(true);
    expect(r.stdout).not.toContain('saida-do-migrate');
  });

  it('migrate falha: repete o código de saída, não troca nada e guarda a saída só no servidor', () => {
    const r = publicar({ MIGRATE_EXIT: '3' });
    expect(r.status).toBe(3);
    expect(calls().at(-1)).toBe('compose run --rm --no-deps -T migrate');
    expect(existsSync(join(state, 'troca-iniciada'))).toBe(false);
    expect(`${r.stdout}${r.stderr}`).not.toContain('saida-do-migrate');
    expect(read('finah-migrate.log')).toBe('saida-do-migrate\n');
  });

  it.each(['db\nmigrate\nworker\n', 'db\nmigrate\napp\n', ''])(
    'lista de serviços sem app ou worker (%j): não troca',
    (services) => {
      writeFileSync(join(dir, 'services'), services);
      expect(publicar().status).toBe(1);
      expect(calls().at(-1)).toBe('compose config --services');
      expect(existsSync(join(state, 'troca-iniciada'))).toBe(false);
    },
  );

  it.each([
    ['sem STATE_DIR', { STATE_DIR: '' }, []],
    ['STATE_DIR inexistente', { STATE_DIR: '/nao/existe' }, []],
    ['opção desconhecida', {}, ['--qualquer']],
    ['ensaio sem projeto', { GUARD_ENSAIO: '1' }, ['--no-build']],
    ['ensaio no projeto finah', { GUARD_PROJECT: 'finah' }, ['--no-build']],
    ['ensaio com build', { GUARD_PROJECT: 'finah-ensaio-x' }, []],
  ] as [string, Record<string, string>, string[]][])(
    'recusa antes de qualquer docker: %s',
    (_nome, env, args) => {
      expect(publicar(env, args).status).toBe(1);
      expect(calls()).toEqual([]);
    },
  );

  it('ensaio: sem conseguir conferir a pasta (realpath falha), recusa antes de qualquer docker', () => {
    writeFileSync(join(dir, 'bin/realpath'), '#!/bin/sh\nexit 127\n');
    chmodSync(join(dir, 'bin/realpath'), 0o755);
    expect(publicar({ GUARD_ENSAIO: '1', GUARD_PROJECT: 'finah-ensaio-x' }, ['--no-build']).status).toBe(1);
    expect(calls()).toEqual([]);
  });

  // realpath falso: devolve a pasta protegida só como texto, sem criar nem usar nada nela.
  it.each(
    ['/opt/finah', '/opt/finah-dev', '/var/lib/finah-deploy'].flatMap((protegida) => [
      ['pasta do projeto', protegida],
      ['STATE_DIR', `${protegida}/sub`],
    ]),
  )('ensaio: recusa %s em %s antes de qualquer docker', (qual, destino) => {
    const alvo = qual === 'STATE_DIR' ? state : dir;
    writeFileSync(
      join(dir, 'bin/realpath'),
      `#!/usr/bin/env bash
for last; do :; done
case "$last" in
  "${alvo}") echo "${destino}" ;;
  *) echo "$last" ;;
esac
`,
    );
    chmodSync(join(dir, 'bin/realpath'), 0o755);
    const r = publicar({ GUARD_ENSAIO: '1', GUARD_PROJECT: 'finah-ensaio-x' }, ['--no-build']);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('pasta da produção ou da dev');
    expect(calls()).toEqual([]);
  });

  it('ensaio: todo comando leva -p do projeto de ensaio', () => {
    expect(publicar({ GUARD_ENSAIO: '1', GUARD_PROJECT: 'finah-ensaio-x' }, ['--no-build']).status).toBe(0);
    expect(calls()).toHaveLength(4);
    for (const call of calls()) expect(call).toMatch(/^compose -p finah-ensaio-x /);
  });
});
