/**
 * Publicação em produção (deploy.yml) e backup.sh, com comandos falsos: roda os passos de verdade do workflow, na
 * ordem, com ssh, docker, rsync, curl, pg_dump, age e rclone trocados por stubs numa pasta temporária. Nada sai da
 * máquina. Confere quando o deploy segue, quando para e quando volta para a imagem anterior.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type Step = { name: string; id?: string; if?: string; run: string };

/** Os passos com `run` do job `deploy` (o arquivo tem um formato fixo: 6 espaços no "- name", 8 nos campos). */
function deploySteps(): Step[] {
  const job = readFileSync('.github/workflows/deploy.yml', 'utf8').split(/^ {2}deploy:$/m)[1]!;
  return job
    .split(/^ {6}- /m)
    .slice(1)
    .flatMap((block) => {
      const field = (k: string) => block.match(new RegExp(`^(?: {8})?${k}: (.+)$`, 'm'))?.[1];
      const name = field('name');
      const inline = field('run');
      if (!name || !inline) return [];
      const run = inline === '|' ? block.split(/^ {8}run: \|\n/m)[1]!.replace(/^ {10}/gm, '') : inline;
      const [id, cond] = [field('id'), field('if')];
      return [{ name, run, ...(id ? { id } : {}), ...(cond ? { if: cond } : {}) }];
    });
}

const STUBS: Record<string, string> = {
  // o "servidor" é a própria pasta temporária
  ssh: '[ "$1" = vps ] || exit 99\necho ssh >> "$T/ssh-calls"\nexec bash -c "$2"',
  // o envio do código troca o Compose ao vivo pelo da versão nova, se o teste preparou um
  rsync:
    'echo rsync >> "$T/calls"\n[ ! -f "$T/new-compose.yml" ] || cp "$T/new-compose.yml" "$APP_DIR/docker-compose.yml"\nexit "${RSYNC_EXIT:-0}"',
  curl: 'case "$*" in *http_code*) printf "%s" "${HTTP_CODE:-200}";; *) echo Finah;; esac',
  sleep: 'exit 0',
  docker: `
case "$*" in
  # renderização do Compose (conferência do deploy-guard, sem log): usuário do banco conforme o arquivo -f e
  # senhas conforme o --env-file
  *" config --format json"*)
    for a; do [ "$prev" = -f ] && f="$a"; [ "$prev" = --env-file ] && e="$a"; prev="$a"; done
    if grep -q 'finah_app:' "$f"; then u=finah_app; else u=finah; fi
    v() { grep "^$1=" "$e" | cut -d= -f2-; }
    printf '{"services":{"app":{"environment":{"DATABASE_URL":"postgres://%s:x@db/f"}},"worker":{"environment":{"DATABASE_URL":"postgres://%s:x@db/f"}},"db":{"environment":{"POSTGRES_PASSWORD":"%s"}},"migrate":{"environment":{"FINAH_APP_DB_PASSWORD":"%s","FINAH_PROVISIONER_DB_PASSWORD":"%s"}}}}' "$u" "$u" "$(v POSTGRES_PASSWORD)" "$(v FINAH_APP_DB_PASSWORD)" "$(v FINAH_PROVISIONER_DB_PASSWORD)"
    exit 0 ;;
esac
echo "docker $*" >> "$T/calls"
case "$*" in
  "image inspect -f "*) echo sha256:atual ;;
  # o registro do contêiner vira um arquivo: o teste não escreve no processo 1 da máquina
  "compose exec -T backup sh -c "*) exec sh -c "\${7//\\/proc\\/1\\/fd\\/1/$T/registro}" ;;
  "image inspect finah:"*) [ -f "$T/images/\${3#finah:}" ] ;;
  "tag finah:"*) [ -z "\${TAG_FAILS:-}" ] && cp "$T/images/\${2#finah:}" "$T/images/\${3#finah:}" ;;
  "compose build") [ -z "\${BUILD_FAILS:-}" ] && echo nova > "$T/images/local" ;;
  "compose up -d --no-build --no-recreate --no-deps --wait --wait-timeout 180 db") ;;
  "compose run --rm --no-deps -T migrate") echo saida-do-migrate; [ -z "\${MIGRATE_FAILS:-}" ] ;;
  "compose config --services") printf '%s\\n' db migrate app worker backup ;;
  "compose up -d --no-build --no-deps --remove-orphans db app worker backup") cp "$T/images/local" "$T/running" ;;
  "compose ps"*) echo "app running healthy" ;;
  *) echo "docker: não esperado: $*" >&2; exit 98 ;;
esac`,
  'backup.sh': 'exec sh "$T/backup.sh"',
  pg_dump:
    '[ -z "${DUMP_FAILS:-}" ] || exit 1\nfor a; do case "$a" in --file=*) echo dump > "${a#--file=}";; esac; done',
  pg_restore: '[ -z "${VALIDATION_FAILS:-}" ]',
  // o retrato do ensaio (EDU-38) usa psql: aqui ele falha, e o backup tem que sair igual;
  // a conferência do catálogo de bancos (EDU-88) responde 0 (sem banco central neste cenário).
  psql: `echo "psql $*" >> "$T/calls"
case "$*" in
  *"pg_database where datname"*) echo 0; exit 0 ;;
  *) exit 2 ;;
esac`,
  age: '[ -z "${AGE_FAILS:-}" ] || exit 1\nwhile [ "$1" != --output ]; do shift; done; echo cifrado > "$2"',
  rclone: 'echo rclone >> "$T/calls"; exit "${RCLONE_EXIT:-0}"',
};

let T: string;
const read = (f: string) => (existsSync(join(T, f)) ? readFileSync(join(T, f), 'utf8').trim() : null);

