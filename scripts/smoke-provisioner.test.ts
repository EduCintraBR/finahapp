/**
 * Testes do scripts/smoke-provisioner.sh (EDU-87, opção B): credenciais mínimas, UID/GID próprio,
 * isolamento de /ops-status, criação por consulta pós-2FA, isolamento C3/G4 (+ mutação do REVOKE),
 * recusa de db_name proibido, repetição via provision_retries e limpeza, com `docker` simulado.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, 'smoke-provisioner.sh');
const COMPOSE_SMOKE = join(import.meta.dirname, 'compose-smoke.sh');

const DOCKER_STUB = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = __dirname;
const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'cfg.json'), 'utf8'));
const stateFile = path.join(dir, 'state.json');
const st = fs.existsSync(stateFile)
  ? JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  : {
      seq: 0,
      db1: '',
      dbRetry: '',
      hh1: '',
      hhBad: '',
      acct1: '',
      acctSem2fa: '',
      acctBad: '',
      badFailed: false,
      retryDone: false,
      cleaned: false,
      grants: {},
    };
const save = () => fs.writeFileSync(stateFile, JSON.stringify(st));
const out = (s) => process.stdout.write(s + '\\n');
const die = (msg = '', code = 1) => {
  save();
  if (msg) process.stderr.write(msg + '\\n');
  process.exit(code);
};
const argv = process.argv.slice(2);
const all = argv.join(' ');
fs.appendFileSync(path.join(dir, 'calls.log'), all + '\\n');

if (argv[0] !== 'compose') die('comando inesperado');
const sub = argv[1];
const rest = argv.slice(2);

if (sub === 'ps') {
  if (rest.includes('provisioner')) out(cfg.noProvisioner ? '' : 'cid-provisioner');
  save();
  process.exit(0);
}

if (sub !== 'exec') die('subcomando inesperado: ' + sub);

// Parseia opções de exec (-T, -e VAR=VAL) até o nome do serviço.
let i = 0;
const envVars = {};
while (i < rest.length) {
  if (rest[i] === '-T') {
    i += 1;
  } else if (rest[i] === '-e') {
    const kv = rest[i + 1];
    const eq = kv.indexOf('=');
    envVars[kv.slice(0, eq)] = kv.slice(eq + 1);
    i += 2;
  } else break;
}
const svc = rest[i];
const cmd = rest.slice(i + 1);
const cmdStr = cmd.join(' ');

if (svc === 'provisioner' && cmd[0] === 'env') {
  const lines = [
    'CENTRAL_DATABASE_URL=postgres://finah_provisioner:senha-prov@db:5432/finah_central',
    'PROVISIONER_STATUS_FILE=/ops-status/provisioner/provisioner-status.json',
  ];
  if (cfg.leakEnv) lines.push(cfg.leakEnv);
  out(lines.join('\\n'));
} else if (svc === 'provisioner' && cmdStr.includes('CENTRAL_DATABASE_URL')) {
  out(cfg.noCentralUrl ? '' : 'postgres://finah_provisioner:senha-prov@db:5432/finah_central');
} else if (svc === 'provisioner' && cmdStr.includes('rclone')) {
  process.exit(cfg.provHasRclone ? 0 : 1);
} else if (svc === 'provisioner' && cmdStr.includes('id -u')) {
  out(cfg.provUid || '1002:1002');
} else if (svc === 'worker' && cmdStr.includes('id -u')) {
  out(cfg.workerUid || '1001:1001');
} else if (svc === 'backup' && cmd[0] === 'stat') {
  out(cfg.dirMeta || '1002:1002 755');
} else if (cmdStr.includes('touch /ops-status/')) {
  const target = cmdStr.match(/touch (\\/ops-status[^'\\s]*)/)[1];
  const key = svc + ':' + target;
  process.exit(cfg.allowWrite === key ? 0 : 1);
} else if (svc === 'app' && cmdStr.includes('test -r /ops-status/provisioner/provisioner-status.json')) {
  process.exit(cfg.noStatusFile ? 1 : 0);
} else if (svc === 'backup' && envVars.CHECK_DB_URL) {
  const sql = cmdStr;
  if (sql.includes('pg_roles where rolname = current_user')) {
    out(cfg.provRole || 'finah_provisioner|finah_central|false');
  } else if (sql.includes('from public.users where id =')) {
    out(cfg.noTitularSeed ? '0' : '1');
  } else if (sql.includes('from public.categories')) {
    out(cfg.noCategories ? '0' : '12');
  } else if (sql.includes('create table _smoke_prov_proibido')) {
    process.exit(cfg.appCanDdl ? 0 : 1);
  } else if (sql.includes('update audit_log')) {
    process.exit(cfg.appCanUpdateAudit ? 0 : 1);
  } else die('CHECK_DB_URL inesperado: ' + sql);
} else if (svc === 'backup' && cmd[0] === 'psql') {
  const dbIdx = cmd.indexOf('-d');
  const db = cmd[dbIdx + 1];
  const cIdx = cmd.indexOf('-c');
  const sql = cmd[cIdx + 1];

  if (db === 'finah_central') {
    if (sql.includes('insert into public.accounts') && sql.includes('smoke-sem2fa-')) {
      st.acctSem2fa = '00000000-0000-4000-8000-000000000001';
      out(st.acctSem2fa);
    } else if (sql.includes('insert into public.accounts') && sql.includes('smoke-prov-')) {
      st.acct1 = '00000000-0000-4000-8000-000000000002';
      st.hh1 = '00000000-0000-4000-8000-000000000102';
      st.db1 = cfg.badDbName || 'hh_a1b2c3d4e5f6';
      out(st.acct1);
    } else if (sql.includes('insert into public.accounts') && sql.includes('smoke-bad-')) {
      st.acctBad = '00000000-0000-4000-8000-000000000003';
      out(st.acctBad);
    } else if (sql.includes('insert into public.invites')) {
      st.seq += 1;
      out('00000000-0000-4000-8000-00000000020' + st.seq);
    } else if (sql.includes('insert into public.households') && sql.includes('finah_smoke_proibido')) {
      st.hhBad = '00000000-0000-4000-8000-000000000103';
      st.badFailed = !cfg.badNotMarkedFailed;
      out(st.hhBad);
    } else if (sql.includes('insert into public.memberships')) {
      // noop
    } else if (sql.includes('select h.id ||')) {
      if (cfg.neverActivates) out('');
      else out(st.hh1 + '|' + st.db1 + '|active|0013_fase1');
    } else if (sql.includes('from public.memberships where account_id =') && sql.includes(st.acctSem2fa)) {
      out(cfg.sem2faGotMembership ? '1' : '0');
    } else if (sql.includes('provision_failed_at::text') && sql.includes(st.hhBad) && !sql.includes('status ||')) {
      out(st.badFailed ? '2026-12-20 04:00:00+00' : '');
    } else if (sql.includes('select status from public.households')) {
      out(cfg.badBecameActive ? 'active' : 'provisioning');
    } else if (sql.includes('update public.households set db_name =')) {
      const m = sql.match(/db_name = '([^']+)'/);
      st.dbRetry = m[1];
    } else if (sql.includes('insert into public.provision_retries')) {
      st.retryDone = !cfg.retryFails;
      if (st.retryDone) st.badFailed = false;
    } else if (sql.includes("select status || '|' || coalesce(provision_failed_at::text")) {
      out(st.retryDone ? 'active|' : 'provisioning|2026-12-20 04:00:00+00');
    } else if (sql.includes('delete from public.provision_retries')) {
      st.cleaned = true;
      st.badFailed = false;
    } else die('SQL central inesperado: ' + sql);
  } else if (db === 'postgres') {
    if (sql.includes('has_database_privilege')) {
      const m = sql.match(/'([^']+)', 'CONNECT'/);
      const target = m[1];
      const aberto =
        Boolean(st.grants[target]?.public || st.grants[target]?.finah_admin) ||
        cfg.openDb === target ||
        (cfg.openAnyHh && target.startsWith('hh_'));
      const ignora = cfg.ignoreRevokeMutation;
      out(ignora ? 'f' : aberto ? 't' : 'f');
    } else if (sql.startsWith('grant connect on database')) {
      const m = sql.match(/"([^"]+)" to (\\w+)/);
      st.grants[m[1]] = st.grants[m[1]] || {};
      st.grants[m[1]][m[2]] = true;
    } else if (sql.startsWith('revoke all on database')) {
      const m = sql.match(/"([^"]+)" from (\\w+)/);
      st.grants[m[1]] = st.grants[m[1]] || {};
      st.grants[m[1]][m[2]] = false;
    } else if (sql.includes("datname = 'finah_smoke_proibido'")) {
      out(cfg.badDbCreated ? '1' : '0');
    } else if (sql.includes('drop database if exists')) {
      // noop
    } else if (sql.includes('where datname in')) {
      out(cfg.leftoverDb ? '1' : '0');
    } else die('SQL postgres inesperado: ' + sql);
  }
} else {
  die('exec inesperado: ' + svc + ' ' + cmdStr);
}

save();
`;

let T: string;
let BIN: string;

beforeEach(() => {
  T = mkdtempSync(join(tmpdir(), 'finah-smoke-prov-'));
  BIN = join(T, 'bin');
  mkdirSync(BIN);
  writeFileSync(join(BIN, 'docker'), DOCKER_STUB);
  chmodSync(join(BIN, 'docker'), 0o755);
});

afterEach(() => {
  rmSync(T, { recursive: true, force: true });
});

function run(cfg: Record<string, unknown> = {}) {
  writeFileSync(join(BIN, 'cfg.json'), JSON.stringify(cfg));
  const runner = `
    set -euo pipefail
    PG_PASS="senha-super-ficticia"
    APP_DB_PASS="senha-app-ficticia"
    PROV_DB_PASS="senha-prov-ficticia"
    OPS_HEALTH_TOKEN="0123456789abcdef0123456789abcdef"
    PROVISIONER_WAIT_TRIES=2
    PROVISIONER_WAIT_SLEEP=0
    step() { printf 'STEP: %s\\n' "$*"; }
    fail() { printf 'FAIL: %s\\n' "$*" >&2; exit 1; }
    ops_health() {
      node -e '
        const fs = require("node:fs");
        const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const st = fs.existsSync(process.argv[2]) ? JSON.parse(fs.readFileSync(process.argv[2], "utf8")) : {};
        if (cfg.opsNeverOk) {
          process.stdout.write("503 {\\"ok\\":false,\\"provisioner\\":{\\"ok\\":false,\\"status\\":\\"missing\\"}}");
        } else if (st.badFailed && !cfg.opsIgnoresFailed) {
          process.stdout.write("503 {\\"ok\\":false,\\"provisioner\\":{\\"ok\\":false,\\"status\\":\\"failed\\"}}");
        } else if (st.cleaned && cfg.opsStaysFailedAfterClean) {
          process.stdout.write("503 {\\"ok\\":false,\\"provisioner\\":{\\"ok\\":false,\\"status\\":\\"failed\\"}}");
        } else {
          process.stdout.write("200 {\\"ok\\":true,\\"provisioner\\":{\\"ok\\":true,\\"status\\":\\"ok\\"}}");
        }
      ' "${join(BIN, 'cfg.json')}" "${join(BIN, 'state.json')}"
    }
    . "${SCRIPT}"
    smoke_provisioner
  `;
  const res = spawnSync('bash', ['-c', runner], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${BIN}:${process.env.PATH ?? ''}` },
  });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

describe('scripts/smoke-provisioner.sh (EDU-87, opção B)', () => {
  it('compose-smoke.sh carrega e invoca smoke_provisioner', () => {
    const src = readFileSync(COMPOSE_SMOKE, 'utf8');
    expect(src).toContain('smoke-provisioner.sh');
    expect(src).toContain('smoke_provisioner');
  });

  it('passa o caminho completo com dados fictícios (isolamento, ativação, C3/G4, recusa, repetição e limpeza)', () => {
    const r = run();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('✓ provisioner 1002:1002');
    expect(r.out).toContain(
      'ativação pós-2FA, isolamento C3/G4 (+ mutação REVOKE), recusa finah_*, repetição e limpeza',
    );
  });

  it.each([
    ['provisioner ausente', { noProvisioner: true }, 'container provisioner não encontrado'],
    ['POSTGRES_PASSWORD vazado', { leakEnv: 'POSTGRES_PASSWORD=x' }, 'não deveria ter POSTGRES_PASSWORD'],
    ['AUTH_SECRET vazado', { leakEnv: 'AUTH_SECRET=x' }, 'não deveria ter AUTH_SECRET'],
    [
      'FINAH_APP_DB_PASSWORD vazado',
      { leakEnv: 'FINAH_APP_DB_PASSWORD=x' },
      'não deveria ter FINAH_APP_DB_PASSWORD',
    ],
    [
      'FINAH_ADMIN_DB_PASSWORD vazado',
      { leakEnv: 'FINAH_ADMIN_DB_PASSWORD=x' },
      'não deveria ter FINAH_ADMIN_DB_PASSWORD',
    ],
    ['valor de PG_PASS vazado', { leakEnv: 'OUTRA=senha-super-ficticia' }, 'senha do superusuário'],
    ['valor de APP_DB_PASS vazado', { leakEnv: 'OUTRA=senha-app-ficticia' }, 'senha de finah_app'],
    ['sem CENTRAL_DATABASE_URL', { noCentralUrl: true }, 'provisioner sem CENTRAL_DATABASE_URL'],
    ['papel errado/superusuário', { provRole: 'finah|finah_central|true' }, 'conectou no central como'],
    ['rclone presente no provisioner', { provHasRclone: true }, 'não deveria ter rclone'],
    ['UID igual ao worker (1001:1001)', { provUid: '1001:1001' }, 'deveria rodar como 1002:1002'],
    ['worker com mesmo UID do provisioner', { workerUid: '1002:1002' }, 'não pode compartilhar UID:GID'],
    [
      'permissão errada em /ops-status/provisioner',
      { dirMeta: '1001:1001 777' },
      'deveria ser 1002:1002 755',
    ],
    [
      'app grava em /ops-status/provisioner',
      { allowWrite: 'app:/ops-status/provisioner/x' },
      'app não deveria gravar',
    ],
    [
      'worker grava em /ops-status/provisioner',
      { allowWrite: 'worker:/ops-status/provisioner/x' },
      'worker não deveria gravar',
    ],
    [
      'provisioner grava na raiz de /ops-status',
      { allowWrite: 'provisioner:/ops-status/x' },
      'raiz de /ops-status',
    ],
    [
      'provisioner grava em /ops-status/worker',
      { allowWrite: 'provisioner:/ops-status/worker/x' },
      '/ops-status/worker',
    ],
    [
      'provisioner grava em /ops-status/backup',
      { allowWrite: 'provisioner:/ops-status/backup/x' },
      '/ops-status/backup',
    ],
    ['/api/health/ops sem provisioner ok', { opsNeverOk: true }, 'sinal de vida do provisioner'],
    ['arquivo de status ilegível pelo app', { noStatusFile: true }, 'sinal de vida do provisioner'],
    ['Família não ativada', { neverActivates: true }, 'não ativou a Família fictícia'],
    ['db_name fora do padrão hh_', { badDbName: 'finah_errado' }, 'fora do padrão hh_'],
    ['conta sem 2FA recebeu Família', { sem2faGotMembership: true }, 'conta sem 2FA recebeu vínculo'],
    [
      'banco novo aberto (sem REVOKE)',
      { openDb: 'hh_a1b2c3d4e5f6' },
      'ficou aberto para PUBLIC ou finah_admin',
    ],
    ['mutação C3 não pega CONNECT de PUBLIC', { ignoreRevokeMutation: true }, 'aceitou CONNECT de PUBLIC'],
    ['titular ausente no banco novo', { noTitularSeed: true }, 'titular não foi semeado'],
    ['categorias padrão ausentes', { noCategories: true }, 'categorias padrão ausentes'],
    ['finah_app roda CREATE TABLE', { appCanDdl: true }, 'CREATE TABLE'],
    ['finah_app roda UPDATE em audit_log', { appCanUpdateAudit: true }, 'UPDATE em audit_log'],
    ['db_name proibido não marcou falha', { badNotMarkedFailed: true }, 'não marcou falha'],
    ['banco proibido foi criado', { badDbCreated: true }, 'finah_smoke_proibido não deveria'],
    ['Família proibida virou active', { badBecameActive: true }, 'mudou de provisioning'],
    ['/api/health/ops não reportou 503 failed', { opsIgnoresFailed: true }, 'deveria devolver 503'],
    ['repetição não ativou a Família', { retryFails: true }, 'repetição via provision_retries'],
    ['sobra de banco descartável', { leftoverDb: true }, 'sobrou banco descartável'],
    ['sinal não volta a ok após limpeza', { opsStaysFailedAfterClean: true }, 'não voltou a ok após limpeza'],
  ])('reprova: %s', (_caso, cfg, motivo) => {
    const r = run(cfg);
    expect(r.code).toBe(1);
    expect(r.out).toContain(motivo);
  });
});
