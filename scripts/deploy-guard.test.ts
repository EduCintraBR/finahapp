import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * scripts/deploy-guard.sh (EDU-114) com um `docker` falso no PATH: `compose config` vai para o docker real
 * (renderização offline, sem daemon); o resto (tag, image inspect, compose up) só é gravado em `calls`.
 * Todas as senhas aqui são fictícias.
 */
vi.setConfig({ testTimeout: 60_000 });

const SCRIPT = join(import.meta.dirname, 'deploy-guard.sh');
const REPO = join(import.meta.dirname, '..');
const REAL_DOCKER = spawnSync('bash', ['-c', 'command -v docker'], { encoding: 'utf8' }).stdout.trim();
const hasDocker = REAL_DOCKER !== '' && spawnSync(REAL_DOCKER, ['compose', 'version']).status === 0;

const PASS_PG = 'PgSenhaFicticia1234567890abcdefghij';
const PASS_APP = 'AppSenhaFicticia1234567890abcdefghi';
const PASS_PROV = 'ProvSenhaFicticia1234567890abcdefgh';
const ENV_OK = `POSTGRES_PASSWORD=${PASS_PG}\nFINAH_APP_DB_PASSWORD=${PASS_APP}\nFINAH_PROVISIONER_DB_PASSWORD=${PASS_PROV}\n`;

const svc = (url: string) => `    image: finah:local\n    environment:\n      DATABASE_URL: ${url}\n`;
const COMPOSE_NEW = `services:\n  app:\n${svc('postgres://finah_app:\${FINAH_APP_DB_PASSWORD}@db:5432/finah')}  worker:\n${svc('postgres://finah_app:\${FINAH_APP_DB_PASSWORD}@db:5432/finah')}`;
const COMPOSE_OLD = `services:\n  app:\n${svc('postgres://finah:\${POSTGRES_PASSWORD}@db:5432/finah')}  worker:\n${svc('postgres://finah:\${POSTGRES_PASSWORD}@db:5432/finah')}`;

// Só um dos dois serviços antigo, ou usuário que também não é finah_app: nada disso é fase 0.
const APP_URL = 'postgres://finah_app:${FINAH_APP_DB_PASSWORD}@db:5432/finah';
const OLD_URL = 'postgres://finah:${POSTGRES_PASSWORD}@db:5432/finah';
const PROV_URL = 'postgres://finah_provisioner:${FINAH_PROVISIONER_DB_PASSWORD}@db:5432/finah';
const compose = (appUrl: string, workerUrl: string) =>
  `services:\n  app:\n${svc(appUrl)}  worker:\n${svc(workerUrl)}`;
const MISTOS: [string, string][] = [
  ['só o app antigo', compose(OLD_URL, APP_URL)],
  ['só o worker antigo', compose(APP_URL, OLD_URL)],
  ['app como finah_provisioner', compose(PROV_URL, APP_URL)],
];

// O que o deploy.yml manda para a pasta de estado antes da conferência das senhas: db e migrate do Compose a publicar.
const COMPOSE_NEXT = `services:
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?}
  migrate:
    image: finah:local
    environment:
      FINAH_APP_DB_PASSWORD: \${FINAH_APP_DB_PASSWORD:?}
      FINAH_PROVISIONER_DB_PASSWORD: \${FINAH_PROVISIONER_DB_PASSWORD:?}
`;

let dir: string;
let app: string;
let state: string;