// Valores fictícios montados em memória para não disparar falso positivo em scanner de segredos.
const FAKE_ROLE_VALS = {
  pg: ['Super', 'x'.repeat(30)].join(''),
  app: ['App', 'y'.repeat(30)].join(''),
  prov: ['Prov', 'z'.repeat(30)].join(''),
};
const formatEnvFile = (entries: Record<string, string>) =>
  `${Object.entries(entries)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')}\n`;

const composeOf = (user: string, pass: string) =>
  `services:\n  app:\n    environment:\n      DATABASE_URL: postgres://${user}:\${${pass}}@db/f\n  worker:\n    environment:\n      DATABASE_URL: postgres://${user}:\${${pass}}@db/f\n`;
const COMPOSE_FASE0 = composeOf('finah_app', 'FINAH_APP_DB_PASSWORD');
const COMPOSE_ANTIGO = composeOf('finah', 'POSTGRES_PASSWORD');

beforeEach(() => {
  T = mkdtempSync(join(tmpdir(), 'finah-deploy-'));
  for (const d of ['bin', 'images', 'app', 'backups', 'status']) mkdirSync(join(T, d));
  // pasta de estado do deploy (fora de app/, só do usuário, modo 700) e o Compose que está no ar
  mkdirSync(join(T, 'state'), { mode: 0o700 });
  chmodSync(join(T, 'state'), 0o700);
  writeFileSync(join(T, 'app/docker-compose.yml'), COMPOSE_FASE0);
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(T, 'bin', name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(T, 'bin', name), 0o755);
  }
  const script = readFileSync('docker/backup/backup.sh', 'utf8');
  expect(script).toContain('\nDIR=/backups\n');
  writeFileSync(join(T, 'backup.sh'), script.replace('\nDIR=/backups\n', `\nDIR=${T}/backups\n`));
  writeFileSync(join(T, 'banco-novo.sh'), readFileSync('docker/backup/banco-novo.sh', 'utf8'));
  // produção roda a "atual"; finah:previous ainda é a de um deploy mais antigo
  writeFileSync(join(T, 'images/local'), 'atual\n');
  writeFileSync(join(T, 'running'), 'atual\n');
  writeFileSync(join(T, 'images/previous'), 'antiga\n');
  writeFileSync(
    join(T, 'app/.env'),
    formatEnvFile({
      POSTGRES_PASSWORD: FAKE_ROLE_VALS.pg,
      FINAH_APP_DB_PASSWORD: FAKE_ROLE_VALS.app,
      FINAH_PROVISIONER_DB_PASSWORD: FAKE_ROLE_VALS.prov,
    }),
  );
});
afterEach(() => rmSync(T, { recursive: true, force: true }));

const MAIN_SHA = 'a1'.repeat(20);
/** Instante em Brasília no dia fixo dos testes, e o mesmo instante em segundos (o AGORA_S). */
const at = (time: string, day = '2026-12-23') => `${day}T${time}-03:00`;
const clock = (time: string, day?: string) => String(Date.parse(at(time, day)) / 1000);

/** Roda o job como o Actions: `bash -e`, passos pulados depois de uma falha e `if:` com failure() e steps.*. */
function deploy(env: Record<string, string> = {}) {
  let failed = false;
  let log = '';
  const steps: Record<string, { outcome: string; outputs: Record<string, string> }> = {};
  const ran: string[] = [];
  const value = (ref: string) => {
    const [, id, kind, key] = ref.match(/^steps\.(\w+)\.(outcome|outputs)(?:\.(\w+))?$/) ?? [];
    if (!id) throw new Error(`if: referência não suportada: ${ref}`);
    if (!steps[id]) throw new Error(`if: passo sem id ou ainda não visto: ${id}`);
    return kind === 'outcome' ? steps[id].outcome : (steps[id].outputs[key!] ?? '');
  };
  const holds = (cond: string) =>
    cond.split(' && ').every((c) => {
      if (c === 'failure()') return failed;
      const [, ref, op, text] = c.match(/^(\S+) (==|!=) '([^']*)'$/) ?? [];
      if (!ref) throw new Error(`if: condição não suportada: ${c}`);
      return (value(ref) === text) === (op === '==');
    });

  for (const step of deploySteps().filter((s) => s.name !== 'SSH')) {
    const runs = step.if ? holds(step.if) : !failed;
    let outcome = 'skipped';
    const output = join(T, 'output');
    writeFileSync(output, '');
    if (runs) {
      const r = spawnSync('bash', ['-e', '-c', step.run], {
        encoding: 'utf8',
        env: {
          NODE_ENV: 'test',
          PATH: `${T}/bin:${process.env.PATH}`,
          HOME: T,
          T,
          APP_DIR: `${T}/app`,
          STATE_DIR: `${T}/state`,
          HEALTH_URL: 'https://finah.example.com/api/health',
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: `${T}/summary`,
          BACKUP_STATUS_FILE: `${T}/status/backup-status.json`,
          RCLONE_REMOTE: 'teste:backups',
          BACKUP_AGE_RECIPIENT: 'age1teste',
          // o `env:` do passo no YAML não passa por aqui: publicação por push, na janela, com relógio fixo
          TENTATIVA: '1',
          REF: 'refs/heads/main',
          SHA: MAIN_SHA,
          EVENTO: 'push',
          COMMIT_EM: at('14:00:00'),
          AGORA_S: clock('15:00:00'),
          ...env,
        },
      });
      log += r.stdout + r.stderr;
      outcome = r.status === 0 ? 'success' : 'failure';
      if (r.status !== 0) failed = true;
      ran.push(step.name);
    }
    if (step.id) {
      const outputs = readFileSync(output, 'utf8').trim().split('\n').filter(Boolean);
      steps[step.id] = {
        outcome,
        outputs: Object.fromEntries(outputs.map((l) => l.split('=') as [string, string])),
      };
    }
  }
  return {
    ok: !failed,
    log,
    rolledBack: ran.some((n) => n.startsWith('Volta para a versão anterior')),
    running: read('running'),
    compose: read('app/docker-compose.yml'),
    previous: read('images/previous'),
    sentCode: (read('calls') ?? '').includes('rsync'),
    status: JSON.parse(read('status/backup-status.json') ?? 'null') as Record<string, unknown> | null,
  };
}

