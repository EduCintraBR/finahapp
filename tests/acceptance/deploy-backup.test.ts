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
  ssh: '[ "$1" = vps ] || exit 99\nexec bash -c "$2"',
  rsync: 'echo rsync >> "$T/calls"; exit "${RSYNC_EXIT:-0}"',
  curl: 'case "$*" in *http_code*) printf "%s" "${HTTP_CODE:-200}";; *) echo Finah;; esac',
  sleep: 'exit 0',
  docker: `
echo "docker $*" >> "$T/calls"
case "$*" in
  "compose exec -T backup backup.sh") exec sh "$T/backup.sh" ;;
  "image inspect finah:"*) [ -f "$T/images/\${3#finah:}" ] ;;
  "tag finah:"*) [ -z "\${TAG_FAILS:-}" ] && cp "$T/images/\${2#finah:}" "$T/images/\${3#finah:}" ;;
  "compose up -d --build"*) [ -z "\${BUILD_FAILS:-}" ] && echo nova > "$T/images/local" && echo nova > "$T/running" ;;
  "compose up -d --no-build") cp "$T/images/local" "$T/running" ;;
  "compose ps"*) echo "app running healthy" ;;
  *) echo "docker: não esperado: $*" >&2; exit 98 ;;
esac`,
  pg_dump:
    '[ -z "${DUMP_FAILS:-}" ] || exit 1\nfor a; do case "$a" in --file=*) echo dump > "${a#--file=}";; esac; done',
  pg_restore: '[ -z "${VALIDATION_FAILS:-}" ]',
  // o retrato do ensaio (EDU-38) usa psql: aqui ele falha, e o backup tem que sair igual
  psql: 'echo "psql $*" >> "$T/calls"; exit 2',
  age: '[ -z "${AGE_FAILS:-}" ] || exit 1\nwhile [ "$1" != --output ]; do shift; done; echo cifrado > "$2"',
  rclone: 'echo rclone >> "$T/calls"; exit "${RCLONE_EXIT:-0}"',
};

let T: string;
const read = (f: string) => (existsSync(join(T, f)) ? readFileSync(join(T, f), 'utf8').trim() : null);

// Valores fictícios montados em memória para não disparar falso positivo em scanner de segredos.
const FAKE_ROLE_VALS = {
  pg: ['teste', 'super', 'valor'].join('-'),
  app: ['teste', 'app', 'valor'].join('-'),
  prov: ['teste', 'prov', 'valor'].join('-'),
};
const formatEnvFile = (entries: Record<string, string>) =>
  `${Object.entries(entries)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')}\n`;

beforeEach(() => {
  T = mkdtempSync(join(tmpdir(), 'finah-deploy-'));
  for (const d of ['bin', 'images', 'app', 'backups', 'status']) mkdirSync(join(T, d));
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(T, 'bin', name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(T, 'bin', name), 0o755);
  }
  const script = readFileSync('docker/backup/backup.sh', 'utf8');
  expect(script).toContain('\nDIR=/backups\n');
  writeFileSync(join(T, 'backup.sh'), script.replace('\nDIR=/backups\n', `\nDIR=${T}/backups\n`));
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
          HEALTH_URL: 'https://finah.example.com/api/health',
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: `${T}/summary`,
          BACKUP_STATUS_FILE: `${T}/status/backup-status.json`,
          RCLONE_REMOTE: 'teste:backups',
          BACKUP_AGE_RECIPIENT: 'age1teste',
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

  it.each([
    ['guardar a imagem atual', { TAG_FAILS: '1' }, false],
    ['enviar o código', { RSYNC_EXIT: '12' }, true],
  ])('falha ao %s: para sem recriar os containers', (_, env, sentCode) => {
    const r = deploy(env);
    expect(r).toMatchObject({ ok: false, rolledBack: false, running: 'atual', sentCode });
    expect(read('calls')).not.toContain('compose up');
  });

  it('sem imagem atual para guardar, uma falha não traz de volta uma imagem antiga', () => {
    rmSync(join(T, 'images/local'));
    expect(deploy({ HTTP_CODE: '502' })).toMatchObject({ ok: false, rolledBack: false, previous: 'antiga' });
  });

  it.each([
    ['sem arquivo .env', null, '.env'],
    [
      'sem FINAH_APP_DB_PASSWORD',
      { FINAH_PROVISIONER_DB_PASSWORD: FAKE_ROLE_VALS.prov },
      'FINAH_APP_DB_PASSWORD',
    ],
    [
      'com FINAH_APP_DB_PASSWORD vazia',
      { FINAH_APP_DB_PASSWORD: '', FINAH_PROVISIONER_DB_PASSWORD: FAKE_ROLE_VALS.prov },
      'FINAH_APP_DB_PASSWORD',
    ],
    [
      'sem FINAH_PROVISIONER_DB_PASSWORD',
      { FINAH_APP_DB_PASSWORD: FAKE_ROLE_VALS.app },
      'FINAH_PROVISIONER_DB_PASSWORD',
    ],
    [
      'com FINAH_PROVISIONER_DB_PASSWORD vazia',
      { FINAH_APP_DB_PASSWORD: FAKE_ROLE_VALS.app, FINAH_PROVISIONER_DB_PASSWORD: '' },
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
      expect(body).toContain('postgres://finah_app:${FINAH_APP_DB_PASSWORD}@');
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
