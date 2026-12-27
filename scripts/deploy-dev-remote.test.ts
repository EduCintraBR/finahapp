import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * scripts/deploy-dev-remote.sh (EDU-152): ordem da publicação e volta, com `docker`, `git`, `curl` e `sleep` falsos.
 * O script tem caminhos fixos da dev: só roda uma CÓPIA com o APP_DIR trocado por uma pasta temporária.
 */
const SCRIPT = readFileSync(join(import.meta.dirname, 'deploy-dev-remote.sh'), 'utf8');
const APP_DIR_LINE = /^APP_DIR=\/opt\/finah-dev$/m;
const SHA = 'a'.repeat(40);
const PREV = 'b'.repeat(40);

let dir: string;
const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');

function copia(appDir: string): string {
  if (!APP_DIR_LINE.test(SCRIPT)) throw new Error('linha do APP_DIR mudou: ajuste o teste');
  const copy = SCRIPT.replace(APP_DIR_LINE, `APP_DIR=${appDir}`);
  const code = copy.replace(/^\s*#.*$/gm, '');
  if (code.includes('/opt/')) throw new Error('a cópia ainda aponta para /opt: não rodar');
  return copy;
}

function fake(name: string, body: string) {
  writeFileSync(join(dir, 'bin', name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(dir, 'bin', name), 0o755);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'deploy-dev-'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'app/.git'), { recursive: true });
  writeFileSync(join(dir, 'deploy.sh'), copia(join(dir, 'app')));
  writeFileSync(join(dir, 'services'), 'db\nmigrate\napp\nworker\nbackup\n');
  fake(
    'docker',
    `case " $* " in
  *" ps "*) case "$*" in *".State"*".Health}}") echo "app running healthy" ;; esac; exit 0 ;;
esac
echo "docker $*" >> "${dir}/calls"
case " $* " in
  *" run "*) echo saida-do-migrate; exit "\${MIGRATE_EXIT:-0}" ;;
  *" config --services "*) cat "${dir}/services" ;;
  *" --remove-orphans "*)
    # só a primeira troca pode falhar: a volta tem que conseguir subir a anterior
    if [ ! -e "${dir}/trocou" ]; then : > "${dir}/trocou"; exit "\${UP_EXIT:-0}"; fi ;;
esac`,
  );
  fake(
    'git',
    `while [ "\${1:-}" = -c ]; do shift 2; done
case "$*" in
  "rev-parse origin/dev") echo ${SHA} ;;
  "rev-parse -q --verify HEAD") echo ${PREV} ;;
  checkout*) echo "git checkout \${!#}" >> "${dir}/calls" ;;
esac`,
  );
  fake('curl', `case "$*" in *http_code*) printf '%s' "\${HEALTH:-200}" ;; *) echo Finah ;; esac`);
  fake('sleep', ':');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const deploy = (env: Record<string, string> = {}) =>
  spawnSync('bash', [join(dir, 'deploy.sh')], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      SSH_ORIGINAL_COMMAND: SHA,
      ...env,
    },
  });

const dc = 'docker compose -p finah-dev';
const TROCA = `${dc} up -d --no-build --no-deps --remove-orphans db app worker backup`;
const ATE_O_MIGRATE = [
  'docker image inspect finah-dev:local',
  'docker tag finah-dev:local finah-dev:previous',
  `git checkout ${SHA}`,
  `${dc} build`,
  `${dc} up -d --no-build --no-recreate --no-deps --wait --wait-timeout 180 db`,
  `${dc} run --rm --no-deps -T migrate`,
];
const VOLTA = [
  `git checkout ${PREV}`,
  'docker image inspect finah-dev:previous',
  'docker tag finah-dev:previous finah-dev:local',
];
const calls = () => read('calls').split('\n').filter(Boolean);

describe('deploy-dev-remote.sh', () => {
  it('tudo certo: db, migrate e só então a troca, sem voltar atrás', () => {
    const r = deploy();
    expect(r.status).toBe(0);
    expect(calls()).toEqual([
      ...ATE_O_MIGRATE,
      `${dc} config --services`,
      TROCA,
      'docker image prune -f',
      'docker builder prune -f --filter until=168h',
    ]);
    expect(`${r.stdout}${r.stderr}`).not.toContain('saida-do-migrate');
  });

  it('migrate falha: nada é trocado e a volta não sobe serviço nenhum', () => {
    const r = deploy({ MIGRATE_EXIT: '1' });
    expect(r.status).toBe(1);
    expect(calls()).toEqual([...ATE_O_MIGRATE, ...VOLTA]);
    expect(`${r.stdout}${r.stderr}`).not.toContain('saida-do-migrate');
    expect(read('finah-dev-migrate.log')).toBe('saida-do-migrate\n');
  });

  it.each([
    ['a troca falha', { UP_EXIT: '1' }],
    ['o app novo não fica saudável', { HEALTH: '500' }],
  ] as [string, Record<string, string>][])(
    '%s: a volta sobe a versão anterior sem rodar o migrate',
    (_nome, env) => {
      const r = deploy(env);
      expect(r.status).toBe(1);
      expect(calls()).toEqual([
        ...ATE_O_MIGRATE,
        `${dc} config --services`,
        TROCA,
        ...VOLTA,
        `${dc} config --services`,
        TROCA,
      ]);
    },
  );
});