describe('deploy de produção e backup', () => {
  it('tudo certo: publica, guarda a atual e não avisa nada', () => {
    const r = deploy();
    expect(r).toMatchObject({ ok: true, rolledBack: false, running: 'nova', previous: 'atual' });
    expect(r.status).toMatchObject({ status: 'ok', offsite: 'ok' });
    expect(r.log).not.toContain('::warning');
    expect(read('summary')).toBeNull();
  });

  // 3 é um código do próprio rclone (pasta não encontrada); qualquer erro dele tem o mesmo tratamento
  it.each(['1', '3', '7'])('só o envio da cópia externa falha (rclone %s): publica com aviso', (code) => {
    const r = deploy({ RCLONE_EXIT: code });
    expect(r).toMatchObject({ ok: true, rolledBack: false, running: 'nova', previous: 'atual' });
    expect(r.log).toContain('::warning');
    expect(read('summary')).toContain('cópia externa');
    // a monitoria continua vendo a falha, e as duas cópias locais existem
    expect(r.status).toMatchObject({ status: 'error', offsite: 'error', last_ok: null });
    expect(readdirSync(join(T, 'backups/daily'))).toEqual([expect.stringMatching(/\.dump$/)]);
    expect(readdirSync(join(T, 'backups/offsite/daily'))).toEqual([expect.stringMatching(/\.dump\.age$/)]);
  });

  it.each([
    ['o dump', { DUMP_FAILS: '1' }],
    ['a validação do dump', { VALIDATION_FAILS: '1' }],
    ['a cifra', { AGE_FAILS: '1' }],
    ['a configuração (sem chave de cifra)', { BACKUP_AGE_RECIPIENT: '' }],
  ])('falha %s: para antes de mexer na produção', (_, env) => {
    const r = deploy(env);
    expect(r).toMatchObject({
      ok: false,
      rolledBack: false,
      running: 'atual',
      previous: 'antiga',
      sentCode: false,
    });
    expect(r.status).toMatchObject({ status: 'error' });
    expect(read('calls')).not.toContain('rclone');
  });

  it('falha depois da troca: volta para a versão que estava no ar', () => {
    const r = deploy({ HTTP_CODE: '502' });
    expect(r).toMatchObject({ ok: false, rolledBack: true, running: 'atual', previous: 'atual' });
  });

  it('falha depois da troca, com a cópia externa também falhando: volta do mesmo jeito', () => {
    const r = deploy({ HTTP_CODE: '502', RCLONE_EXIT: '1' });
    expect(r).toMatchObject({ ok: false, rolledBack: true, running: 'atual' });
  });

  it('build falha: continua na versão que estava no ar', () => {
    expect(deploy({ BUILD_FAILS: '1' })).toMatchObject({ ok: false, rolledBack: true, running: 'atual' });
  });

  it('migrate falha: a versão nova não entra e nenhum serviço é recriado, nem na volta', () => {
    const r = deploy({ MIGRATE_FAILS: '1' });
    expect(r).toMatchObject({ ok: false, rolledBack: true, running: 'atual', previous: 'atual' });
    expect(read('calls')).not.toContain('remove-orphans');
    expect(read('state/troca-iniciada')).toBeNull();
    expect(r.log).toContain('banco não atualizado');
    // a saída do migrate fica no servidor, nunca no log público
    expect(r.log).not.toContain('saida-do-migrate');
    expect(read('finah-migrate.log')).toBe('saida-do-migrate');
  });

  it('falha ao guardar a imagem atual: para sem recriar os containers', () => {
    const r = deploy({ TAG_FAILS: '1' });
    expect(r).toMatchObject({ ok: false, rolledBack: false, running: 'atual', sentCode: false });
    expect(read('calls')).not.toContain('compose up');
  });

  it('falha ao enviar o código (rsync pela metade): devolve o Compose guardado, sem recriar os containers', () => {
    writeFileSync(join(T, 'new-compose.yml'), `${COMPOSE_FASE0}# metade do envio\n`);
    const r = deploy({ RSYNC_EXIT: '12' });
    expect(r).toMatchObject({ ok: false, rolledBack: true, running: 'atual', sentCode: true });
    expect(r.compose).toBe(COMPOSE_FASE0.trim());
    expect(read('calls')).not.toContain('compose up');
  });

  it('sem imagem atual para guardar: para antes de enviar o código e não traz de volta uma imagem antiga', () => {
    rmSync(join(T, 'images/local'));
    expect(deploy()).toMatchObject({
      ok: false,
      rolledBack: false,
      running: 'atual',
      previous: 'antiga',
      sentCode: false,
    });
  });

  it.each([
    ['sem arquivo .env', null, '.env'],
    [
      'sem FINAH_APP_DB_PASSWORD',
      { POSTGRES_PASSWORD: FAKE_ROLE_VALS.pg, FINAH_PROVISIONER_DB_PASSWORD: FAKE_ROLE_VALS.prov },
      'FINAH_APP_DB_PASSWORD',
    ],
    [
      'com FINAH_APP_DB_PASSWORD vazia',
      {
        POSTGRES_PASSWORD: FAKE_ROLE_VALS.pg,
        FINAH_APP_DB_PASSWORD: '',
        FINAH_PROVISIONER_DB_PASSWORD: FAKE_ROLE_VALS.prov,
      },
      'FINAH_APP_DB_PASSWORD',
    ],
    [
      'sem FINAH_PROVISIONER_DB_PASSWORD',
      { POSTGRES_PASSWORD: FAKE_ROLE_VALS.pg, FINAH_APP_DB_PASSWORD: FAKE_ROLE_VALS.app },
      'FINAH_PROVISIONER_DB_PASSWORD',
    ],
    [
      'com FINAH_PROVISIONER_DB_PASSWORD vazia',
      {
        POSTGRES_PASSWORD: FAKE_ROLE_VALS.pg,
        FINAH_APP_DB_PASSWORD: FAKE_ROLE_VALS.app,
        FINAH_PROVISIONER_DB_PASSWORD: '',
      },
      'FINAH_PROVISIONER_DB_PASSWORD',
    ],
  ])(
    'trava da fase 0 (%s): para antes do backup e nunca imprime senhas',
    (_, envEntries, expectedMissing) => {
      if (envEntries === null) rmSync(join(T, 'app/.env'));
      else writeFileSync(join(T, 'app/.env'), formatEnvFile(envEntries));

      const r = deploy();
      expect(r).toMatchObject({
        ok: false,
        rolledBack: false,
        running: 'atual',
        previous: 'antiga',
        sentCode: false,
      });
      expect(read('calls')).toBeNull();
      expect(r.log).toContain(expectedMissing);
      expect(r.log).not.toContain(FAKE_ROLE_VALS.app);
      expect(r.log).not.toContain(FAKE_ROLE_VALS.prov);
    },
  );

  describe('trava de senhas, cópia do Compose, marca e volta completa (EDU-114)', () => {
    const stateFile = (f: string) => read(`state/${f}`);

    it('deploy bom: guarda a cópia do Compose com hash e grava a marca da fase 0', () => {
      writeFileSync(join(T, 'new-compose.yml'), COMPOSE_FASE0 + '# nova\n');
      const r = deploy();
      expect(r).toMatchObject({ ok: true, rolledBack: false, running: 'nova' });
      expect(stateFile('compose.previous.yml')).toBe(COMPOSE_FASE0.trim());
      expect(stateFile('compose.previous.sha256')).toMatch(/^[0-9a-f]{64}$/);
      expect(stateFile('fase0-aplicada')).toMatch(/^\d{4}-/);
      expect(r.log).not.toContain(FAKE_ROLE_VALS.app);
    });

    it('1ª publicação que falha: devolve o Compose antigo, termina vermelha, registra e trava', () => {
      writeFileSync(join(T, 'app/docker-compose.yml'), COMPOSE_ANTIGO);
      writeFileSync(join(T, 'new-compose.yml'), COMPOSE_FASE0);
      const r = deploy({ HTTP_CODE: '502' });
      expect(r).toMatchObject({ ok: false, rolledBack: true, running: 'atual' });
      expect(r.compose).toBe(COMPOSE_ANTIGO.trim());
      expect(r.log).toContain('Eduardo');
      expect(stateFile('rollback-travado')).not.toBeNull();
      expect(stateFile('fase0-aplicada')).toBeNull();
      // o deploy seguinte é recusado antes do backup
      rmSync(join(T, 'calls'), { force: true });
      writeFileSync(join(T, 'app/docker-compose.yml'), COMPOSE_FASE0);
      expect(deploy()).toMatchObject({ ok: false, sentCode: false, running: 'atual' });
      expect(read('calls')).toBeNull();
    });

    it('com a marca, falha na publicação: Compose e imagem anteriores voltam juntos', () => {
      writeFileSync(join(T, 'state/fase0-aplicada'), '2026-12-16T00:00:00Z\n');
      writeFileSync(join(T, 'new-compose.yml'), COMPOSE_FASE0 + '# nova\n');
      const r = deploy({ HTTP_CODE: '502' });
      expect(r).toMatchObject({ ok: false, rolledBack: true, running: 'atual' });
      expect(r.compose).toBe(COMPOSE_FASE0.trim());
      expect(stateFile('fase0-aplicada')).toBe('2026-12-16T00:00:00Z');
    });

    it('com a marca e Compose ao vivo com superusuário: recusa o deploy antes do backup', () => {
      writeFileSync(join(T, 'state/fase0-aplicada'), 'marca\n');
      writeFileSync(join(T, 'app/docker-compose.yml'), COMPOSE_ANTIGO);
      writeFileSync(join(T, 'new-compose.yml'), COMPOSE_FASE0);
      const r = deploy();
      expect(r).toMatchObject({ ok: false, rolledBack: false, sentCode: false, running: 'atual' });
      expect(read('calls')).toBeNull();
    });

    it('pasta de estado ausente: para antes do backup, sem enviar código', () => {
      rmSync(join(T, 'state'), { recursive: true });
      const r = deploy();
      expect(r).toMatchObject({ ok: false, rolledBack: false, running: 'atual', sentCode: false });
      expect(read('calls')).toBeNull();
    });

    it.each([
      ['senha do app curta', { FINAH_APP_DB_PASSWORD: 'curta1' }],
      ['senha do provisioner com símbolo', { FINAH_PROVISIONER_DB_PASSWORD: `${FAKE_ROLE_VALS.prov}-x` }],
      ['senha do app igual à do provisioner', { FINAH_APP_DB_PASSWORD: FAKE_ROLE_VALS.prov }],
      ['senha do app igual à do superusuário', { FINAH_APP_DB_PASSWORD: FAKE_ROLE_VALS.pg }],
    ])('%s: para antes do backup e nunca imprime senhas', (_, override) => {
      writeFileSync(
        join(T, 'app/.env'),
        formatEnvFile({
          POSTGRES_PASSWORD: FAKE_ROLE_VALS.pg,
          FINAH_APP_DB_PASSWORD: FAKE_ROLE_VALS.app,
          FINAH_PROVISIONER_DB_PASSWORD: FAKE_ROLE_VALS.prov,
          ...override,
        }),
      );
      const r = deploy();
      expect(r).toMatchObject({ ok: false, rolledBack: false, sentCode: false, running: 'atual' });
      expect(read('calls')).toBeNull();
      for (const v of Object.values(FAKE_ROLE_VALS)) expect(r.log).not.toContain(v);
    });
  });
});