const write = (path: string, content: string) => writeFileSync(path, content);
const read = (path: string) => readFileSync(path, 'utf8');
const calls = () => (existsSync(join(dir, 'calls')) ? read(join(dir, 'calls')) : '');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'deploy-guard-'));
  app = join(dir, 'app');
  state = join(dir, 'state');
  mkdirSync(app);
  mkdirSync(join(dir, 'bin'));
  write(join(app, '.env'), ENV_OK);
  write(join(app, 'docker-compose.yml'), COMPOSE_NEW);
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  const fake = join(dir, 'bin', 'docker');
  write(
    fake,
    [
      '#!/usr/bin/env bash',
      'if [ "$1" = compose ] && [[ " $* " == *" config "* ]]; then exec ' + REAL_DOCKER + ' "$@"; fi',
      `echo "$*" >> "${dir}/calls"`,
      `if [ "$1 $2" = "image inspect" ] && [ -e "${dir}/no-previous" ]; then exit 1; fi`,
      'if [ "$1 $2" = "image inspect" ] && [ "$3" = "-f" ]; then echo sha256:atual; fi',
      `if [ "$1" = tag ] && [ -e "${dir}/tag-fails" ]; then exit 1; fi`,
      `if [ "$1 $2" = "compose up" ] && [ -e "${dir}/up-fails" ]; then exit 1; fi`,
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(fake, 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const guard = (args: string[], extraPath = '') =>
  spawnSync('bash', [SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { NODE_ENV: 'test', PATH: `${extraPath}${join(dir, 'bin')}:${process.env.PATH}`, HOME: dir },
  });
const out = (r: ReturnType<typeof guard>) => `${r.stdout}${r.stderr}`;
const noSecrets = (text: string) => {
  for (const s of [PASS_PG, PASS_APP, PASS_PROV]) expect(text).not.toContain(s);
};

describe('check-branch', () => {
  it('passa neste repositório', () => {
    const r = guard(['check-branch', REPO]);
    expect(r.status).toBe(0);
  });

  it('falha fechada num ramo sem roles.mjs', () => {
    mkdirSync(join(dir, 'ramo/scripts'), { recursive: true });
    mkdirSync(join(dir, 'ramo/src/db'), { recursive: true });
    write(join(dir, 'ramo/scripts/build-scripts.mjs'), "entryPoints: { worker: 'src/worker/index.ts' }");
    write(join(dir, 'ramo/src/db/roles.ts'), '');
    const r = guard(['check-branch', join(dir, 'ramo')]);
    expect(r.status).toBe(1);
    expect(out(r)).toContain('roles.mjs');
  });

  it('falha fechada se o roles.ts sumiu', () => {
    mkdirSync(join(dir, 'ramo/scripts'), { recursive: true });
    write(join(dir, 'ramo/scripts/build-scripts.mjs'), "roles: 'src/db/roles.ts',");
    expect(guard(['check-branch', join(dir, 'ramo')]).status).toBe(1);
  });
});

describe.skipIf(!hasDocker)('check-passwords', () => {
  beforeEach(() => write(join(state, 'compose.next.yml'), COMPOSE_NEXT));
  it('passa com 3 senhas fortes e distintas, sem imprimir valor', () => {
    const r = guard(['check-passwords', app, state]);
    expect(r.status).toBe(0);
    noSecrets(out(r));
    expect(out(r)).not.toMatch(/\b3[0-9]\b/);
  });

  it('aceita aspas e CR no .env', () => {
    write(
      join(app, '.env'),
      `POSTGRES_PASSWORD=${PASS_PG}\r\nFINAH_APP_DB_PASSWORD="${PASS_APP}"\r\nFINAH_PROVISIONER_DB_PASSWORD='${PASS_PROV}'\r\n`,
    );
    expect(guard(['check-passwords', app, state]).status).toBe(0);
  });

  it.each([
    ['sem .env', null],
    [
      'sem POSTGRES_PASSWORD',
      `FINAH_APP_DB_PASSWORD=${PASS_APP}\nFINAH_PROVISIONER_DB_PASSWORD=${PASS_PROV}\n`,
    ],
    ['sem senha do app', `POSTGRES_PASSWORD=${PASS_PG}\nFINAH_PROVISIONER_DB_PASSWORD=${PASS_PROV}\n`],
    [
      'senha do provisioner vazia',
      `POSTGRES_PASSWORD=${PASS_PG}\nFINAH_APP_DB_PASSWORD=${PASS_APP}\nFINAH_PROVISIONER_DB_PASSWORD=\n`,
    ],
    ['senha do app curta (31)', ENV_OK.replace(PASS_APP, 'a'.repeat(31))],
    ['senha do provisioner curta', ENV_OK.replace(PASS_PROV, 'curta1')],
    ['senha do app com símbolo', ENV_OK.replace(PASS_APP, `${'a'.repeat(32)}-x`)],
    // O Compose interpola `$x`: o que sobra é a senha que o migrate receberia.
    ['senha do app cortada por $', ENV_OK.replace(PASS_APP, `${'a'.repeat(20)}$x`)],
    ['senha do app curta com comentário longo', ENV_OK.replace(PASS_APP, `curta # ${'a'.repeat(40)}`)],
    ['senha do provisioner com espaço', ENV_OK.replace(PASS_PROV, `${'a'.repeat(20)} ${'b'.repeat(20)}`)],
    ['app igual ao provisioner', ENV_OK.replace(PASS_PROV, PASS_APP)],
    ['app igual ao superusuário', ENV_OK.replace(PASS_PG, PASS_APP)],
    ['provisioner igual ao superusuário', ENV_OK.replace(PASS_PROV, PASS_PG)],
  ])('falha: %s', (_nome, env) => {
    if (env === null) rmSync(join(app, '.env'));
    else write(join(app, '.env'), env);
    const r = guard(['check-passwords', app, state]);
    expect(r.status).toBe(1);
    noSecrets(out(r));
  });

  it('lê o .env como o Compose lê (export na frente)', () => {
    write(join(app, '.env'), ENV_OK.replace('FINAH_APP_DB_PASSWORD', 'export FINAH_APP_DB_PASSWORD'));
    expect(guard(['check-passwords', app, state]).status).toBe(0);
  });

  it.each([
    ['sem o Compose a publicar', null],
    ['Compose a publicar sem o serviço migrate', COMPOSE_NEW],
  ])('falha fechada: %s', (_nome, yml) => {
    if (yml === null) rmSync(join(state, 'compose.next.yml'));
    else write(join(state, 'compose.next.yml'), yml);
    const r = guard(['check-passwords', app, state]);
    expect(r.status).toBe(1);
    noSecrets(out(r));
  });

  it('diz o nome da variável que falta', () => {
    write(join(app, '.env'), ENV_OK.replace(PASS_PROV, ''));
    write(join(state, 'compose.next.yml'), COMPOSE_NEXT.replaceAll(':?}', ':-}'));
    expect(out(guard(['check-passwords', app, state]))).toContain('Defina FINAH_PROVISIONER_DB_PASSWORD');
  });

  it('usa só a última atribuição da variável', () => {
    write(join(app, '.env'), `FINAH_APP_DB_PASSWORD=curta\n${ENV_OK}`);
    expect(guard(['check-passwords', app, state]).status).toBe(0);
  });

  it('aceita exatamente 32 caracteres', () => {
    write(join(app, '.env'), ENV_OK.replace(PASS_APP, 'a'.repeat(32)));
    expect(guard(['check-passwords', app, state]).status).toBe(0);
  });
});

describe.skipIf(!hasDocker)('prepare-state', () => {
  it('guarda a cópia do Compose ao vivo com hash e sem imprimir valores', () => {
    const r = guard(['prepare-state', app, state]);
    expect(r.status).toBe(0);
    noSecrets(out(r));
    expect(read(join(state, 'compose.previous.yml'))).toBe(COMPOSE_NEW);
    const sha = spawnSync('sha256sum', [join(state, 'compose.previous.yml')], {
      encoding: 'utf8',
    }).stdout.split(' ')[0];
    expect(read(join(state, 'compose.previous.sha256')).trim()).toBe(sha);
    expect(existsSync(join(state, 'fase0-aplicada'))).toBe(false);
  });

  it('pasta de estado ausente: falha fechada (não vale como 1ª publicação)', () => {
    rmSync(state, { recursive: true });
    const r = guard(['prepare-state', app, state]);
    expect(r.status).toBe(1);
    expect(existsSync(state)).toBe(false);
  });

  it('pasta de estado com modo diferente de 700: falha fechada', () => {
    chmodSync(state, 0o755);
    expect(guard(['prepare-state', app, state]).status).toBe(1);
    expect(existsSync(join(state, 'compose.previous.yml'))).toBe(false);
  });

  it('pasta de estado que é link simbólico: falha fechada', () => {
    const link = join(dir, 'link');
    spawnSync('ln', ['-s', state, link]);
    expect(guard(['prepare-state', app, link]).status).toBe(1);
  });

  it('sem Compose ao vivo: falha fechada', () => {
    rmSync(join(app, 'docker-compose.yml'));
    expect(guard(['prepare-state', app, state]).status).toBe(1);
  });

  it('volta anterior travada em superusuário: recusa o deploy', () => {
    write(join(state, 'rollback-travado'), 'x');
    const r = guard(['prepare-state', app, state]);
    expect(r.status).toBe(1);
    expect(out(r)).toContain('Eduardo');
  });

  it('com a marca, recusa Compose ao vivo que não usa finah_app (nunca guarda cópia ruim)', () => {
    write(join(state, 'fase0-aplicada'), 'x');
    write(join(app, 'docker-compose.yml'), COMPOSE_OLD);
    const r = guard(['prepare-state', app, state]);
    expect(r.status).toBe(1);
    expect(existsSync(join(state, 'compose.previous.yml'))).toBe(false);
  });

  it.each(MISTOS)('com a marca, recusa Compose ao vivo misto: %s', (_nome, yml) => {
    write(join(state, 'fase0-aplicada'), 'x');
    write(join(app, 'docker-compose.yml'), yml);
    expect(guard(['prepare-state', app, state]).status).toBe(1);
    expect(existsSync(join(state, 'compose.previous.yml'))).toBe(false);
  });

  it('publicação anterior sem deploy bom nem volta: recusa e não sobrescreve a cópia', () => {
    expect(guard(['prepare-state', app, state]).status).toBe(0);
    expect(guard(['start-publish', app, state]).status).toBe(0);
    write(join(app, 'docker-compose.yml'), COMPOSE_NEW + '# nunca subiu\n');
    const r = guard(['prepare-state', app, state]);
    expect(r.status).toBe(1);
    expect(out(r)).toContain('Eduardo');
    expect(read(join(state, 'compose.previous.yml'))).toBe(COMPOSE_NEW);
  });

  it('com a marca e Compose da fase 0 ao vivo: guarda', () => {
    write(join(state, 'fase0-aplicada'), 'x');
    expect(guard(['prepare-state', app, state]).status).toBe(0);
  });

  it('o Compose real deste repositório é reconhecido como fase 0 (app e worker com finah_app)', () => {
    write(join(app, 'docker-compose.yml'), read(join(REPO, 'docker-compose.yml')));
    write(join(app, '.env'), `${ENV_OK}POSTGRES_USER=finah\n`);
    const r = guard(['mark', app, state]);
    expect(r.status).toBe(0);
    noSecrets(out(r));
    expect(existsSync(join(state, 'fase0-aplicada'))).toBe(true);
  });
});

describe.skipIf(!hasDocker)('mark', () => {
  it('grava a marca quando app e worker entram como finah_app', () => {
    expect(guard(['mark', app, state]).status).toBe(0);
    expect(existsSync(join(state, 'fase0-aplicada'))).toBe(true);
  });

  it('não grava a marca com Compose antigo (superusuário)', () => {
    write(join(app, 'docker-compose.yml'), COMPOSE_OLD);
    expect(guard(['mark', app, state]).status).toBe(0);
    expect(existsSync(join(state, 'fase0-aplicada'))).toBe(false);
  });

  it.each(MISTOS)('não grava a marca com Compose misto: %s', (_nome, yml) => {
    write(join(app, 'docker-compose.yml'), yml);
    expect(guard(['mark', app, state]).status).toBe(0);
    expect(existsSync(join(state, 'fase0-aplicada'))).toBe(false);
  });

  it.each([
    ['fase 0', COMPOSE_NEW],
    ['antigo', COMPOSE_OLD],
  ])('deploy bom fecha a publicação em andamento (Compose %s)', (_nome, yml) => {
    write(join(app, 'docker-compose.yml'), yml);
    expect(guard(['start-publish', app, state]).status).toBe(0);
    expect(guard(['mark', app, state]).status).toBe(0);
    expect(existsSync(join(state, 'publicacao-pendente'))).toBe(false);
  });

  it('não regrava nem apaga a marca existente', () => {
    write(join(state, 'fase0-aplicada'), 'original');
    expect(guard(['mark', app, state]).status).toBe(0);
    expect(read(join(state, 'fase0-aplicada'))).toBe('original');
  });

  it('com a marca e Compose antigo no ar: vermelho, a marca fica e a publicação segue em andamento', () => {
    write(join(state, 'fase0-aplicada'), 'original');
    write(join(app, 'docker-compose.yml'), COMPOSE_OLD);
    expect(guard(['start-publish', app, state]).status).toBe(0);
    const r = guard(['mark', app, state]);
    expect(r.status).toBe(1);
    noSecrets(out(r));
    expect(read(join(state, 'fase0-aplicada'))).toBe('original');
    expect(existsSync(join(state, 'publicacao-pendente'))).toBe(true);
  });

  it('conferência que não roda: vermelho, sem marca e com a publicação em andamento', () => {
    expect(guard(['start-publish', app, state]).status).toBe(0);
    write(join(app, 'docker-compose.yml'), 'services: [quebrado\n');
    const r = guard(['mark', app, state]);
    expect(r.status).toBe(1);
    expect(out(r)).toContain('Não consegui conferir');
    expect(existsSync(join(state, 'fase0-aplicada'))).toBe(false);
    expect(existsSync(join(state, 'publicacao-pendente'))).toBe(true);
  });

  // Item 2: outras credenciais e URLs do banco em app e worker, além do DATABASE_URL.
  const comExtra = (linha: string) =>
    `services:\n  db:\n    image: postgres:16-alpine\n    environment:\n      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}\n` +
    `  app:\n${svc(APP_URL)}      ${linha}\n  worker:\n${svc(APP_URL)}`;

  it.each([
    ['segunda URL como superusuário', `CENTRAL_DATABASE_URL: ${OLD_URL}`],
    ['URL do provisioner', `PROVISIONER_DATABASE_URL: ${PROV_URL}`],
    ['URL com outro nome de variável', `OUTRO_BANCO: ${OLD_URL}`],
    ['segunda URL em outro formato', 'CENTRAL_DATABASE_URL: host=db user=finah dbname=finah'],
    ['?user= por cima do finah_app', `CENTRAL_DATABASE_URL: ${APP_URL}?user=finah`],
    ['senha do superusuário solta', 'QUALQUER: ${POSTGRES_PASSWORD}'],
    ['POSTGRES_PASSWORD', 'POSTGRES_PASSWORD: ${NAO_DEFINIDA:-x}'],
    ['PGUSER', 'PGUSER: finah'],
  ])('não grava a marca com %s no app', (_nome, linha) => {
    write(join(app, 'docker-compose.yml'), comExtra(linha));
    expect(guard(['mark', app, state]).status).toBe(0);
    expect(existsSync(join(state, 'fase0-aplicada'))).toBe(false);
  });

  it('aceita uma segunda URL do banco como finah_app', () => {
    write(join(app, 'docker-compose.yml'), comExtra(`CENTRAL_DATABASE_URL: ${APP_URL}_central`));
    expect(guard(['mark', app, state]).status).toBe(0);
    expect(existsSync(join(state, 'fase0-aplicada'))).toBe(true);
  });
});

describe.skipIf(!hasDocker)('rollback', () => {
  const guardada = (compose: string) => {
    write(join(app, 'docker-compose.yml'), compose);
    expect(guard(['prepare-state', app, state]).status).toBe(0);
    write(join(app, 'docker-compose.yml'), COMPOSE_NEW + '# versão nova do deploy\n');
  };
  const nothingChanged = () => {
    expect(read(join(app, 'docker-compose.yml'))).toBe(COMPOSE_NEW + '# versão nova do deploy\n');
    expect(calls()).not.toMatch(/^tag /m);
    expect(calls()).not.toMatch(/compose up/);
  };

  it('devolve imagem e Compose juntos e confere o hash (volta com Compose da fase 0)', () => {
    guardada(COMPOSE_NEW);
    const r = guard(['rollback', app, state]);
    expect(r.status).toBe(0);
    noSecrets(out(r));
    expect(read(join(app, 'docker-compose.yml'))).toBe(COMPOSE_NEW);
    expect(calls()).toContain('tag finah:previous finah:local');
    expect(calls()).toContain('compose up -d --no-build');
    expect(existsSync(join(state, 'rollback-travado'))).toBe(false);
  });

  it('1ª publicação (sem marca): devolve o Compose antigo, termina vermelho (3), registra e trava novas tentativas', () => {
    guardada(COMPOSE_OLD);
    const r = guard(['rollback', app, state]);
    expect(r.status).toBe(3);
    expect(out(r)).toContain('Eduardo');
    noSecrets(out(r));
    expect(read(join(app, 'docker-compose.yml'))).toBe(COMPOSE_OLD);
    expect(calls()).toContain('tag finah:previous finah:local');
    expect(existsSync(join(state, 'rollback-travado'))).toBe(true);
    expect(read(join(state, 'historico.log'))).toContain('volta-em-superusuario-travada');
    // e o deploy seguinte é recusado até o Eduardo liberar
    write(join(app, 'docker-compose.yml'), COMPOSE_NEW);
    expect(guard(['prepare-state', app, state]).status).toBe(1);
  });

  it.each([
    ['o up falha', 'up-fails', 3],
    ['o tag falha', 'tag-fails', 1],
  ])('1ª publicação: se %s, a trava já está gravada', (_nome, flag, status) => {
    guardada(COMPOSE_OLD);
    write(join(dir, flag), '');
    expect(guard(['rollback', app, state]).status).toBe(status);
    expect(existsSync(join(state, 'rollback-travado'))).toBe(true);
    write(join(app, 'docker-compose.yml'), COMPOSE_NEW);
    expect(guard(['prepare-state', app, state]).status).toBe(1);
  });

  it('cópia da fase 0: se o up falha, termina vermelho sem travar', () => {
    guardada(COMPOSE_NEW);
    write(join(dir, 'up-fails'), '');
    const r = guard(['rollback', app, state]);
    expect(r.status).toBe(1);
    expect(out(r)).toContain('não subiram');
    expect(existsSync(join(state, 'rollback-travado'))).toBe(false);
  });

  it('com a marca, recusa a cópia que devolveria o superusuário (2) e não mexe em nada', () => {
    guardada(COMPOSE_OLD);
    write(join(state, 'fase0-aplicada'), 'original');
    const r = guard(['rollback', app, state]);
    expect(r.status).toBe(2);
    noSecrets(out(r));
    nothingChanged();
    expect(read(join(state, 'fase0-aplicada'))).toBe('original');
    expect(existsSync(join(state, 'rollback-travado'))).toBe(false);
  });

  it('com a marca e cópia da fase 0: volta normal e a marca fica', () => {
    guardada(COMPOSE_NEW);
    write(join(state, 'fase0-aplicada'), 'original');
    expect(guard(['rollback', app, state]).status).toBe(0);
    expect(read(join(state, 'fase0-aplicada'))).toBe('original');
  });

  it('sem cópia guardada: falha fechada sem mexer em nada', () => {
    write(join(app, 'docker-compose.yml'), COMPOSE_NEW + '# versão nova do deploy\n');
    expect(guard(['rollback', app, state]).status).toBe(1);
    nothingChanged();
  });

  it('cópia que não bate com o hash: falha fechada sem mexer em nada', () => {
    guardada(COMPOSE_NEW);
    write(join(state, 'compose.previous.yml'), COMPOSE_OLD);
    expect(guard(['rollback', app, state]).status).toBe(1);
    nothingChanged();
  });

  it('hash adulterado: falha fechada sem mexer em nada', () => {
    guardada(COMPOSE_NEW);
    write(join(state, 'compose.previous.sha256'), `${'0'.repeat(64)}\n`);
    expect(guard(['rollback', app, state]).status).toBe(1);
    nothingChanged();
  });

  it.each(MISTOS)('com a marca, recusa cópia mista: %s', (_nome, yml) => {
    guardada(yml);
    write(join(state, 'fase0-aplicada'), 'x');
    expect(guard(['rollback', app, state]).status).toBe(2);
    nothingChanged();
  });

  it('volta boa fecha a publicação em andamento', () => {
    guardada(COMPOSE_NEW);
    guard(['start-publish', app, state]);
    expect(guard(['rollback', app, state]).status).toBe(0);
    expect(existsSync(join(state, 'publicacao-pendente'))).toBe(false);
  });

  it.each([
    ['o up falha', COMPOSE_NEW, 'up-fails'],
    ['a volta é recusada', COMPOSE_OLD, 'recusa'],
  ])('publicação segue em andamento se %s', (_nome, yml, flag) => {
    guardada(yml);
    guard(['start-publish', app, state]);
    write(join(dir, 'up-fails'), '');
    if (flag === 'recusa') write(join(state, 'fase0-aplicada'), 'x');
    expect(guard(['rollback', app, state]).status).not.toBe(0);
    expect(existsSync(join(state, 'publicacao-pendente'))).toBe(true);
  });

  it('sem imagem anterior: falha fechada, o Compose não volta sozinho', () => {
    guardada(COMPOSE_NEW);
    write(join(dir, 'no-previous'), '');
    expect(guard(['rollback', app, state]).status).toBe(1);
    nothingChanged();
  });

  it('pasta de estado ausente: falha fechada', () => {
    guardada(COMPOSE_NEW);
    rmSync(state, { recursive: true });
    expect(guard(['rollback', app, state]).status).toBe(1);
    nothingChanged();
  });

  it('não deixa arquivo temporário no diretório do app', () => {
    guardada(COMPOSE_NEW);
    guard(['rollback', app, state]);
    const left = spawnSync('bash', ['-c', `ls -a "${app}"`], { encoding: 'utf8' }).stdout;
    expect(left).not.toContain('.volta.');
  });
});

describe.skipIf(!hasDocker)('volta: mensagens, cópia e comando', () => {
  const guardada = (yml: string) => {
    write(join(app, 'docker-compose.yml'), yml);
    expect(guard(['prepare-state', app, state]).status).toBe(0);
  };

  it('tag falhou na 1ª publicação: a mensagem cita a trava já gravada', () => {
    guardada(COMPOSE_OLD);
    write(join(dir, 'tag-fails'), '');
    const r = guard(['rollback', app, state]);
    expect(out(r)).toContain('rollback-travado');
    expect(out(r)).not.toContain('Nada foi alterado');
  });

  it('tag falhou sem trava: nada foi alterado', () => {
    guardada(COMPOSE_NEW);
    write(join(dir, 'tag-fails'), '');
    expect(out(guard(['rollback', app, state]))).toContain('Nada foi alterado');
  });

  it('o hash guardado é o do original: cópia estragada é recusada na volta', () => {
    mkdirSync(join(dir, 'cp-ruim'));
    write(join(dir, 'cp-ruim', 'cp'), '#!/usr/bin/env bash\necho "# cortado" > "$2"\n');
    chmodSync(join(dir, 'cp-ruim', 'cp'), 0o755);
    expect(guard(['prepare-state', app, state], `${join(dir, 'cp-ruim')}:`).status).toBe(0);
    const r = guard(['rollback', app, state]);
    expect(r.status).toBe(1);
    expect(out(r)).toContain('não bate com o hash');
    expect(calls()).not.toMatch(/^tag /m);
  });

  it('a volta sobe com --remove-orphans, sem -v, e o GUIA usa o mesmo comando', () => {
    guardada(COMPOSE_NEW);
    expect(guard(['rollback', app, state]).status).toBe(0);
    expect(calls().match(/^compose up.*$/gm)).toEqual(['compose up -d --no-build --remove-orphans']);
    expect(read(join(REPO, 'docs/GUIA.md'))).toContain('docker compose up -d --no-build --remove-orphans &&');
  });
});

const hasDaemon = hasDocker && spawnSync(REAL_DOCKER, ['info'], { timeout: 20_000 }).status === 0;

describe.skipIf(!hasDaemon)('comando da volta no Docker de verdade', () => {
  it('tira o serviço que só existe na versão nova e mantém o caddy do perfil vps', () => {
    // O comando vem do próprio script: se ele mudar, o teste muda junto.
    const up = read(SCRIPT).match(/docker (compose up -d --no-build[^<)]*?) <\/dev\/null/)?.[1];
    expect(up).toBeDefined();
    const project = `finah-guard-${process.pid}`;
    const service = (name: string, extra = '') =>
      `  ${name}:\n    image: alpine:3\n    command: [sleep, '300']\n    init: true\n    stop_grace_period: 1s\n${extra}`;
    const base = `services:\n${service('app')}${service('caddy', '    profiles: [vps]\n')}`;
    const file = join(dir, 'volta.yml');
    const docker = (args: string[]) => spawnSync(REAL_DOCKER, args, { encoding: 'utf8', timeout: 90_000 });
    const compose = (...args: string[]) => {
      const r = docker(['compose', '-p', project, '-f', file, ...args]);
      expect(r.status, r.stderr).toBe(0);
    };
    try {
      write(file, base + service('novo'));
      compose('--profile', 'vps', 'up', '-d');
      write(file, base);
      compose(...up!.split(' ').slice(1));
      const running = docker([
        'ps',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--format',
        '{{.Label "com.docker.compose.service"}}',
      ]).stdout;
      expect(running.trim().split('\n').sort()).toEqual(['app', 'caddy']);
    } finally {
      docker(['compose', '-p', project, '-f', file, '--profile', 'vps', 'down', '-v', '--remove-orphans']);
    }
  }, 240_000);
});

describe('deploy.yml', () => {
  it('manda o Compose a publicar antes de conferir as senhas', () => {
    const yml = readFileSync(join(REPO, '.github/workflows/deploy.yml'), 'utf8');
    const envia = yml.indexOf(`ssh vps "cat > '$STATE_DIR/compose.next.yml'" < docker-compose.yml`);
    const confere = yml.indexOf("check-passwords '$APP_DIR' '$STATE_DIR'");
    expect(envia).toBeGreaterThan(-1);
    expect(confere).toBeGreaterThan(envia);
  });

  it('o aviso de migração sai antes do ssh da volta', () => {
    const yml = readFileSync(join(REPO, '.github/workflows/deploy.yml'), 'utf8');
    const aviso = yml.indexOf('As migrações do banco só andam para frente');
    expect(aviso).toBeGreaterThan(-1);
    expect(yml.indexOf("rollback '$APP_DIR' '$STATE_DIR'")).toBeGreaterThan(aviso);
  });

  const yml = readFileSync(join(REPO, '.github/workflows/deploy.yml'), 'utf8');
  const at = (needle: string) => {
    const i = yml.indexOf(needle);
    expect(i, needle).toBeGreaterThan(-1);
    return i;
  };

  it('ordem: ramo → senhas → cópia → backup → imagem → em andamento → envio → publica → volta → marca', () => {
    const order = [
      'name: Confere que o ramo traz o roles.mjs',
      'name: Confere senhas dos papéis no .env',
      'name: Guarda o Compose atual',
      'name: Backup do banco antes de mexer',
      'name: Guarda a imagem atual',
      'name: Marca publicação em andamento',
      'name: Envia o código',
      'name: Build e restart',
      'name: Volta para a versão anterior se algo falhou',
      'name: Grava a marca da fase 0',
    ].map(at);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('a volta exige imagem e cópia do Compose guardadas e o envio iniciado', () => {
    const cond = yml.split('\n').find((l) => l.trim().startsWith('if: failure()')) ?? '';
    expect(cond).toContain("steps.imagem.outputs.guardada == 'sim'");
    expect(cond).toContain("steps.compose.outcome == 'success'");
    expect(cond).toContain("steps.envia.outcome != 'skipped'");
  });

  it('a cópia do Compose não vai para artefato e o rsync não alcança a pasta de estado', () => {
    expect(yml).not.toMatch(/upload-artifact|actions\/cache/);
    expect(yml).toMatch(/STATE_DIR: \$\{\{ vars\.DEPLOY_STATE_DIR \|\| '\/var\/lib\/finah-deploy' \}\}/);
    expect(yml).not.toMatch(/STATE_DIR:\s*\/opt\/finah/);
  });

  it('a marca só é gravada com tudo verde (passo sem `if` depois da volta)', () => {
    const marca = yml.slice(at('name: Grava a marca da fase 0'));
    expect(marca).not.toMatch(/^\s+if:/m);
    expect(yml.slice(0, at('name: Grava a marca da fase 0'))).toContain('failure()');
  });

  it('não volta só a imagem: a volta passa pelo script', () => {
    expect(yml).not.toContain('docker tag finah:previous finah:local');
    expect(yml).toContain("rollback '$APP_DIR' '$STATE_DIR'");
  });
});