describe('janela de publicação e tentativa única (EDU-232)', () => {
  const now = (time: string) => ({ AGORA_S: clock(time), COMMIT_EM: at(time) });
  const manual = { EVENTO: 'workflow_dispatch', COMMIT_EM: '', SHA_DIGITADO: MAIN_SHA };

  const refused = (env: Record<string, string>, message: string) => {
    const r = deploy(env);
    expect(r.log).toContain(`::error::Publicação recusada: ${message}`);
    expect(r).toMatchObject({ ok: false, rolledBack: false, running: 'atual', previous: 'antiga' });
    // nenhum ssh, docker ou rsync, e a pasta de estado continua vazia
    expect(read('calls')).toBeNull();
    expect(read('ssh-calls')).toBeNull();
    expect(readdirSync(join(T, 'state'))).toEqual([]);
  };

  it.each([
    ['push às 21h14', now('21:14:59')],
    ['push às 03h30', now('03:30:00')],
    ['commit com exatamente 4 horas', { COMMIT_EM: at('11:00:00') }],
    ['commit 5 minutos à frente', { COMMIT_EM: at('15:05:00') }],
    ['data em UTC', { COMMIT_EM: '2026-12-23T17:00:00Z' }],
    ['disparo manual de dia', manual],
    ['urgência com o relógio real', { ...manual, AGORA_S: '', URGENCIA: 'true' }],
    ['disparo manual à noite com urgência', { ...manual, ...now('23:00:00'), URGENCIA: 'true' }],
  ] as [string, Record<string, string>][])('publica: %s', (_, env) => {
    expect(deploy(env)).toMatchObject({ ok: true, running: 'nova' });
  });

  const OUT_OF_HOURS = 'fora do horário (21h15 a 03h30, Brasília)';
  const TOO_OLD = 'data do commit fora do limite (4 horas)';
  it.each([
    ['push às 21h15', now('21:15:00'), OUT_OF_HOURS],
    ['push à meia-noite', now('00:00:00'), OUT_OF_HOURS],
    ['push às 03h29', now('03:29:59'), OUT_OF_HOURS],
    ['urgência não vale para push', { ...now('23:00:00'), URGENCIA: 'true' }, OUT_OF_HOURS],
    ['disparo manual à noite sem urgência', { ...manual, ...now('23:00:00') }, OUT_OF_HOURS],
    ['noite, urgência desmarcada', { ...manual, ...now('23:00:00'), URGENCIA: 'false' }, OUT_OF_HOURS],
    ['sem tentativa', { TENTATIVA: '' }, 'run repetida'],
    ['SHA longo', { ...manual, SHA: 'a1'.repeat(21), SHA_DIGITADO: 'a1'.repeat(21) }, 'SHA inválido'],
    ['segunda tentativa', { TENTATIVA: '2' }, 'run repetida'],
    ['segunda tentativa com urgência', { ...manual, TENTATIVA: '2', URGENCIA: 'true' }, 'run repetida'],
    ['outro ramo', { REF: 'refs/heads/dev' }, 'ramo diferente da main'],
    ['SHA curto', { SHA: 'a1a1a1a' }, 'SHA inválido'],
    ['outro evento', { EVENTO: 'schedule' }, 'evento desconhecido'],
    ['disparo sem SHA', { ...manual, SHA_DIGITADO: '' }, 'SHA digitado diferente'],
    ['disparo com outro SHA', { ...manual, SHA_DIGITADO: 'b2'.repeat(20) }, 'SHA digitado diferente'],
    ['commit com 4 horas e 1 segundo', { COMMIT_EM: at('10:59:59') }, TOO_OLD],
    ['commit do dia anterior', { COMMIT_EM: at('15:00:00', '2026-12-22') }, TOO_OLD],
    ['commit mais de 5 minutos à frente', { COMMIT_EM: at('15:05:01') }, TOO_OLD],
    ['sem data do commit', { COMMIT_EM: '' }, 'data do commit inválida'],
    ['data que não é data', { COMMIT_EM: 'now' }, 'data do commit inválida'],
    ['data impossível', { COMMIT_EM: at('15:00:00', '2026-13-45') }, 'data do commit inválida'],
    ['relógio com 9 dígitos', { AGORA_S: '179808840' }, 'relógio inválido'],
    ['relógio com 11 dígitos', { AGORA_S: '17980884000' }, 'relógio inválido'],
  ] as [string, Record<string, string>, string][])('recusa: %s', (_, env, message) => refused(env, message));

  it.each([
    ['AGORA_S', 'relógio inválido'],
    ['COMMIT_EM', 'data do commit inválida'],
    ['SHA_DIGITADO', 'SHA digitado diferente'],
  ])('%s com comando dentro não é executado', (name, message) => {
    // `PATH[...]`: índice de variável que existe, o `set -u` não para o bash antes de o comando rodar
    const payload = '1+PATH[$(touch "$T/executou")]';
    refused({ ...(name === 'SHA_DIGITADO' ? manual : {}), [name]: payload }, message);
    expect(read('executou')).toBeNull();
  });

  it('a conferência é o primeiro passo depois do checkout, com os valores do GitHub só no env', () => {
    const job = readFileSync('.github/workflows/deploy.yml', 'utf8').split(/^ {2}deploy:$/m)[1]!;
    const step = job.split(/^ {4}steps:$/m)[1]!.split(/^ {6}- /m)[2]!;
    expect(step).toMatch(/^name: Confere horário e tentativa\n/);
    expect(step).toMatch(/^ {8}run: bash scripts\/deploy-guard\.sh check-window$/m);
    expect(step).not.toMatch(/^ {8}(if|continue-on-error):/m);
    for (const line of [
      'TENTATIVA: ${{ github.run_attempt }}',
      'REF: ${{ github.ref }}',
      'SHA: ${{ github.sha }}',
      'EVENTO: ${{ github.event_name }}',
      'COMMIT_EM: ${{ github.event.head_commit.timestamp }}',
      'SHA_DIGITADO: ${{ inputs.sha }}',
      'URGENCIA: ${{ inputs.urgencia }}',
    ]) {
      expect(step).toContain(`          ${line}\n`);
    }
    // o relógio de teste nunca vem do workflow
    const yml = readFileSync('.github/workflows/deploy.yml', 'utf8');
    expect(yml).not.toContain('AGORA_S');
    expect(yml).toMatch(/ sha:\n(?: {8}.*\n)*? {8}required: true\n/);
    expect(yml).toMatch(/ urgencia:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: false\n/);
  });
});

describe('data do commit na dev, só informa (EDU-232)', () => {
  const guard = (command: string, env: Record<string, string>) =>
    spawnSync('bash', ['scripts/deploy-guard.sh', command], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  // o comando novo usa o relógio real: as datas aceitas e recusadas saem de "um minuto atrás"
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19);
  const agora = Date.now() - 60_000;
  const utc = `${iso(agora)}Z`;
  const brasilia = `${iso(agora - 3 * 3_600_000)}-03:00`;

  it.each([
    ['UTC (Z)', utc],
    ['Brasília (-03:00)', brasilia],
  ])('aceita data em %s e mostra o valor recebido', (_, value) => {
    const r = guard('check-commit-date', { COMMIT_EM: value });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`Data recebida: ${value}\nData do commit aceita.\n`);
  });

  it.each([
    ['vazia', '', 'inválida'],
    ['texto', 'ontem', 'inválida'],
    ['com milésimos', utc.replace('Z', '.000Z'), 'inválida'],
    ['em segundos', String(Math.floor(agora / 1000)), 'inválida'],
    ['velha', '2020-01-01T00:00:00-03:00', 'fora do limite (4 horas)'],
    ['futura', `${iso(agora + 3_600_000)}Z`, 'fora do limite (4 horas)'],
    ['com quebra de linha', `${utc}\n::add-mask::x`, 'inválida'],
  ])('recusa data %s', (_, value, motivo) => {
    const r = guard('check-commit-date', { COMMIT_EM: value });
    expect(r.status).toBe(1);
    // o valor sai numa linha só: não vira comando do Actions
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Data recebida: /);
    expect(lines[1]).toBe(`::error::Data recusada: data do commit ${motivo}.`);
  });

  const OK = 'Horário e tentativa conferidos.';
  const INVALID = '::error::Publicação recusada: data do commit inválida.';
  const OLD = '::error::Publicação recusada: data do commit fora do limite (4 horas).';
  it.each([
    ['2026-12-23T14:00:00-03:00', OK],
    ['2026-12-23T17:00:00Z', OK],
    ['2026-12-23T11:00:00-03:00', OK],
    ['2026-12-23T10:59:59-03:00', OLD],
    ['2026-12-23T15:05:00-03:00', OK],
    ['2026-12-23T15:05:01-03:00', OLD],
    ['2026-12-23T14:00:00.000-03:00', INVALID],
    ['2026-13-45T14:00:00Z', INVALID],
    ['', INVALID],
  ])('a trava usa a mesma regra: "%s"', (value, expected) => {
    const env = { TENTATIVA: '1', REF: 'refs/heads/main', SHA: MAIN_SHA, EVENTO: 'push' };
    const r = guard('check-window', { ...env, AGORA_S: clock('15:00:00'), COMMIT_EM: value });
    expect(r.stdout).toBe(`${expected}\n`);
  });

  // Este arquivo não roda em PR: um erro nele só apareceria parando o Deploy dev. Sem leitor de YAML no projeto,
  // o bloco é conferido linha a linha (menos o SHA do checkout, que muda nas atualizações).
  it('o job da dev é exatamente o informativo, ninguém depende dele e lê a data como a produção', () => {
    const dev = readFileSync('.github/workflows/deploy-dev.yml', 'utf8');
    const job = dev.slice(dev.indexOf('\n  data-commit:\n') + 1, dev.indexOf('\n  deploy:\n'));
    expect(job.replace(/checkout@[0-9a-f]{40} # v[\d.]+/, 'checkout@SHA')).toBe(
      [
        '  data-commit:',
        '    # Só informa: a data que o GitHub manda no push passa na regra da publicação? (docs/GUIA.md, "Janela de publicação")',
        '    name: Data do commit (só informa)',
        "    if: github.event_name == 'push'",
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 5',
        '    continue-on-error: true',
        '    steps:',
        '      - uses: actions/checkout@SHA',
        '        with:',
        '          persist-credentials: false',
        '      - env:',
        '          COMMIT_EM: ${{ github.event.head_commit.timestamp }}',
        '        run: bash scripts/deploy-guard.sh check-commit-date',
        '',
      ].join('\n'),
    );
    // o nome do job só aparece na própria declaração: nenhum `needs` aponta para ele
    expect(dev.match(/data-commit/g)).toHaveLength(1);
    expect(readFileSync('.github/workflows/deploy.yml', 'utf8')).toContain(
      'COMMIT_EM: ${{ github.event.head_commit.timestamp }}',
    );
  });
});

describe('contrato de menor privilégio no Compose e worker (EDU-77)', () => {
  const compose = readFileSync('docker-compose.yml', 'utf8');
  const section = (name: string) => {
    const start = compose.indexOf(`\n  ${name}:\n`);
    expect(start, `seção ${name} não encontrada no docker-compose.yml`).toBeGreaterThan(-1);
    const rest = compose.slice(start + `\n  ${name}:\n`.length);
    const end = rest.search(/\n(?:  [a-z]+:|networks:|volumes:)/);
    const raw = end === -1 ? rest : rest.slice(0, end);
    return raw.replace(/^\s*#.*$/gm, '');
  };

  it('app e worker usam finah_app e não herdam .env nem senhas privilegiadas', () => {
    expect(compose).not.toContain('env_file:');
    for (const svc of ['app', 'worker']) {
      const body = section(svc);
      expect(body).toContain('DATABASE_URL: postgres://finah_app:${FINAH_APP_DB_PASSWORD}@');
      expect(body).toContain(
        'CENTRAL_DATABASE_URL: postgres://finah_app:${FINAH_APP_DB_PASSWORD}@db:5432/finah_central',
      );
      expect(body).not.toContain('POSTGRES_PASSWORD');
      expect(body).not.toContain('FINAH_PROVISIONER_DB_PASSWORD');
    }
  });

  it('migrate roda roles -> migrate -> roles com compatibilidade para imagem anterior sem dist/roles.mjs', () => {
    const body = section('migrate');
    expect(body).toContain('postgres://finah_provisioner:${FINAH_PROVISIONER_DB_PASSWORD}@');
    expect(body).toContain('FINAH_APP_DB_PASSWORD: ${FINAH_APP_DB_PASSWORD:?}');
    expect(body).toContain('FINAH_PROVISIONER_DB_PASSWORD: ${FINAH_PROVISIONER_DB_PASSWORD:?}');
    expect(body).toContain('if [ -f dist/roles.mjs ]');
    const firstRoles = body.indexOf('node dist/roles.mjs');
    const migrateCall = body.indexOf('node dist/migrate.mjs');
    const secondRoles = body.lastIndexOf('node dist/roles.mjs');
    expect(firstRoles).toBeGreaterThan(-1);
    expect(migrateCall).toBeGreaterThan(firstRoles);
    expect(secondRoles).toBeGreaterThan(migrateCall);
  });

  it('migrate prepara o central antes da Família, cada passo só com a credencial dele (EDU-80, EDU-210)', () => {
    const body = section('migrate');
    expect(body).toContain('if [ -f dist/central.mjs ]');
    const lines = body.split('\n');
    const stepLine = (step: string) => {
      const found = lines.filter((l) => l.includes(`node dist/central.mjs ${step}`));
      expect(found).toHaveLength(1);
      return found[0]!;
    };
    const prepare = stepLine('prepare');
    const migrateStep = stepLine('migrate');
    const grants = stepLine('grants');
    for (const superLine of [prepare, grants]) {
      expect(superLine).toContain('DATABASE_URL="$$ADMIN_DATABASE_URL"');
      expect(superLine).toMatch(/unset [^;]*PROVISIONER_DATABASE_URL/);
    }
    expect(migrateStep).toContain('DATABASE_URL="$$PROVISIONER_DATABASE_URL"');
    expect(migrateStep).toMatch(/unset [^;]*ADMIN_DATABASE_URL/);
    for (const line of [prepare, migrateStep, grants]) {
      expect(line).toMatch(/unset [^;]*FINAH_APP_DB_PASSWORD/);
      expect(line).toMatch(/unset [^;]*FINAH_PROVISIONER_DB_PASSWORD/);
    }
    // Recusa do `central migrate` (cópia das contas pendente) tem que parar tudo antes de drizzle/ na Família.
    const firstRoles = body.indexOf('node dist/roles.mjs');
    const familyMigrate = body.indexOf('node dist/migrate.mjs');
    expect(body.indexOf(prepare)).toBeGreaterThan(firstRoles);
    expect(body.indexOf(migrateStep)).toBeGreaterThan(body.indexOf(prepare));
    expect(body.indexOf(grants)).toBeGreaterThan(body.indexOf(migrateStep));
    expect(familyMigrate).toBeGreaterThan(body.indexOf(grants));
  });

  it('a imagem leva drizzle-central/ e o build gera dist/central.mjs e dist/backfill-central.mjs', () => {
    expect(readFileSync('Dockerfile', 'utf8')).toContain('/app/drizzle-central ./drizzle-central');
    const buildScripts = readFileSync('scripts/build-scripts.mjs', 'utf8');
    expect(buildScripts).toContain("central: 'src/db/central-setup.ts'");
    expect(buildScripts).toContain("'backfill-central': 'src/db/backfill-central.ts'");
  });

  it('backfill (EDU-81) fica em perfil próprio fora do migrate, sem POSTGRES_PASSWORD nem AUTH_SECRET', () => {
    const migrateBody = section('migrate');
    expect(migrateBody).not.toContain('backfill-central');

    const body = section('backfill');
    expect(body).toContain('profiles: [backfill]');
    expect(body).toContain("restart: 'no'");
    expect(body).toContain('command: []');
    expect(body).toContain('APP_DATABASE_URL: postgres://finah_app:${FINAH_APP_DB_PASSWORD}@');
    expect(body).toContain(
      'PROVISIONER_DATABASE_URL: postgres://finah_provisioner:${FINAH_PROVISIONER_DB_PASSWORD}@',
    );
    expect(body).not.toContain('POSTGRES_PASSWORD');
    expect(body).not.toContain('AUTH_SECRET');

    const lines = body.split('\n');
    const stepLine = (arg: string) => {
      const found = lines.filter((l) => l.includes(`node dist/backfill-central.mjs ${arg}`));
      expect(found).toHaveLength(1);
      return found[0]!;
    };
    const household = stepLine('household');
    const accounts = stepLine('accounts');
    const conferir = stepLine('--conferir');
    expect(household).toContain('DATABASE_URL="$$PROVISIONER_DATABASE_URL"');
    expect(household).toMatch(/unset [^;]*APP_DATABASE_URL/);
    expect(accounts).toContain('DATABASE_URL="$$APP_DATABASE_URL"');
    expect(accounts).toMatch(/unset [^;]*PROVISIONER_DATABASE_URL/);
    expect(conferir).toContain('DATABASE_URL="$$APP_DATABASE_URL"');
    expect(conferir).toMatch(/unset [^;]*PROVISIONER_DATABASE_URL/);
  });

  describe('entrada do serviço backfill com --titular (EDU-148)', () => {
    /** Roda o `entrypoint` de verdade com `sh`, trocando só o `node` por um que anota argumentos e credencial. */
    const run = (...args: string[]) => {
      const script = section('backfill')
        .split(/^ {6}- \|\n/m)[1]!
        .split(/^ {6}- --$/m)[0]!
        .replace(/^ {8}/gm, '')
        .replaceAll('$$', '$');
      const dir = mkdtempSync(join(tmpdir(), 'finah-backfill-'));
      try {
        const log = join(dir, 'calls');
        writeFileSync(
          join(dir, 'node'),
          `#!/bin/sh\n{ printf '%s|' "$DATABASE_URL" "\${APP_DATABASE_URL-}" "\${PROVISIONER_DATABASE_URL-}"; printf '[%s]' "$@"; echo; } >> "${log}"\n`,
        );
        chmodSync(join(dir, 'node'), 0o755);
        const r = spawnSync('sh', ['-ec', script, '--', ...args], {
          cwd: dir,
          encoding: 'utf8',
          env: {
            NODE_ENV: 'test',
            PATH: `${dir}:${process.env.PATH}`,
            APP_DATABASE_URL: 'url-app',
            PROVISIONER_DATABASE_URL: 'url-prov',
          },
        });
        const calls = existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [];
        return { status: r.status, out: r.stdout + r.stderr, calls, files: readdirSync(dir).sort() };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const household = 'url-prov|||[dist/backfill-central.mjs][household]';
    const accounts = 'url-app|||[dist/backfill-central.mjs][accounts]';
    const conferir = 'url-app|||[dist/backfill-central.mjs][--conferir]';

    it('sem argumento e só com --conferir: como antes', () => {
      expect(run()).toMatchObject({ status: 0, calls: [household, accounts] });
      expect(run('--conferir')).toMatchObject({ status: 0, calls: [conferir] });
    });

    it('--titular vai para accounts e --conferir, nunca para household', () => {
      const email = 'Bia@Exemplo.test';
      expect(run('--titular', email)).toMatchObject({
        status: 0,
        out: '',
        calls: [household, `${accounts}[--titular][${email}]`],
      });
      expect(run('--conferir', '--titular', email)).toMatchObject({
        status: 0,
        out: '',
        calls: [`${conferir}[--titular][${email}]`],
      });
    });

    it('o valor chega inteiro, sem o shell interpretar espaço, curinga nem comando', () => {
      const value = 'a b*;touch x;$(touch y)`touch z`"\'@exemplo.test';
      for (const prefix of [[], ['--conferir']]) {
        const r = run(...prefix, '--titular', value);
        expect(r.status).toBe(0);
        expect(r.calls.at(-1)).toMatch(/\[--titular\]/);
        expect(r.calls.at(-1)!.endsWith(`[${value}]`)).toBe(true);
        expect(r.files).toEqual(['calls', 'node']);
      }
    });

    it.each([
      [['--titular']],
      [['--titular', '']],
      [['--titular', ' ']],
      [['--titular', '--conferir']],
      [['--titular', 'bia@exemplo.test', '--conferir']],
      [['--titular', 'bia@exemplo.test', 'ana@exemplo.test']],
      [['--titular=bia@exemplo.test']],
      [['bia@exemplo.test']],
      [['--conferir', 'bia@exemplo.test']],
      [['--conferir', '--titular']],
      [['--conferir', '--titular', '']],
      [['household', '--titular', 'bia@exemplo.test']],
    ])('uso errado %j: sai com 64, não roda passo nenhum e não repete o e-mail', (args) => {
      const r = run(...args);
      expect(r.status).toBe(64);
      expect(r.calls).toEqual([]);
      expect(r.out).toBe('[backfill] uso: backfill [--conferir] [--titular <e-mail do titular>]\n');
    });
  });

  it('worker inicializa PgBoss com createSchema: false', () => {
    const workerSrc = readFileSync('src/worker/index.ts', 'utf8');
    expect(workerSrc).toMatch(/new PgBoss\(\{[^}]*createSchema:\s*false[^}]*\}\)/);
  });
});

describe('backup.sh e as sobras', () => {
  const backup = (env: Record<string, string>) =>
    spawnSync('sh', [join(T, 'backup.sh')], {
      encoding: 'utf8',
      env: { NODE_ENV: 'test', PATH: `${T}/bin:${process.env.PATH}`, T, ...env },
    });

  it.each([
    ['finah', true],
    ['finah_ensaio', false],
  ])('com o banco em uso "%s", apaga sobra de ensaio: %s', (db, drops) => {
    expect(backup({ PGDATABASE: db }).status).toBe(0);
    expect(read('calls')?.includes('drop database')).toBe(drops);
  });

  it('apaga só os .partial com mais de um dia', () => {
    const dir = join(T, 'backups/daily');
    mkdirSync(dir, { recursive: true });
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    for (const name of [
      'finah-velho.retrato.partial',
      'finah-velho.dump.partial',
      'finah-novo.dump.partial',
    ]) {
      writeFileSync(join(dir, name), 'x');
      if (name.includes('velho')) utimesSync(join(dir, name), old, old);
    }
    expect(backup({ PGDATABASE: 'finah' }).status).toBe(0);
    expect(readdirSync(dir).filter((f) => f.endsWith('.partial'))).toEqual(['finah-novo.dump.partial']);
  });
});
