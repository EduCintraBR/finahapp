/**
 * Testes do scripts/ensaio-fase-1.sh (EDU-89): travas contra produção, fluxo completo com `docker` e `curl`
 * de mentira (com memória: cópia das contas, sessões, central fora do ar) e mutações que têm que reprovar.
 * O SQL do script é conferido no esquema real em tests/acceptance/ensaio-fase-1-sql.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const SCRIPT = join(import.meta.dirname, 'ensaio-fase-1.sh');
const CONFERE = join(import.meta.dirname, 'ci-confere-ensaio-fase-1.sh');

const COMPOSE = 'name: finah\nservices:\n  db:\n    image: postgres:16-alpine\n';

// Memória comum dos dois stubs, em arquivos ao lado deles (o script roda o compose com `env -i`).
const COMUM = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dir = __dirname;
const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'cfg.json'), 'utf8'));
const stateFile = path.join(dir, 'state.json');
const st = fs.existsSync(stateFile)
  ? JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  : { stage: '', envf: '', logs: [], tags: {}, gen: 0, users: { sv: 1, codes: {} },
      central: { accounts: 0, sv: 1, codes: {}, closed: false, down: false, accountBlocked: false, householdBlocked: false },
      p4g: { seq: 0, hh1: '', db1: '', acct1: '', acctSem2fa: '', hhBad: '', acctBad: '', dbRetry: '', badFailed: false, retryDone: false, cleaned: false, households: 1, opsFailedPolls: 0 },
      backupImage: '' };
const total = (codes) => Object.values(codes).reduce((n, list) => n + list.length, 0);
const save = () => fs.writeFileSync(stateFile, JSON.stringify(st));
const out = (s) => process.stdout.write(s + '\\n');
const die = (msg, code = 1) => { save(); process.stderr.write(msg + '\\n'); process.exit(code); };
const argv = process.argv.slice(2);
const all = argv.join(' ');
fs.appendFileSync(path.join(dir, 'calls.log'), path.basename(process.argv[1]) + ' ' + all + '\\n');
`;

const DOCKER_STUB = `${COMUM}
const envOf = (file) => Object.fromEntries(fs.readFileSync(file, 'utf8').split('\\n').filter(Boolean)
  .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const cmd = argv[0];
// Que versão do código cada etiqueta guarda (a de produção é a fase 0).
const idDe = (t) => st.tags[t] ?? (t.endsWith('-app:mid') ? 'meio' : t.endsWith('-app:new') ? 'f1' : t === 'finah:local' ? 'f0' : t);
if (cmd === 'ps') {
  if (all.includes('label=com.docker.compose.service=provisioner')) {
    if (cfg.provOrphanRollback === st.stage) out('cid-provisioner');
  } else if (all.includes('label=com.docker.compose.project=')) {
    if (cfg.existing && all.includes('project=' + cfg.existing)) out('cid-1');
  } else if (cfg.prodLine) out(cfg.prodLine);
} else if (cmd === 'volume' || cmd === 'network') {
} else if (cmd === 'image') {
  if (argv[1] === 'inspect' && /-app:(mid|new)$/.test(argv[2]) && !cfg.imageExists) process.exit(1);
  if (argv[1] === 'inspect' && /-backup:(fase0|mid|new)$/.test(argv[2]) && cfg.backupImageExists !== argv[2]) process.exit(1);
  if (argv[1] === 'inspect' && argv[2] === 'finah-backup:local' && cfg.noBackupImage) process.exit(1);
  if (argv[1] === 'inspect' && /-app:(live|previous)$/.test(argv[2]) && !st.tags[argv[2]] && cfg.leftover !== argv[2])
    process.exit(1);
  if (argv[1] === 'inspect' && argv[2] === '-f') out('sha-' + idDe(argv[4]));
} else if (cmd === 'tag') {
  st.tags[argv[2]] = idDe(argv[1]);
} else if (cmd === 'build') {
} else if (cmd === 'inspect') {
  if (all.includes('State.Health')) out('healthy');
  else if (all.includes('State.ExitCode')) out('0');
  else if (all.includes('Config.Image')) out(cfg.wrongBackupImageIn4h ? 'finah-ensaio-f1-backup:mid' : st.backupImage || '');
  else if (all.includes('Config.Env')) {
    const env = envOf(st.envf);
    if (all.includes('cid-provisioner')) {
      const pUrl = cfg.provBadUrl
        ? 'postgres://finah_app:outra-senha-ficticia@db:5432/finah_central'
        : 'postgres://finah_provisioner:' + env.FINAH_PROVISIONER_DB_PASSWORD + '@db:5432/finah_central';
      out('CENTRAL_DATABASE_URL=' + pUrl);
      out('PROVISIONER_STATUS_FILE=/ops-status/provisioner/provisioner-status.json');
      if (cfg.provLeakSuper) out('EXTRA=' + env.POSTGRES_PASSWORD);
      if (cfg.provLeakApp) out('EXTRA=' + env.FINAH_APP_DB_PASSWORD);
      if (cfg.provLeakAuth) out('EXTRA=' + env.AUTH_SECRET);
      if (cfg.provLeakOpsToken) out('EXTRA=' + env.OPS_HEALTH_TOKEN);
      if (cfg.provForbiddenVar) out(cfg.provForbiddenVar === true ? 'AUTH_SECRET=valor' : cfg.provForbiddenVar);
    } else {
      const url = 'postgres://finah_app:' + env.FINAH_APP_DB_PASSWORD + '@db:5432/';
      out('DATABASE_URL=' + url + 'finah');
      out('CENTRAL_DATABASE_URL=' + url + 'finah_central');
      if (cfg.leakSuper) out('POSTGRES_PASSWORD=' + env.POSTGRES_PASSWORD);
    }
  }
} else if (cmd === 'compose') {
  const opt = {};
  const files = [];
  let i = 1;
  while (['-p', '--project-directory', '-f', '--env-file'].includes(argv[i])) {
    if (argv[i] === '-f') files.push(argv[i + 1]);
    opt[argv[i]] = argv[i + 1]; i += 2;
  }
  let rest = argv.slice(i);
  let perfil = '';
  if (rest[0] === '--profile') { perfil = rest[1]; rest = rest.slice(2); }
  const [sub, ...args] = rest;
  const project = opt['-p'];
  // Sem --project-directory (publicar.sh e deploy-guard.sh), vale a pasta atual, com o .env e o override dela.
  const projectDir = opt['--project-directory'] || process.cwd();
  const stage = path.basename(projectDir);
  const envFile = opt['--env-file'] || path.join(projectDir, '.env');
  const env = envOf(envFile);
  // Sem o override do ensaio, o Compose daria ao backup a etiqueta da produção.
  const override = files.length
    ? files.some((f) => f.endsWith('backup-image.yml'))
    : fs.existsSync(path.join(projectDir, 'docker-compose.override.yml'));
  const backupImage = override ? env.ENS_BACKUP_IMAGE : 'finah-backup:local';
  const HH = '0192f3a1-1111-4222-8333-0123456789ab';
  st.envf = envFile;
  // Versão do código que o .env desta pasta manda rodar.
  const codigo = idDe(env.FINAH_IMAGE);
  // Cada publicação tem a sua última migração, para o ensaio não confundir as imagens.
  const versao = codigo === 'f1' ? '0013_fase1' : '0012_meio';
  fs.writeFileSync(path.join(dir, 'segredos.json'), JSON.stringify(
    [env.POSTGRES_PASSWORD, env.FINAH_APP_DB_PASSWORD, env.FINAH_PROVISIONER_DB_PASSWORD, env.AUTH_SECRET, env.OPS_HEALTH_TOKEN]));
  if (process.env.BACKUP_DIR || process.env.COMPOSE_PROFILES) die('ambiente do shell vazou para o compose');
  if (sub === 'config' && args.includes('--services') && perfil === '*') {
    out(['db', 'migrate', 'app', 'worker', 'backup',
      ...(cfg.semProvisioner ? [] : ['provisioner']),
      ...(cfg.perfisFechados ? [] : ['backfill', 'caddy']),
      ...(cfg.servicoExtra ? [cfg.servicoExtra] : [])].join('\\n'));
  } else if (sub === 'config' && args.includes('--services')) {
    out(['db', 'migrate', 'app', 'worker', 'backup',
      ...(codigo === 'f1' && !cfg.semProvisioner && !cfg.provisionerComPerfil ? ['provisioner'] : []),
      ...(cfg.backfillNoProfile && codigo !== 'f0' ? ['backfill'] : [])].join('\\n'));
  } else if (sub === 'config') {
    const comoApp = { environment: { DATABASE_URL: 'postgres://finah_app:x@db:5432/finah' } };
    const services = {
      db: { ports: [{ host_ip: cfg.openPort ? '0.0.0.0' : '127.0.0.1', published: env.DB_PORT }],
        ...(cfg.devices ? { devices: ['/dev/sda:/dev/sda'] } : {}) },
      migrate: {}, worker: { ...comoApp, ...(cfg.pidHost ? { pid: 'host' } : {}) },
      app: { ...comoApp, ports: [{ host_ip: '127.0.0.1', published: env.APP_PORT }], ...(cfg.capAdd ? { cap_add: ['NET_ADMIN'] } : {}) },
      backup: { image: backupImage, environment: { RCLONE_REMOTE: cfg.rclone || '' }, volumes: [
        { type: 'bind', source: cfg.badMount || env.BACKUP_DIR }, { type: 'bind', source: env.RCLONE_CONFIG_DIR },
        { type: 'volume', source: 'ops_status' }] },
    };
    if (codigo !== 'f0') services.backfill = { ...(cfg.backfillNoProfile ? {} : { profiles: ['backfill'] }),
      environment: { APP_DATABASE_URL: 'a', PROVISIONER_DATABASE_URL: 'p', TZ: 'America/Sao_Paulo',
        ...(cfg.backfillSuper ? { POSTGRES_PASSWORD: 'x' } : {}) } };
    if (codigo === 'f1' && !cfg.semProvisioner) {
      services.provisioner = {
        ...(cfg.provisionerComPerfil ? { profiles: ['prov'] } : {}),
        ...(cfg.provOpenPort ? { ports: [{ host_ip: '127.0.0.1', published: '3099' }] } : {}),
        ...(cfg.provNoNewPrivs ? {} : { security_opt: ['no-new-privileges:true'] }),
        ...(cfg.provNoCapDrop ? {} : { cap_drop: ['ALL'] }),
        volumes: cfg.provNoOpsVolume
          ? []
          : [
              {
                type: 'volume',
                source: cfg.provBadVolSource || 'ops_status',
                target: cfg.provBadVolTarget || '/ops-status',
                ...(cfg.provVolReadOnly ? { read_only: true } : {}),
                ...(cfg.provNoNocopy ? {} : { volume: { nocopy: true } }),
              },
              ...(cfg.provExtraVolume ? [{ type: 'volume', source: cfg.provExtraVolume, target: '/extra' }] : []),
            ],
        environment: {
          ...(cfg.provNoCentralEnv ? {} : { CENTRAL_DATABASE_URL: 'postgres://finah_provisioner:p@db:5432/finah_central' }),
          PROVISIONER_STATUS_FILE: '/ops-status/provisioner/provisioner-status.json',
          TZ: 'America/Sao_Paulo',
          ...(cfg.provEnvExtra ? { POSTGRES_PASSWORD: 'x' } : {}),
        },
      };
    }
    if (cfg.provisionerEmMeio && codigo === 'meio') services.provisioner = {};
    out(JSON.stringify({ name: project, services,
      volumes: { ops_status: { name: project + '_ops_status' }, pgdata: { name: project + '_pgdata', external: Boolean(cfg.externalVolume),
        ...(cfg.driverOpts ? { driver_opts: { type: 'none', o: 'bind', device: '/opt/finah/backups' } } : {}) } },
      networks: { default: { name: project + '_default' } } }));
  } else if (sub === 'up') {
    if (args.includes('backup')) {
      st.backup = backupImage.split(':').at(-1);
      st.backupImage = backupImage;
    }
    if (args.includes('app')) {
      if (st.stage !== codigo || args.includes('--force-recreate')) st.gen += 1;
      st.stage = codigo;
      st.appStopped = false;
    }
    if (args.includes('migrate') && fs.existsSync(path.join(path.dirname(projectDir), 'origem.dump')))
      fs.appendFileSync(path.join(dir, 'calls.log'), 'DUMP-AINDA-NO-DISCO\\n');
  } else if (sub === 'stop') {
    if (args.includes('backup')) {
      st.backup = null;
      st.backupImage = '';
    }
    else if (!cfg.stopFails) st.appStopped = true;
  } else if (sub === 'ps') {
    if (args.includes('--status')) {
      if (cfg.psFails) die('ps falhou');
      if (!st.appStopped) out('cid-app\\ncid-worker');
    }
    else if (args.includes('-q') && ['app', 'worker'].includes(args.at(-1)))
      out(st.appStopped ? '' : 'cid-' + args.at(-1) + '-' + st.gen);
    else if (args.includes('-q') && args.at(-1) === 'provisioner') {
      const ativo = st.stage === 'f1';
      out(!ativo || cfg.semCidProv ? '' : 'cid-provisioner');
    }
    else if (args.includes('-q')) out('cid-' + args.at(-1));
    else out('app running healthy\\ndb running healthy\\nworker running healthy' + (codigo === 'f1' ? '\\nprovisioner running healthy' : ''));
  } else if (sub === 'logs') {
    // Para provar o filtro do diagnóstico: uma linha benigna e uma por segredo ou dado sensível.
    if (cfg.logsComSegredo) out(['[provision] linha benigna do log',
      'senha=' + env.POSTGRES_PASSWORD, 'app=' + env.FINAH_APP_DB_PASSWORD, 'prov=' + env.FINAH_PROVISIONER_DB_PASSWORD,
      'auth=' + env.AUTH_SECRET, 'ops=' + env.OPS_HEALTH_TOKEN,
      'conta ensaio-f1-1@finah.invalid', 'url postgres://finah_app:senha-ficticia@db:5432/finah', 'hash $argon2id$v=19$abc'].join('\\n'));
    out(st.logs.join('\\n'));
  } else if (sub === 'down') {
    fs.appendFileSync(path.join(dir, 'calls.log'), 'DOWN\\n');
  } else if (sub === 'run' && args.includes('migrate') && args.includes('node') && args.some((a) => a.includes('.when'))) {
    // \`when\` da última migração: com f1Ahead a imagem da fase 1 tem migração mais nova que a do meio
    out(cfg.badWhen ? '' : codigo === 'f1' && cfg.f1Ahead ? '1766300000000' : '1766200000000');
  } else if (sub === 'run' && args.includes('migrate') && args.includes('node')) {
    out(cfg.badImageVersion ? '' : versao);
  } else if (sub === 'run' && args.includes('migrate')) {
    // a migração 0013 apaga public.bot_messages e nenhuma volta traz a tabela de novo
    if (codigo !== 'f0') st.semBot = true;
    if (codigo === 'f1' && st.central.accounts === 0 && !cfg.migratePasses)
      die('Migração do banco central recusada: public.users já tem usuários, mas public.accounts está vazia.'
        + (cfg.leakHashTrap ? ' ' + 'a'.repeat(64) : ''));
    if (st.central.accounts && codigo === 'f1') {
      st.central.closed = true;
      if (!cfg.f1SchemaStale) st.central.schema = versao;
    } else if (st.central.accounts) {
      // o migrate do passo 3, depois da cópia
      if (cfg.migrateAgainFails) die('migrate falhou');
      if (cfg.migrateAgainLeaks) out('a'.repeat(64));
      st.migratedAgain = true;
      if (cfg.f1Ahead) {
        // o passo 2 já levou o banco da Família à fase 1: o grants do meio não rebaixa e deixa nula
        if (!cfg.semLinhaGrants) out('[households] grants manteve schema_version household=' + HH + ': banco à frente de ' + versao + '.');
        if (cfg.aheadSchemaSet) st.central.schema = versao;
      } else if (!cfg.schemaStaysNull) st.central.schema = cfg.schemaStale ? '0001_antiga' : versao;
    }
  } else if (sub === 'run') {
    const conferir = args.includes('--conferir');
    if (cfg.backfillLeaks) out('[backfill] pessoa@exemplo.invalid');
    if (cfg.backfillLeaksHash) out('[backfill] ' + 'a'.repeat(64));
    const diferente = cfg.different || (cfg.differentAfterMigrate && st.migratedAgain);
    const titular = args.includes('--titular');
    const semTitular = cfg.empate && !titular;
    if (titular && cfg.composeSemTitular) die('[backfill] uso: backfill [--conferir]', 64);
    if (conferir && semTitular) die('[backfill] DIFERENTE: datas empatadas, falta --titular');
    if (conferir) out('[backfill] ' + (diferente ? 'DIFERENTE' : 'IGUAL') + ' (users: 2, accounts: ' + st.central.accounts + ')');
    else {
      if (st.central.closed && !cfg.backfillIgnoresClose) die('[backfill] Cópia fechada (marca backfill_closed presente no central). Nada foi alterado.'
        + (cfg.leakHashClosed ? ' ' + 'a'.repeat(64) : ''));
      if (semTitular && !cfg.empateAceita) {
        if (cfg.empateGrava) st.central.accounts = 2;
        die('[backfill] falhou: created_at empatados: falta --titular. Nada foi gravado.');
      }
      const novas = 2 - st.central.accounts;
      if (!st.central.accounts) Object.assign(st.central, { accounts: 2, sv: st.users.sv, codes: { ...st.users.codes } });
      out('[backfill] passo 2 (accounts): IGUAL (users: 2, accounts: 2, memberships: 2, novas: ' + novas + ' contas, ' + novas + ' vínculos).');
    }
  } else if (sub === 'exec' && (args.includes('backup.sh') || args.includes('ensaio.sh'))) {
    // "f1:new" = imagem nova na fase 1; "f0:new" = imagem nova com o Compose da fase 0; "f0:fase0" = imagem guardada.
    if (!st.backup) die('service "backup" is not running');
    const key = stage + ':' + st.backup;
    const novo = st.backup === 'new' || st.backup === 'mid';
    if (args.includes('backup.sh')) {
      if (cfg.backupFails === key) die('[backup] FALHOU');
      const n = String((st.nBackup = (st.nBackup || 0) + 1)).padStart(6, '0');
      const gravar = (sub, db) => {
        if (cfg.noDump === key + ':' + sub.split('/')[0]) return;
        const d = path.join(env.BACKUP_DIR, sub);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, db + '-20261215-' + n + '.dump'), 'PGDMP');
        if (cfg.noRetrato !== key + ':' + sub.split('/')[0])
          fs.writeFileSync(path.join(d, db + '-20261215-' + n + '.retrato'), 'data x');
      };
      if (novo) {
        gravar('central/daily', 'finah_central');
        gravar('households/' + HH + '/daily', 'finah');
        if (cfg.backupLegacy) gravar('daily', 'finah');
      } else gravar('daily', 'finah');
      if (cfg.backupLeaks === key) out('[backup] ' + 'a'.repeat(64));
      out('[backup] ok (1 banco(s))');
    } else {
      const fim = (r) => out('[ensaio] 2026-12-15T12:00:00-03:00 ' + r);
      if (cfg.ensaioFails === key) {
        out('[ensaio] finah saldos: 5 conferidos, 1 diferentes, falhou');
        fim('FALHOU');
        die('', 1);
      }
      if (novo && cfg.ensaioSemCentral !== key) out('[ensaio] finah_central tabelas: 3 conferidas, passou');
      if (cfg.ensaioSemSaldos !== key) out('[ensaio] ' + (novo ? 'finah ' : '') + 'saldos: 5 conferidos, passou');
      if (cfg.ensaioLeaks === key) out('[ensaio] ' + 'a'.repeat(64));
      if (cfg.ensaioSemFim !== key) fim('PASSOU');
    }
  } else if (sub === 'exec') {
    const cmdStr = args.join(' ');
    if (args.includes('node')) out('$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA');
    else if (args.includes('provisioner') && cmdStr.includes('rclone')) process.exit(cfg.provHasRclone ? 0 : 1);
    else if (args.includes('provisioner') && cmdStr.includes('id -u')) out(cfg.provUid || '1002:1002');
    else if (args.includes('worker') && cmdStr.includes('id -u')) out(cfg.workerUid || '1001:1001');
    else if (args.includes('app') && cmdStr.includes('id -u')) out(cfg.appUid || '1001:1001');
    else if (args.includes('app') && cmdStr.includes('stat -c')) out(cfg.provDirMeta || '1002:1002 755');
    else if (args.includes('app') && cmdStr.includes('test -r /ops-status/provisioner/provisioner-status.json'))
      process.exit(cfg.provNoStatusFile ? 1 : 0);
    else if (cmdStr.includes('touch /ops-status/')) {
      const svc = args[args.indexOf('-T') + 1];
      const target = cmdStr.match(/touch (\\/ops-status[^'\\s]*)/)[1];
      process.exit(cfg.allowOpsWrite === svc + ':' + target ? 0 : 1);
    }
    else if (args.includes('sh')) fs.readFileSync(0);
    else {
      const sql = fs.readFileSync(0, 'utf8');
      const role = args[args.indexOf('-U') + 1];
      if (sql.includes('pg_roles where rolname = current_user') && role !== 'finah_provisioner') die('papel errado');
      if (args.includes(st.p4g.db1) && role !== 'finah_app') die('papel errado no banco da Família');
      if (sql.includes('set name =')) {
        const codes = [...sql.matchAll(/'([0-9a-f]{64})'/g)].map((m) => m[1]);
        st.users.codes = { 1: codes, 2: codes };
      }
      else if (sql.includes('update public.users set session_version')) {
        // lê o número do SQL: '+ 1' também casa com '+ 1000000'
        const m = sql.match(/session_version ([+-]) (\\d+)/);
        if (m && m[1] === '+') {
          fs.appendFileSync(path.join(dir, 'calls.log'), 'SQL-SESSOES ' + (st.appStopped ? 'parado' : 'no-ar') + '\\n');
          if (cfg.sqlFails) die('ERROR: falha simulada');
        }
        if (m) st.users.sv += (m[1] === '+' ? 1 : -1) * Number(m[2]);
        out(String(cfg.sqlPartial ? 1 : 2));
      }
      else if (sql.includes('insert into public.accounts') && sql.includes('ensaio-4g-sem2fa-')) {
        st.p4g.acctSem2fa = '00000000-0000-4000-8000-000000000011';
        st.central.accounts += 1;
        out(st.p4g.acctSem2fa);
      }
      else if (sql.includes('insert into public.accounts') && sql.includes('ensaio-4g-bad-')) {
        st.p4g.acctBad = '00000000-0000-4000-8000-000000000013';
        st.central.accounts += 1;
        out(st.p4g.acctBad);
      }
      else if (sql.includes('insert into public.accounts') && sql.includes('ensaio-4g-')) {
        st.p4g.acct1 = '00000000-0000-4000-8000-000000000012';
        st.p4g.hh1 = '00000000-0000-4000-8000-000000000112';
        st.p4g.db1 = cfg.p4gBadDbName || 'hh_a1b2c3d4e5f6';
        st.central.accounts += 1;
        out(st.p4g.acct1);
      }
      else if (sql.includes('insert into public.invites')) {
        if (st.p4g.acctBad && sql.includes(st.p4g.acctBad) && !st.p4g.linked) die('convite antes do vínculo');
        st.p4g.seq += 1;
        out('00000000-0000-4000-8000-00000000021' + st.p4g.seq);
      }
      else if (sql.includes('insert into public.households') && sql.includes('finah_ensaio_proibido') && sql.includes('provision_last_try_at') && sql.includes("2, now() - interval '5 minutes'")) {
        st.p4g.hhBad = '00000000-0000-4000-8000-000000000113';
        st.p4g.households += 1;
        st.p4g.badFailed = !cfg.p4gBadNotFailed;
        out(st.p4g.hhBad);
      }
      else if (sql.includes('insert into public.memberships')) {
        st.p4g.linked = true;
      }
      else if (sql.includes('pg_roles where rolname = current_user')) {
        out(cfg.provRole || 'finah_provisioner|finah_central|false|false|false');
      }
      else if (sql.includes("select h.id || '|' || h.db_name")) {
        if (cfg.p4gNeverActivates) out('');
        else {
          if (st.p4g.households === 1) st.p4g.households = 2;
          out(st.p4g.hh1 + '|' + st.p4g.db1 + '|active|' + (cfg.p4gBadVer || versao));
        }
      }
      else if (sql.includes('from public.memberships where account_id =')) {
        if (sql.includes(st.p4g.acctSem2fa)) out(cfg.p4gSem2faMember ? '1' : '0');
        else out(cfg.p4gDupMember ? '2' : '1');
      }
      else if (sql.includes('has_database_privilege')) {
        const m = sql.match(/'([^']+)', 'CONNECT'/);
        const target = m ? m[1] : '';
        if (target === st.p4g.db1 && cfg.p4gOpenDb) out('t');
        else if (target === st.p4g.dbRetry && cfg.p4gOpenRetryDb) out('t');
        else out('f');
      }
      else if (sql.includes("password_hash = 'login-no-central' and totp_secret is null")) out(cfg.p4gNoTitular ? '0' : '1');
      else if (sql.trim() === 'select count(*) from public.bank_accounts where is_primary = true')
        out(cfg.p4gNoPrimaryAccount ? '0' : '1');
      else if (sql.trim() === 'select count(*) from public.categories') out(cfg.p4gNoCats ? '0' : '12');
      else if (sql.includes('create table _ensaio_4g_proibido')) process.exit(cfg.p4gAppDdl ? 0 : 1);
      else if (sql.includes('update public.audit_log set action = action')) process.exit(cfg.p4gAppAudit ? 0 : 1);
      else if (sql.includes('delete from public.audit_log where false')) process.exit(cfg.p4gAppDeleteAudit ? 0 : 1);
      else if (sql.includes('from drizzle.__drizzle_migrations')) process.exit(cfg.p4gAppReadMigrations ? 0 : 1);
      else if (sql.includes('provision_failed_at::text') && !sql.includes('status ||')) out(st.p4g.badFailed ? '2026-12-20 04:00:00+00' : '');
      else if (sql.includes("datname = 'finah_ensaio_proibido'")) out(cfg.p4gBadDbCreated ? '1' : '0');
      else if (sql.includes('select status from public.households')) out(cfg.p4gBadActive ? 'active' : 'provisioning');
      else if (sql.includes('update public.households set db_name =')) st.p4g.dbRetry = sql.match(/db_name = '([^']+)'/)[1];
      else if (sql.includes('insert into public.provision_retries')) {
        st.p4g.retryDone = !cfg.p4gRetryFails;
        if (st.p4g.retryDone) st.p4g.badFailed = false;
      }
      else if (sql.includes("select status || '|' || coalesce(provision_failed_at::text")) {
        out(st.p4g.retryDone ? 'active|' : 'provisioning|2026-12-20 04:00:00+00');
      }
      else if (sql.includes('drop database if exists')) {
      }
      else if (sql.includes('delete from public.provision_retries')) {
        st.p4g.cleaned = true;
        st.p4g.badFailed = false;
        st.p4g.households = cfg.p4gLeftoverHh ? 2 : 1;
        st.central.accounts = cfg.p4gLeftoverAcc ? 3 : 2;
      }
      else if (sql.includes('where datname in')) out(cfg.p4gLeftoverDb ? '1' : '0');
      else if (sql.includes('schema_version is null')) out(st.central.schema == null ? '1' : '0');
      else if (sql.includes('schema_version =')) out(st.central.schema === sql.match(/schema_version = '([^']*)'/)[1] ? '1' : '0');
      else if (sql.trim() === 'select count(*) from public.households') out(String(st.p4g.households));
      else if (sql.includes('select id from public.households')) out(cfg.noHousehold ? '' : HH);
      else if (sql.includes('from pg_database')) out(cfg.tmpDbLeft ? '1' : '0');
      else if (sql.includes('update public.accounts set session_version')) st.central.sv += 1;
      else if (sql.includes('pg_catalog.pg_class') && cfg.psqlSai3) die('ERROR: falha simulada', 3);
      else if (sql.includes('pg_catalog.pg_class')) {
        const some = st.semBot ? [...(cfg.botFica ? [] : ['public.bot_messages']), ...(cfg.some ?? [])] : cfg.someAntes ?? [];
        out(['public.audit_log 7', 'public.bot_messages 3', 'public.bot_messages_copia 1', 'public.transactions 42',
          'public.users ' + (st.semBot && cfg.contagemMuda ? 3 : 2)].filter((l) => !some.includes(l.split(' ')[0])).join('\\n'));
      }
      else if (sql.includes("'conta '")) out('conta 111 ' + (cfg.totalsChange && st.stage === 'f1' ? 987654322 : 987654321) + '\\nMARCADOR-NOME-REAL');
      else if (sql.includes('cardinality') && sql.includes('public.accounts')) out(String(total(st.central.codes)));
      else if (sql.includes('cardinality')) out(String(total(st.users.codes)));
      else if (sql.includes('count(distinct created_at)')) out(cfg.empate ? '1' : '0');
      else if (sql.includes('select count(*) from public.memberships')) out(String(st.central.accounts));
      else if (sql.includes('select count(*) from public.users')) out('2');
      else if (sql.includes('select count(*) from public.accounts')) out(String(st.central.accounts));
      else if (sql.includes('backfill_closed')) out(st.central.closed ? '1' : '0');
      else if (sql.includes('md5(coalesce')) out('d41d8cd98f00b204e9800998ecf8427e');
      else if (sql.includes('allow_connections false')) st.central.down = true;
      else if (sql.includes('allow_connections true')) { st.central.down = false; st.central.relinked = true; }
      else if (sql.includes("public.accounts set status = 'blocked'")) st.central.accountBlocked = true;
      else if (sql.includes("public.accounts set status = 'active'")) st.central.accountBlocked = false;
      else if (sql.includes("public.households set status = 'blocked'")) st.central.householdBlocked = true;
      else if (sql.includes("public.households set status = 'active'")) st.central.householdBlocked = false;
      else if (sql.includes('do $$')) { if (cfg.dmlFails) die('ERROR: permission denied'); out('ok'); }
      else die('stub: SQL desconhecido');
    }
  }
}
save();
`;

const CURL_STUB = `${COMUM}
let jarIn, jarOut, url, format;
const data = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-b') jarIn = argv[++i];
  else if (a === '-c') jarOut = argv[++i];
  else if (a === '-w') format = argv[++i];
  else if (a === '--data-urlencode') {
    const v = argv[++i];
    const m = v.match(/^(\\w+)([=@])(.*)$/s);
    data[m[1]] = m[2] === '@' ? fs.readFileSync(m[3], 'utf8') : m[3];
  } else if (a.startsWith('http://')) url = new URL(a).pathname;
}
const f1 = st.stage === 'f1';
const central = st.central;
const jar = jarIn && fs.existsSync(jarIn) ? JSON.parse(fs.readFileSync(jarIn, 'utf8')) : null;
const valid = () => Boolean(jar) && (f1
  ? (!central.down || cfg.sessionFallback) && !central.accountBlocked && (jar.sv === central.sv || cfg.ignoreSv)
  : jar.sv === st.users.sv || cfg.ignoreSv);
let body = '';
let code = 200;
if (url === '/api/auth/csrf') body = '{"csrfToken":"t"}';
else if (url === '/api/auth/callback/credentials') {
  if (cfg.loginNaoChega) { process.stdout.write(format ? '000' : ''); process.exit(7); }
  const table = f1 ? central : st.users;
  const hash = crypto.createHash('sha256').update(data.code.replace('-', '')).digest('hex');
  const closedOk = !f1 || ((!central.accountBlocked || cfg.loginWhenBlocked) && (!central.down || cfg.loginFallback));
  const source = f1 && central.down && cfg.loginFallback ? st.users : table;
  const n = data.email.match(/ensaio-f1-(\\d)/)[1];
  if (closedOk && source.codes[n].includes(hash)) {
    source.codes[n] = source.codes[n].filter((c) => c !== hash);
    fs.writeFileSync(jarOut, JSON.stringify({ n, sv: source.sv, cookie: 'authjs.session-token' }));
  }
} else if (url === '/api/auth/session') body = valid() ? '{"user":{"name":"Ensaio F1 ' + jar.n + '"}}' : '{}';
else if (url === '/api/health') code = f1 && central.down ? 503 : 200;
else if (url === '/api/health/ops') {
  if (cfg.opsBadAfterRelink && central.relinked) {
    code = 503;
    body = '{"ok":false,"worker":{"ok":false}}';
  } else if (st.p4g.badFailed && !cfg.p4gOpsIgnoresFailed) {
    st.p4g.opsFailedPolls = (st.p4g.opsFailedPolls || 0) + 1;
    if (cfg.p4gOpsDelayedFailed && st.p4g.opsFailedPolls === 1) {
      code = 200;
      body = '{"ok":true,"worker":{"ok":true},"jobs":{"ok":true,"status":"ok"},"provisioner":{"ok":true,"status":"ok"}}';
    } else {
      code = cfg.p4gOpsReturns200 ? 200 : 503;
      body = '{"ok":false,"worker":{"ok":true},"jobs":{"ok":true,"status":"ok"},"provisioner":{"ok":false,"status":"failed"}}';
    }
  } else if (cfg.opsProvBad && f1) {
    code = 503;
    body = '{"ok":false,"worker":{"ok":true},"jobs":{"ok":true,"status":"ok"},"provisioner":{"ok":false,"status":"missing"}}';
  } else {
    body = '{"ok":true,"worker":{"ok":true},"jobs":{"ok":true,"status":"ok"},"provisioner":{"ok":true,"status":"ok"}}';
  }
}
else {
  code = valid() ? 200 : 307;
  if (code === 200) body = cfg.telaComErroRx ? '<html>$RX("B:0","1")</html>' : cfg.telaComErro ? '<html data-dgst="1">erro</html>' : '<html>ok</html>';
  if (f1 && central.down && !cfg.sessionFallback) code = 500;
  if (f1 && code === 200 && central.householdBlocked && !cfg.blockIgnored) {
    // O Next responde 200 quando a tela falha sob loading.tsx; o erro aparece no HTML como data-dgst.
    if (!cfg.blockLogOnce || !st.logs.length) st.logs.push('[household-db] Família x recusada: status blocked');
    body = cfg.blockRx ? '<html>$RX("B:0","2")</html>' : '<html data-dgst="2">erro</html>';
  }
}
save();
// -w '%{http_code}' imprime só o código; -w '\\n%{http_code}' imprime o corpo e, na última linha, o código.
process.stdout.write(format ? (format.startsWith('\\\\n') ? body + '\\n' : '') + String(code) : body);
`;

// Dublês dos scripts da EDU-151: só o contrato que o ensaio usa. Os de verdade vêm do código ensaiado.
const SCRIPT_COMUM = `#!/usr/bin/env bash
# dublê de teste, no modo GUARD_ENSAIO
set -eu
bin="$(dirname -- "$(command -v docker)")"
cfg() { grep -q "\\"$1\\":true" "$bin/cfg.json"; }
dc() { docker compose -p "$GUARD_PROJECT" "$@" </dev/null; }
`;

const PUBLICAR_STUB = `${SCRIPT_COMUM}
echo "publicar $1" >>"$bin/calls.log"
! cfg trocaAntesDoMigrate || dc up -d --no-build app worker
code=0
dc run --rm --no-deps -T migrate >"$MIGRATE_LOG" 2>&1 || code=$?
[ "$code" = 0 ] || exit "$code"
: >"$STATE_DIR/troca-iniciada"
dc up -d --no-build --no-deps --remove-orphans db app worker backup
`;

const GUARD_STUB = `${SCRIPT_COMUM}
echo "guarda $1" >>"$bin/calls.log"
case $1 in
  prepare-state) cp "$2/docker-compose.yml" "$3/compose.previous.yml" ;;
  start-publish) rm -f "$3/troca-iniciada" ;;
  mark) cfg semMarca || : >"$3/fase0-aplicada" ;;
  rollback)
    cfg voltaSemImagem || docker tag "$GUARD_PREVIOUS_IMAGE" "$GUARD_IMAGE"
    cfg voltaSemCompose || cp "$3/compose.previous.yml" "$2/docker-compose.yml"
    cd "$2"
    if cfg voltaRecria; then
      dc up -d --no-build --no-deps --force-recreate app worker
    elif [ -f "$3/troca-iniciada" ] && ! cfg voltaNaoSobe; then
      dc up -d --no-build --no-deps app worker
    fi ;;
esac
`;

/** As pastas de código do ensaio têm que ser um commit conhecido e limpo. */
function commitar(dir: string) {
  const git = (...a: string[]) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-C', dir, ...a], {
      encoding: 'utf8',
    });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
}

/** Diário de migrações da Família: com ou sem a 0013, que apaga public.bot_messages. */
function diario(dir: string, com0013: boolean) {
  const tags = ['0012_prepared_packages', ...(com0013 ? ['0013_tirar_bot_do_banco'] : [])];
  mkdirSync(join(dir, 'drizzle', 'meta'), { recursive: true });
  writeFileSync(
    join(dir, 'drizzle', 'meta', '_journal.json'),
    JSON.stringify({ entries: tags.map((tag, idx) => ({ idx, tag })) }, null, 2),
  );
}

let T: string;
let BIN: string;
let WORK: string;
const dirs = () => ({ prod: join(T, 'prod'), mid: join(T, 'meio'), novo: join(T, 'fase1') });
const copiaDiaria = () => join(dirs().prod, 'backups', 'daily', 'finah-20261211-030000.dump');

// A inicialização real antes e depois da inclusão da pasta do provisioner.
const ENTRYPOINT_BASE = `#!/bin/sh
set -eu
umask 077
if [ -n "\${BACKUP_STATUS_FILE:-}" ]; then
  backup_dir="$(dirname "$BACKUP_STATUS_FILE")" # /ops-status/backup
  ops_root="$(dirname "$backup_dir")"           # /ops-status
  mkdir -p "$backup_dir" "$ops_root/worker"
  chown root:root "$ops_root" "$backup_dir" && chmod 755 "$ops_root" "$backup_dir"
  chown -h "\${OPS_STATUS_WORKER_OWNER:-1001:1001}" "$ops_root/worker" && chmod 755 "$ops_root/worker" \\
    || echo "[backup] aviso: não consegui ajustar $ops_root/worker"
fi
exec crond -f -l 8
`;
const ENTRYPOINT_PROVISIONER = ENTRYPOINT_BASE.replace(
  '\nfi\n',
  `

  # O provisioner grava o próprio sinal de vida; o app precisa apenas lê-lo.
  # Ajusta só a pasta, inclusive em volumes existentes, preservando o último sinal.
  provisioner_dir="$ops_root/provisioner"
  {
    [ ! -L "$provisioner_dir" ] && mkdir -p "$provisioner_dir" &&
      chmod 755 "$provisioner_dir" && chown -h 1002:1002 "$provisioner_dir"
  } || echo "[backup] aviso: não consegui preparar a pasta de estado do provisioner" >&2
fi
`,
);

beforeEach(() => {
  T = mkdtempSync(join(tmpdir(), 'finah-ensaio-f1-test-'));
  BIN = join(T, 'bin');
  WORK = join(T, 'work');
  const { prod, mid, novo } = dirs();
  mkdirSync(BIN);
  mkdirSync(join(prod, 'backups', 'daily'), { recursive: true });
  mkdirSync(join(mid, 'drizzle-central'), { recursive: true });
  mkdirSync(join(novo, 'drizzle-central'), { recursive: true });
  for (const d of [prod, mid, novo]) writeFileSync(join(d, 'docker-compose.yml'), COMPOSE);
  writeFileSync(join(prod, '.env'), 'APP_PORT=3000\nDB_PORT=5432\n');
  diario(prod, false);
  for (const d of [mid, novo]) diario(d, true);
  for (const d of [mid, novo]) {
    mkdirSync(join(d, 'docker', 'backup'), { recursive: true });
    writeFileSync(join(d, 'docker', 'backup', 'Dockerfile'), 'FROM postgres:16-alpine\n');
    writeFileSync(join(d, 'docker', 'backup', 'entrypoint.sh'), ENTRYPOINT_BASE);
  }
  writeFileSync(copiaDiaria(), 'PGDMP-fake');
  writeFileSync(join(mid, 'drizzle-central', '0000.sql'), 'CREATE TABLE central_meta (key text);\n');
  writeFileSync(
    join(novo, 'drizzle-central', '0003.sql'),
    "INSERT INTO central_meta VALUES ('backfill_closed');\n",
  );
  writeFileSync(join(T, 'nginx.conf'), 'server { listen 443 ssl; }\n');
  // o código da fase 1b liga a criação de Famílias (provisioner importa provision-household)
  mkdirSync(join(novo, 'src', 'db'), { recursive: true });
  mkdirSync(join(novo, 'src', 'provisioner'), { recursive: true });
  writeFileSync(join(novo, 'src', 'db', 'provision-household.ts'), 'export {};\n');
  writeFileSync(join(novo, 'src', 'provisioner', 'attempt.ts'), "import '../db/provision-household';\n");
  // um Compose diferente na fase 1, para a volta ter o que repor
  writeFileSync(join(novo, 'docker-compose.yml'), `${COMPOSE}# fase 1\n`);
  for (const d of [mid, novo]) {
    mkdirSync(join(d, 'scripts'));
    writeFileSync(join(d, 'scripts', 'publicar.sh'), PUBLICAR_STUB);
    writeFileSync(join(d, 'scripts', 'deploy-guard.sh'), GUARD_STUB);
    commitar(d);
  }
  for (const [name, body] of [
    ['docker', DOCKER_STUB],
    ['curl', CURL_STUB],
  ] as const) {
    writeFileSync(join(BIN, name), body);
    chmodSync(join(BIN, name), 0o755);
  }
});

afterEach(() => {
  rmSync(T, { recursive: true, force: true });
});

type Opts = {
  cfg?: Record<string, unknown>;
  args?: string[];
  env?: Record<string, string>;
  script?: string;
  semDump?: boolean;
};

function run({ cfg = {}, args = [], env = {}, script = SCRIPT, semDump = false }: Opts = {}) {
  const { prod, mid, novo } = dirs();
  writeFileSync(join(BIN, 'cfg.json'), JSON.stringify(cfg));
  const res = spawnSync(
    'bash',
    [
      script,
      ...['--prod-dir', prod, '--mid-dir', mid, '--new-dir', novo],
      ...['--work-dir', WORK, '--nginx-conf', join(T, 'nginx.conf')],
      ...(semDump ? [] : ['--dump', copiaDiaria()]),
      ...args,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${BIN}:${process.env.PATH}`,
        COMPOSE_PROJECT_NAME: '',
        ENS_PROJECT: '',
        WAIT_TRIES: '2',
        WAIT_SLEEP: '0',
        OPS_WAIT_SLEEP: '0',
        ...env,
      },
    },
  );
  const log = join(BIN, 'calls.log');
  return {
    code: res.status,
    out: `${res.stdout}${res.stderr}`,
    calls: existsSync(log) ? readFileSync(log, 'utf8') : '',
  };
}

/** A conferência que a CI faz da saída do ensaio. */
function conferir({ code, out }: { code: number | null; out: string }) {
  const log = join(T, 'ensaio.log');
  writeFileSync(log, out);
  return spawnSync('bash', [CONFERE, String(code), log], { encoding: 'utf8' });
}

// O stub lê o número do SQL: '+ 1' casa com '+ 1000000' como texto, mas soma só 1.
const mutar = (de: string, para: string) => {
  const original = readFileSync(SCRIPT, 'utf8');
  const mutado = original.replace(de, () => para);
  expect(mutado).not.toBe(original);
  const script = join(T, 'mutado.sh');
  writeFileSync(script, mutado);
  return script;
};

describe('travas (param antes de criar qualquer coisa)', () => {
  const recusa = (opts: Opts, motivo: string) => {
    const r = run(opts);
    expect(r.out).toContain(motivo);
    expect(r.code).toBe(2);
    expect(existsSync(WORK)).toBe(false);
    expect(r.calls).not.toMatch(/^docker (compose|build|image rm)/m);
  };

  it.each(['finah', 'finah-prod', 'finah-dev', 'prod', 'production', ' FINAH '])(
    'recusa o projeto reservado "%s"',
    (nome) => recusa({ args: ['--project', nome] }, 'reservado/produção'),
  );

  it('recusa o name: do Compose de produção', () => {
    writeFileSync(join(dirs().prod, 'docker-compose.yml'), 'name: casa\nservices: {}\n');
    recusa({ args: ['--project', 'casa'] }, 'name: do Compose');
  });

  it('recusa projeto de contêiner que roda da pasta de produção', () => {
    recusa(
      { cfg: { prodLine: `cid\toutro\t${dirs().prod}` }, args: ['--project', 'outro'] },
      'contêiner da produção',
    );
  });

  it('recusa projeto que já existe', () =>
    recusa({ cfg: { existing: 'finah-ensaio-f1' } }, 'já possui contêineres'));

  it('exige as três versões de código na ordem certa', () => {
    const { prod, mid, novo } = dirs();
    recusa({ args: ['--mid-dir', novo] }, '--mid-dir já tem a migração');
    recusa({ args: ['--new-dir', mid] }, 'não é a fase 1');
    recusa({ args: ['--prod-dir', novo] }, 'já está na fase 1');
    expect(existsSync(prod)).toBe(true);
  });

  it('recusa código sem o diário de migrações, que decide se public.bot_messages pode sumir', () => {
    const { prod, mid, novo } = dirs();
    for (const dir of [prod, mid, novo]) {
      const arquivo = join(dir, 'drizzle', 'meta', '_journal.json');
      const antes = readFileSync(arquivo, 'utf8');
      writeFileSync(arquivo, '');
      recusa({}, `diário de migrações (drizzle/meta/_journal.json) não encontrado em ${dir}`);
      rmSync(arquivo);
      recusa({}, `diário de migrações (drizzle/meta/_journal.json) não encontrado em ${dir}`);
      writeFileSync(arquivo, antes);
    }
  });

  it('recusa work-dir existente, dentro da produção ou com ".."', () => {
    mkdirSync(WORK);
    writeFileSync(join(WORK, 'meu.txt'), 'fica');
    const r = run();
    expect(r.code).toBe(2);
    expect(readFileSync(join(WORK, 'meu.txt'), 'utf8')).toBe('fica');
    rmSync(WORK, { recursive: true });
    recusa({ args: ['--work-dir', join(dirs().prod, 'x')] }, 'não pode ficar dentro');
    recusa({ args: ['--work-dir', `${T}/a/../work`] }, "'..'");
  });

  it('recusa portas da produção e imagens reservadas', () => {
    recusa({ args: ['--app-port', '3000'] }, 'porta reservada');
    recusa({ args: ['--db-port', '5433'] }, 'porta reservada');
    recusa({ args: ['--app-port', '80'] }, 'porta inválida');
    recusa({ args: ['--new-image', 'finah:local'] }, 'reservada/produção');
    recusa({ args: ['--mid-image', 'outra:1'] }, 'deve começar com');
    recusa({ cfg: { imageExists: true } }, 'sobra de execução anterior');
  });

  it('recusa código que não é um commit limpo, ou em pasta aberta a outros', () => {
    const { mid, novo } = dirs();
    writeFileSync(join(novo, 'extra.txt'), 'mudança local');
    recusa({}, 'mudança local');
    rmSync(join(novo, 'extra.txt'));
    rmSync(join(mid, '.git'), { recursive: true });
    recusa({}, 'commit não identificável');
    commitar(mid);
    chmodSync(novo, 0o777);
    recusa({}, 'escrita de grupo ou de outros');
  });

  it('mostra o commit de cada código ensaiado', () => {
    const { mid, novo } = dirs();
    const sha = (d: string) =>
      spawnSync('git', ['-C', d, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const r = run();
    expect(r.out).toContain(`código ensaiado: meio=${sha(mid)} fase1=${sha(novo)}`);
  });

  it('recusa projeto sem "ensaio" no nome e sobra das etiquetas do app', () => {
    recusa({ args: ['--project', 'finah-f1'] }, "precisa conter 'ensaio'");
    for (const tag of ['finah-ensaio-f1-app:live', 'finah-ensaio-f1-app:previous'])
      recusa({ cfg: { leftover: tag } }, `docker rmi ${tag}'`);
  });

  it.each([
    ['--mid-dir', 'publicar.sh'],
    ['--new-dir', 'publicar.sh'],
    ['--new-dir', 'deploy-guard.sh'],
  ])('recusa %s sem o %s da EDU-151', (opt, script) => {
    const dir = opt === '--mid-dir' ? dirs().mid : dirs().novo;
    // sem o arquivo, e com uma versão antiga sem o modo ensaio
    for (const antigo of [undefined, '#!/usr/bin/env bash\ndocker compose up -d\n']) {
      if (antigo) writeFileSync(join(dir, 'scripts', script), antigo);
      else rmSync(join(dir, 'scripts', script));
      commitar(dir);
      recusa({}, `${opt} sem scripts/publicar.sh`);
    }
  });

  it('recusa sem dump de origem', () => {
    rmSync(join(dirs().prod, 'backups'), { recursive: true });
    recusa({}, 'dump de origem');
  });

  it('recusa sem --dump, mesmo com cópia em backups/daily', () => {
    expect(existsSync(copiaDiaria())).toBe(true);
    recusa({ semDump: true }, 'informe --dump <arquivo>');
  });

  it('recusa sem --dump, mesmo com DUMP_FILE na sessão apontando para uma cópia que existe', () => {
    expect(existsSync(copiaDiaria())).toBe(true);
    recusa({ semDump: true, env: { DUMP_FILE: copiaDiaria() } }, 'informe --dump <arquivo>');
  });

  it('usa a cópia indicada em --dump, não a de backups/daily', () => {
    const indicada = join(T, 'copia-indicada.dump');
    writeFileSync(indicada, 'PGDMP-indicada');
    // A cópia de trabalho some na limpeza; este cp guarda o que o script copiou.
    const cp = spawnSync('bash', ['-c', 'command -v cp'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(
      join(BIN, 'cp'),
      `#!/usr/bin/env bash\n${cp} "$@" || exit 1\ncase "\${!#}" in */origem.dump) ${cp} "\${!#}" '${join(T, 'usada')}' ;; esac\n`,
    );
    chmodSync(join(BIN, 'cp'), 0o755);
    // A porta aberta para o ensaio logo depois da cópia, antes de subir qualquer coisa.
    const r = run({ cfg: { openPort: true }, args: ['--dump', indicada] });
    expect(r.code).toBe(1);
    expect(readFileSync(join(T, 'usada'), 'utf8')).toBe('PGDMP-indicada');
    expect(readFileSync(indicada, 'utf8')).toBe('PGDMP-indicada');
  });
});

describe('isolamento do Compose renderizado', () => {
  it.each([
    [{ openPort: true }, 'porta publicada fora'],
    [{ badMount: '/opt/finah/backups' }, 'pasta montada fora'],
    [{ rclone: 'drive:x' }, 'RCLONE_REMOTE'],
    [{ externalVolume: true }, 'volume de fora'],
    [{ backfillNoProfile: true }, 'backfill fora do perfil'],
    [{ backfillSuper: true }, 'backfill recebe variável'],
    [{ capAdd: true }, 'app: cap_add não é permitido'],
    [{ pidHost: true }, 'worker: pid não é permitido'],
    [{ devices: true }, 'db: devices não é permitido'],
    [{ driverOpts: true }, 'pasta do servidor (driver_opts)'],
    [{ provisionerEmMeio: true }, 'servicos fora do ensaio: provisioner'],
    [{ semProvisioner: true }, 'serviço provisioner ausente'],
    [{ provisionerComPerfil: true }, 'provisioner não pode depender de perfil'],
    [{ provNoCentralEnv: true }, 'provisioner sem CENTRAL_DATABASE_URL'],
    [{ provEnvExtra: true }, 'provisioner recebe variável que não deveria'],
    [{ provOpenPort: true }, 'provisioner: porta publicada fora'],
    [{ provNoNewPrivs: true }, 'provisioner sem no-new-privileges:true'],
    [{ provNoCapDrop: true }, 'provisioner sem cap_drop ALL'],
    [{ provNoOpsVolume: true }, 'provisioner deve montar apenas o volume ops_status'],
    [{ provExtraVolume: 'pgdata' }, 'provisioner deve montar apenas o volume ops_status'],
    [{ provBadVolSource: 'backups' }, 'provisioner com montagem inválida de volume'],
    [{ provBadVolTarget: '/config/rclone' }, 'provisioner com montagem inválida de volume'],
    [{ provVolReadOnly: true }, 'provisioner com montagem inválida de volume'],
    [{ provNoNocopy: true }, 'provisioner sem nocopy no volume ops_status'],
  ])('reprova %o', (cfg, motivo) => {
    const r = run({ cfg });
    expect(r.out).toContain(motivo);
    expect(r.code).toBe(1);
    expect(r.calls).not.toMatch(/ up -d /);
    expect(existsSync(WORK)).toBe(false);
  });
});

it('na falha do esperar_ops mostra o que faltou, os containers e o fim dos logs, sem segredo', () => {
  const r = run({ cfg: { opsProvBad: true, logsComSegredo: true } });
  expect(r.code).toBe(1);
  expect(r.out).toContain('diagnóstico (f1): faltou=provisioner');
  expect(r.out).toContain('diagnóstico: containers (serviço estado saúde)');
  expect(r.out).toContain('"provisioner":{"ok":false,"status":"missing"}');
  expect(r.out).toContain('diagnóstico: últimas 40 linhas de provisioner');
  const segredos = JSON.parse(readFileSync(join(BIN, 'segredos.json'), 'utf8')) as string[];
  expect(segredos).toHaveLength(5);
  for (const s of segredos) expect(r.out).not.toContain(s);
  // O stub pôs no log uma linha benigna e uma por segredo ou dado sensível: só a benigna pode passar.
  expect(r.out).toContain('[provision] linha benigna do log');
  for (const proibido of [
    'senha=',
    'app=',
    'prov=',
    'auth=',
    'ops=',
    '@finah.invalid',
    'postgres://',
    '$argon2',
  ])
    expect(r.out).not.toContain(proibido);
});

describe('passo 4g: exige serviço provisioner fechado e código de criação ligado', () => {
  const reprova = (motivo: string, cfg: Opts['cfg'] = {}) => {
    const r = run({ cfg });
    expect(r.out).toContain(motivo);
    expect(r.out).toContain('RESULTADO: FAIL');
    expect(r.code).toBe(1);
    // para antes de construir ou subir qualquer coisa, e a CI recusa a saída
    expect(r.calls).not.toMatch(/^docker build| up -d /m);
    expect(conferir(r).status).toBe(1);
  };

  it('reprova o Compose com serviço extra fora da lista fechada', () =>
    reprova('serviço fora da lista fechada (criar-familia)', { servicoExtra: 'criar-familia' }));

  it('reprova se a lista não trouxe os serviços de todos os perfis', () =>
    reprova('serviço obrigatório ausente ou perfis não listados', { perfisFechados: true }));

  it('reprova src/ sem uso de provision-household, e --new-dir sem src/', () => {
    const { novo } = dirs();
    rmSync(join(novo, 'src', 'provisioner'), { recursive: true });
    commitar(novo);
    reprova('src/ não usa provision-household');
    rmSync(join(novo, 'src'), { recursive: true });
    commitar(novo);
    reprova('--new-dir sem src/');
  });
});

describe('fluxo completo', () => {
  it('passa todos os passos (incluindo 4g), sai com 0 (PASS), limpa tudo e não vaza segredo nem valor', () => {
    // variáveis do shell não chegam ao compose (o stub falha se chegarem)
    const r = run({ env: { BACKUP_DIR: '/opt/finah/backups', COMPOSE_PROFILES: 'vps' } });
    for (const linha of [
      'passo 0 (travas): pass',
      'empate: não',
      'passo 1 (retrato na fase 0): pass (usuarios=2',
      'passo 2 (migracao recusada antes da copia): pass (app e worker nao trocados; volta sem tocar neles)',
      'passo 3 (copia das contas): pass (conferir=IGUAL contas=2 schema_version=da_imagem)',
      '4a_copia_fechada: pass',
      '4b_login_pelo_central_e_totais: pass',
      '4b_bot_messages_apagada_pela_0013: pass (linhas_antes=3)',
      '4d_env_app_worker: pass',
      '4e_central_fora: pass',
      '4f_bloqueios: pass',
      '4g_provisioner: pass (ativacao, isolamento, recusa, repeticao, limpeza)',
      '4h_backup_novo_na_1a: pass',
      '4h_volta_automatica_para_edu81: pass',
      'passo 5 (backup e restauracao): pass (tabelas_central=3 saldos_familia=5',
      '6a_backup_novo_no_compose_fase0: pass',
      '6b_imagem_de_backup_da_fase0: pass',
      'passo 6 (volta para a fase 0): pass tempo_volta_s=',
      'passo 7 (reaplica a fase 1): pass',
      'passo 8 (limpeza): pass',
      'RESULTADO: PASS',
    ]) {
      expect(r.out).toContain(linha);
    }
    expect(r.code).toBe(0);
    expect(r.calls).toContain('DOWN');
    expect(existsSync(WORK)).toBe(false);
    // o SQL das sessões roda duas vezes (4h e passo 6), sempre com app e worker parados
    expect(r.calls.match(/^SQL-SESSOES parado$/gm)).toHaveLength(2);
    expect(r.calls).not.toContain('SQL-SESSOES no-ar');
    expect(r.calls).not.toContain('DUMP-AINDA-NO-DISCO');
    // publica como o deploy: meio, fase 1 recusada, fase 1, reaplicação do 4h e passo 7; volta no passo 2 e no 4h
    expect(r.calls.match(/^publicar --no-build$/gm)).toHaveLength(5);
    expect(r.calls.match(/^guarda rollback$/gm)).toHaveLength(2);
    // depois da fase 0 no ar, nada de `up` que rode o migrate
    expect(r.calls.match(/ up -d .* migrate( |$)/gm)).toHaveLength(1);
    // 4h (backup novo na 1a), passo 5 e passo 6 (imagem nova e imagem guardada): quatro backups com restauração
    expect(r.calls.match(/exec -T backup backup\.sh$/gm)).toHaveLength(4);
    expect(r.calls.match(/exec -T backup ensaio\.sh$/gm)).toHaveLength(4);
    // a etiqueta da produção é só lida (copiada), nunca construída nem apagada; 1a e 1b constroem sua imagem própria
    expect(r.calls).toContain('docker tag finah-backup:local finah-ensaio-f1-backup:fase0');
    expect(r.calls).toContain(
      `docker build -q -t finah-ensaio-f1-backup:mid ${join(dirs().mid, 'docker', 'backup')}`,
    );
    expect(r.calls).toContain(
      `docker build -q -t finah-ensaio-f1-backup:new ${join(dirs().novo, 'docker', 'backup')}`,
    );
    expect(r.calls).not.toMatch(/^docker (build .*-t|image rm -f) finah-backup:local/m);
    for (const img of ['backup:fase0', 'backup:mid', 'backup:new', 'app:live', 'app:previous'])
      expect(r.calls).toContain(`docker image rm -f finah-ensaio-f1-${img}`);

    const segredos = JSON.parse(readFileSync(join(BIN, 'segredos.json'), 'utf8')) as string[];
    expect(segredos).toHaveLength(5);
    for (const s of segredos) {
      expect(r.out).not.toContain(s);
      expect(r.calls).not.toContain(s);
    }
    for (const proibido of ['987654321', 'MARCADOR', '@finah.invalid', 'v1:ensaio', '$argon2']) {
      expect(r.out).not.toContain(proibido);
    }
  });

  const EMAIL = '--titular ensaio-f1-1@finah.invalid';

  it('comando interno que sai com 3 é falha (1), nunca PASS', () => {
    const r = run({ cfg: { psqlSai3: true } });
    expect(r.out).toContain('erro inesperado');
    expect(r.out).toContain('RESULTADO: FAIL');
    expect(r.code).toBe(1);
    expect(conferir(r).status).toBe(1);
  });

  it('com empate de created_at, prova a recusa sem --titular e copia e confere com o e-mail de teste', () => {
    // como na CI: usuários do seed com a mesma data e máquina sem nginx; a conferência da CI aceita esta saída
    const r = run({ cfg: { empate: true }, args: ['--nginx-conf', join(T, 'nao-existe.conf')] });
    const ci = conferir(r);
    expect(ci.stdout).toContain('confere-ensaio: pass');
    expect(ci.status).toBe(0);
    expect(r.out).toContain('empate: sim');
    expect(r.out).toContain('3_empate_sem_titular_recusado: pass');
    expect(r.out).toContain('passo 3 (copia das contas): pass');
    expect(r.out).not.toContain('@');
    expect(r.code).toBe(0);
    const conferencias = r.calls.split('\n').filter((l) => l.includes('--conferir'));
    expect(conferencias).toHaveLength(2);
    for (const l of conferencias) expect(l).toContain(`--conferir ${EMAIL}`);
    expect(r.calls).toContain(`backfill ${EMAIL}`);
  });

  it.each([
    [{ empateAceita: true }, 'sem --titular passou'],
    [{ empateGrava: true }, 'gravou no central'],
    [{ composeSemTitular: true }, '--mid-dir precisa da EDU-148'],
  ])('com empate, o passo 3 reprova: %j', (cfg, motivo) => {
    const r = run({ cfg: { empate: true, ...cfg } });
    expect(r.out).toContain(motivo);
    expect(r.code).toBe(1);
  });

  it('com empate, --conferir sem o --titular reprova o ensaio', () => {
    const r = run({
      cfg: { empate: true },
      script: mutar('--conferir ${TITULAR[@]+"${TITULAR[@]}"}', '--conferir'),
    });
    expect(r.out).toContain('backfill --conferir falhou');
    expect(r.code).toBe(1);
  });

  // Publicação e volta que não seguem a regra da EDU-151 reprovam o ensaio.
  it.each([
    [{ trocaAntesDoMigrate: true }, 'passo 2: o migrate falhou e app ou worker foram trocados'],
    [{ voltaRecria: true }, 'passo 2: a volta rodou e app ou worker foram trocados'],
    [{ voltaSemImagem: true }, 'passo 2: a volta não repôs a imagem'],
    [{ voltaSemCompose: true }, 'passo 2: a volta não repôs o Compose'],
    [{ voltaNaoSobe: true }, 'passo 4h: a volta não trocou app e worker'],
    [{ semMarca: true }, 'não reconheceu a fase 0'],
  ])('reprova %o', (cfg, motivo) => {
    const r = run({ cfg });
    expect(r.out).toContain(motivo);
    expect(r.out).toContain('passo 8 (limpeza): pass');
    expect(r.code).toBe(1);
  });

  // Mutações: cada proteção quebrada tem que reprovar o ensaio, e a limpeza acontece do mesmo jeito.
  it.each([
    [{ migratePasses: true }, 'passou antes da cópia'],
    [{ different: true }, 'não deu IGUAL'],
    [{ backfillLeaks: true }, 'expôs dado sensível'],
    [{ backfillIgnoresClose: true }, 'depois de a cópia ser fechada'],
    // só public.bot_messages pode sumir, e com a 0013 tem que sumir
    [{ totalsChange: true }, 'diferentes do retrato inicial'],
    [{ contagemMuda: true }, 'diferentes do retrato inicial'],
    [{ some: ['public.transactions'] }, 'diferentes do retrato inicial'],
    [{ some: ['public.bot_messages_copia'] }, 'diferentes do retrato inicial'],
    [{ botFica: true }, 'T1: public.bot_messages continua no banco depois da migração 0013'],
    [{ someAntes: ['public.bot_messages'] }, 'mas public.bot_messages já não existe'],
    [{ leakSuper: true }, 'credencial privilegiada'],
    // login aceito e sessão aceita são provas separadas: cada uma tem a sua mutação
    [{ loginFallback: true }, 'login aceito com o central fora'],
    [{ sessionFallback: true }, 'sessão aceita com o central fora'],
    [{ loginWhenBlocked: true }, 'conta bloqueada conseguiu entrar'],
    [{ opsBadAfterRelink: true }, 'geração diária ou provisioner não ficaram ok'],
    [{ opsProvBad: true }, 'geração diária ou provisioner não ficaram ok'],
    // Passo 4g (EDU-87/EDU-89): casos negativos de credenciais, papel, UID, ops-status, ativação, privilégios, recusa, repetição e limpeza
    [{ semCidProv: true }, 'passo 4g: container provisioner não encontrado'],
    [{ provLeakSuper: true }, 'passo 4g: provisioner recebeu credencial indevida'],
    [{ provLeakApp: true }, 'passo 4g: provisioner recebeu credencial indevida'],
    [{ provLeakAuth: true }, 'passo 4g: provisioner recebeu credencial indevida'],
    [{ provForbiddenVar: 'RCLONE_REMOTE=drive:x' }, 'passo 4g: provisioner recebeu variável proibida'],
    [{ provLeakOpsToken: true }, 'passo 4g: provisioner recebeu credencial indevida'],
    [{ provForbiddenVar: 'AUTH_SECRET=valor' }, 'passo 4g: provisioner recebeu variável proibida'],
    [{ provForbiddenVar: 'DATABASE_URL=postgres://x' }, 'passo 4g: provisioner recebeu variável proibida'],
    [{ provForbiddenVar: 'OPS_HEALTH_TOKEN=valor' }, 'passo 4g: provisioner recebeu variável proibida'],
    [{ provForbiddenVar: 'BACKUP_AGE_RECIPIENT=age1x' }, 'passo 4g: provisioner recebeu variável proibida'],
    [{ provBadUrl: true }, 'passo 4g: CENTRAL_DATABASE_URL do provisioner não usa finah_provisioner'],
    [
      { provRole: 'finah|finah_central|true|false|false' },
      'passo 4g: papel finah_provisioner no central inválido',
    ],
    [
      { provRole: 'finah_provisioner|finah_central|false|true|false' },
      'passo 4g: papel finah_provisioner no central inválido',
    ],
    [
      { provRole: 'finah_provisioner|finah_central|false|false|true' },
      'passo 4g: papel finah_provisioner no central inválido',
    ],
    [{ provHasRclone: true }, 'passo 4g: provisioner não deveria ter rclone'],
    [{ appUid: '1002:1002' }, 'passo 4g: app e worker deveriam rodar com UID:GID 1001:1001'],
    [{ workerUid: '1002:1002' }, 'passo 4g: app e worker deveriam rodar com UID:GID 1001:1001'],
    [{ provUid: '1001:1001' }, 'passo 4g: provisioner deveria rodar com UID:GID 1002:1002'],
    [{ provDirMeta: '1001:1001 777' }, 'passo 4g: /ops-status/provisioner deveria ser 1002:1002 755'],
    [
      { provNoStatusFile: true },
      'passo 4g: app não conseguiu ler /ops-status/provisioner/provisioner-status.json',
    ],
    [
      { allowOpsWrite: 'app:/ops-status/provisioner/x' },
      'passo 4g: app não deveria gravar em /ops-status/provisioner',
    ],
    [
      { allowOpsWrite: 'worker:/ops-status/provisioner/x' },
      'passo 4g: worker não deveria gravar em /ops-status/provisioner',
    ],
    [
      { allowOpsWrite: 'provisioner:/ops-status/x' },
      'passo 4g: provisioner não deveria gravar na raiz de /ops-status',
    ],
    [
      { allowOpsWrite: 'provisioner:/ops-status/worker/x' },
      'passo 4g: provisioner não deveria gravar em /ops-status/worker',
    ],
    [
      { allowOpsWrite: 'provisioner:/ops-status/backup/x' },
      'passo 4g: provisioner não deveria gravar em /ops-status/backup',
    ],
    [{ p4gNeverActivates: true }, 'passo 4g: provisioner não ativou a Família fictícia'],
    [{ p4gBadVer: '0001_antiga' }, 'passo 4g: provisioner não ativou a Família fictícia'],
    [{ p4gBadDbName: 'finah_errado' }, 'passo 4g: db_name fora do padrão hh_'],
    [{ p4gSem2faMember: true }, 'passo 4g: conta sem 2FA recebeu vínculo de Família'],
    [{ p4gOpenDb: true }, 'passo 4g: banco criado ficou aberto para PUBLIC ou finah_admin'],
    [{ p4gNoTitular: true }, 'passo 4g: titular não foi semeado'],
    [{ p4gNoPrimaryAccount: true }, 'passo 4g: conta principal ausente'],
    [{ p4gNoCats: true }, 'passo 4g: categorias padrão ausentes'],
    [{ p4gAppDdl: true }, 'passo 4g: finah_app conseguiu rodar CREATE TABLE'],
    [{ p4gAppAudit: true }, 'passo 4g: finah_app conseguiu rodar UPDATE em audit_log'],
    [{ p4gAppDeleteAudit: true }, 'passo 4g: finah_app conseguiu rodar DELETE em audit_log'],
    [{ p4gAppReadMigrations: true }, 'passo 4g: finah_app conseguiu ler drizzle.__drizzle_migrations'],
    [
      { p4gBadNotFailed: true },
      'passo 4g: provisioner não marcou falha ao recusar db_name finah_ensaio_proibido',
    ],
    [{ p4gBadDbCreated: true }, 'passo 4g: banco proibido finah_ensaio_proibido foi criado'],
    [{ p4gBadActive: true }, 'passo 4g: Família com db_name proibido mudou de provisioning'],
    [{ p4gOpsIgnoresFailed: true }, 'passo 4g: /api/health/ops não devolveu 503 com falha do provisioner'],
    [{ p4gOpsReturns200: true }, 'passo 4g: /api/health/ops não devolveu 503 com falha do provisioner'],
    [{ p4gRetryFails: true }, 'passo 4g: repetição via provision_retries não ativou a Família'],
    [{ p4gOpenRetryDb: true }, 'passo 4g: banco criado na repetição ficou aberto'],
    [{ p4gDupMember: true }, 'passo 4g: idempotência falhou'],
    [{ p4gLeftoverDb: true }, 'passo 4g: sobrou banco descartável após a limpeza'],
    [{ p4gLeftoverHh: true }, 'passo 4g: households não voltou a ter só a Família 1'],
    [{ p4gLeftoverAcc: true }, 'passo 4g: accounts não voltou à contagem original'],
    [{ provOrphanRollback: 'meio' }, 'passo 4h: provisioner órfão continuou no ar'],
    [{ provOrphanRollback: 'f0' }, 'passo 6: provisioner órfão continuou no ar'],
    [
      { wrongBackupImageIn4h: true },
      'passo 4h (backup novo na 1a): contêiner backup não está usando a imagem nova',
    ],
    [{ backupFails: 'live:new' }, 'passo 4h (backup novo na 1a): backup.sh falhou'],
    [{ ensaioFails: 'live:new' }, 'passo 4h (backup novo na 1a): ensaio.sh reprovou'],
    [{ blockIgnored: true }, 'Família bloqueada abriu'],
    [{ telaComErro: true }, 'início não abriu após login'],
    [{ telaComErroRx: true }, 'início não abriu após login'],
    [{ psFails: true }, 'não consegui conferir se app e worker pararam'],
    [{ loginNaoChega: true }, 'o login nem chegou ao app'],
    [{ leakHashTrap: true }, 'migração recusada expôs dado sensível'],
    [{ leakHashClosed: true }, 'backfill recusado expôs dado sensível'],
    [{ backfillLeaksHash: true }, 'expôs dado sensível'],
    [{ sqlFails: true }, 'SQL de encerrar sessões falhou'],
    [{ sqlPartial: true }, 'o SQL mudou 1 linhas, mas há 2 usuários'],
    [{ stopFails: true }, 'continuam no ar; o SQL não roda'],
    [{ ignoreSv: true }, 'continuou valendo'],
    [{ dmlFails: true }, 'DML como finah_app falhou'],
    [{ migrateAgainFails: true }, 'o migrate depois da cópia falhou'],
    [{ migrateAgainLeaks: true }, 'migrate depois da cópia expôs dado sensível'],
    [{ schemaStaysNull: true }, 'passo 3: schema_version da Família 1 diferente da versão da imagem'],
    [{ schemaStale: true }, 'passo 3: schema_version da Família 1 diferente da versão da imagem'],
    [{ f1SchemaStale: true }, 'passo 4: schema_version da Família 1 diferente da versão da imagem'],
    [{ badImageVersion: true }, 'não consegui ler a versão da imagem'],
    [{ differentAfterMigrate: true }, 'passo 3 (depois do migrate): --conferir não deu IGUAL'],
    [{ noHousehold: true }, 'não identifiquei a Família 1'],
    [{ backupFails: 'f1:new' }, 'passo 5: backup.sh falhou'],
    [{ backupLeaks: 'f1:new' }, 'passo 5: a saída do backup expôs dado sensível'],
    [{ noDump: 'f1:new:central' }, 'não gerou um dump novo de finah_central'],
    [{ noDump: 'f1:new:households' }, 'não gerou um dump novo de finah em households/'],
    [{ noRetrato: 'f1:new:households' }, 'dump de finah sem retrato'],
    [{ noRetrato: 'f1:new:central' }, 'dump de finah_central sem retrato'],
    [{ backupLegacy: true }, 'guardada no formato antigo'],
    [{ ensaioFails: 'f1:new' }, 'finah saldos: 5 conferidos, 1 diferentes, falhou'],
    [{ ensaioLeaks: 'f1:new' }, 'a saída do ensaio.sh expôs dado sensível'],
    [{ ensaioSemFim: 'f1:new' }, 'não terminou com PASSOU'],
    [{ ensaioSemCentral: 'f1:new' }, 'não conferiu o banco central'],
    [{ ensaioSemSaldos: 'f1:new' }, 'não conferiu a Família 1'],
    [{ tmpDbLeft: true }, 'o banco temporário do ensaio.sh sobrou'],
    [{ backupFails: 'f0:new' }, 'backup novo com o Compose da fase 0): backup.sh falhou'],
    [{ ensaioFails: 'f0:new' }, 'backup novo com o Compose da fase 0): ensaio.sh reprovou'],
    [{ backupFails: 'f0:fase0' }, 'passo 6 (backup da fase 0): backup.sh falhou'],
    [{ noDump: 'f0:fase0:daily' }, 'não gerou um dump novo de finah em daily'],
    [{ noRetrato: 'f0:fase0:daily' }, 'dump de finah sem retrato'],
    [{ ensaioFails: 'f0:fase0' }, 'passo 6 (backup da fase 0): ensaio.sh reprovou'],
    [{ ensaioSemSaldos: 'f0:fase0' }, 'ensaio.sh não conferiu os saldos'],
  ])('reprova %j', (cfg, motivo) => {
    const r = run({ cfg });
    expect(r.out).toContain(motivo);
    expect(r.out).toContain('passo 8 (limpeza): pass');
    expect(r.out).toContain('RESULTADO: FAIL');
    expect(r.code).toBe(1);
    expect(existsSync(WORK)).toBe(false);
  });

  it('public.bot_messages que some sem a 0013 no diário do meio reprova', () => {
    diario(dirs().mid, false);
    commitar(dirs().mid);
    const r = run();
    expect(r.out).toContain('T1: contagens ou totais diferentes do retrato inicial');
    expect(r.out).not.toContain('4b_bot_messages');
    expect(r.code).toBe(1);
  });

  it('public.bot_messages que some com a 0013 já na fase 0 reprova', () => {
    diario(dirs().prod, true);
    const r = run();
    expect(r.out).toContain('T1: contagens ou totais diferentes do retrato inicial');
    expect(r.code).toBe(1);
  });

  it('sem a 0013 para aplicar, a tabela que fica é comparada como as outras', () => {
    diario(dirs().prod, true);
    const r = run({ cfg: { botFica: true } });
    expect(r.out).not.toContain('4b_bot_messages');
    expect(r.out).toContain('RESULTADO: PASS');
    expect(r.code).toBe(0);
  });

  it('sem a exigência de sumir, a tabela que fica com a 0013 passaria', () => {
    const r = run({ cfg: { botFica: true }, script: mutar('|| ! tem_bot "$2" ||', '|| true "$2" ||') });
    expect(r.out).not.toContain('continua no banco');
    expect(r.code).toBe(0);
  });

  it('SQL das sessões que falha ou para no meio: nada sobe depois dele', () => {
    for (const cfg of [{ sqlFails: true }, { sqlPartial: true }]) {
      rmSync(join(BIN, 'calls.log'), { force: true });
      rmSync(join(BIN, 'state.json'), { force: true });
      const { calls } = run({ cfg });
      const depois = calls.slice(calls.lastIndexOf('stop app worker'));
      expect(depois).not.toMatch(/ up -d /);
      expect(depois).toContain('DOWN');
    }
  });

  it('sem parar app e worker o SQL das sessões não roda', () => {
    const r = run({ cfg: { stopFails: true } });
    expect(r.calls).not.toContain('SQL-SESSOES');
  });

  it('recusa --new-dir ou --mid-dir sem a imagem de backup, imagem da fase 0 ausente e sobra de etiqueta', () => {
    for (const [cfg, motivo] of [
      [{ noBackupImage: true }, 'imagem do backup da fase 0 não encontrada'],
      [{ backupImageExists: 'finah-ensaio-f1-backup:fase0' }, "docker rmi finah-ensaio-f1-backup:fase0'"],
      [{ backupImageExists: 'finah-ensaio-f1-backup:mid' }, "docker rmi finah-ensaio-f1-backup:mid'"],
      [{ backupImageExists: 'finah-ensaio-f1-backup:new' }, "docker rmi finah-ensaio-f1-backup:new'"],
    ] as const) {
      const r = run({ cfg });
      expect(r.out).toContain(motivo);
      expect(r.code).toBe(2);
      expect(existsSync(WORK)).toBe(false);
    }
    rmSync(join(dirs().novo, 'docker'), { recursive: true });
    commitar(dirs().novo);
    const r = run();
    expect(r.out).toContain('--new-dir sem docker/backup');
    expect(r.code).toBe(2);
  });

  it('aceita exatamente o bloco revisado em entrypoint.sh para /ops-status/provisioner e recusa qualquer contorno', () => {
    const { mid, novo } = dirs();
    // Bloco literal revisado em entrypoint.sh passa (inclusive com espera pelo 503 de falha no 4g).
    writeFileSync(join(novo, 'docker', 'backup', 'entrypoint.sh'), ENTRYPOINT_PROVISIONER);
    commitar(novo);
    const ok = run({ cfg: { p4gOpsDelayedFailed: true } });
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toContain('4h_backup_novo_na_1a: pass');
    expect(ok.out).toContain('RESULTADO: PASS');

    const recusado = (dir: string, motivo: string) => {
      commitar(dir);
      const r = run();
      expect(r.out).toContain(motivo);
      expect(r.code).toBe(2);
      expect(existsSync(WORK)).toBe(false);
    };
    // Mudança fora do bloco ops_status (ex.: crond) é recusada.
    writeFileSync(join(novo, 'docker', 'backup', 'entrypoint.sh'), `${ENTRYPOINT_PROVISIONER}# extra\n`);
    recusado(novo, 'fora do bloco revisado de ops_status');

    // Mutações e tentativas de contorno dentro do bloco ops_status têm que ser recusadas pela allowlist fechada.
    for (const mutacao of [
      ENTRYPOINT_PROVISIONER.replace('1002:1002', '1001:1001'),
      ENTRYPOINT_PROVISIONER.replace('chmod 755 "$provisioner_dir"', 'chmod 775 "$provisioner_dir"'),
      ENTRYPOINT_PROVISIONER.replace('chmod 755 "$provisioner_dir"', 'chmod 777 "$provisioner_dir"'),
      ENTRYPOINT_PROVISIONER.replace('[ ! -L "$provisioner_dir" ] && ', ''),
      ENTRYPOINT_PROVISIONER.replace('chown -h 1002:1002', 'chown -R 1002:1002'),
      ENTRYPOINT_PROVISIONER.replace('fi\n', '  chmod a+w "$ops_root/backup" # provisioner\nfi\n'),
      ENTRYPOINT_PROVISIONER.replace('fi\n', '  cp /etc/backup.env "$ops_root/provisioner/x"\nfi\n'),
      ENTRYPOINT_PROVISIONER.replace('fi\n', '  env > "$ops_root/provisioner/env.txt"\nfi\n'),
      ENTRYPOINT_PROVISIONER.replace('  mkdir -p "$backup_dir" "$ops_root/worker"\n', ''),
    ]) {
      writeFileSync(join(novo, 'docker', 'backup', 'entrypoint.sh'), mutacao);
      recusado(novo, 'fora da lista fechada revisada para /ops-status/provisioner');
    }

    // Volta entrypoint.sh válido e testa alteração em outro arquivo (backup.sh).
    writeFileSync(join(novo, 'docker', 'backup', 'entrypoint.sh'), ENTRYPOINT_BASE);
    writeFileSync(join(novo, 'docker', 'backup', 'backup.sh'), 'novo\n');
    recusado(novo, 'docker/backup difere');
    writeFileSync(join(mid, 'docker', 'backup', 'backup.sh'), 'velho\n');
    recusado(mid, 'fora da mudança revisada de entrypoint.sh');
    // Publicação 1 sem a pasta docker/backup.
    rmSync(join(mid, 'docker'), { recursive: true });
    recusado(mid, '--mid-dir sem docker/backup');
  });

  it('sem a comparação de docker/backup, o ensaio aceita imagem alterada fora do entrypoint revisado', () => {
    const { novo } = dirs();
    writeFileSync(join(novo, 'docker', 'backup', 'backup.sh'), 'novo\n');
    commitar(novo);
    const r = run({
      script: mutar(
        'conferir_diferenca_backup "$MID_DIR/docker/backup" "$NEW_DIR/docker/backup"',
        'true "$MID_DIR/docker/backup" "$NEW_DIR/docker/backup"',
      ),
    });
    expect(r.out).not.toContain('docker/backup difere');
    expect(r.code).toBe(0);
  });

  it('sem o SQL de encerrar sessões, a prova de sessão reprova', () => {
    const r = run({ script: mutar('session_version $3 $SALTO', 'session_version') });
    expect(r.out).toContain('continuou valendo após a volta');
    expect(r.code).toBe(1);
  });

  it('trocar o salto por + 1 reprova (cookie emitido depois de subir a versão do central)', () => {
    const r = run({ script: mutar('SALTO=1000000', 'SALTO=1') });
    expect(r.out).toContain('continuou valendo após a volta para a EDU-81');
    expect(r.code).toBe(1);
  });

  it('só o código 200 não prova que a tela abriu (tela_abriu olha o corpo)', () => {
    const r = run({
      script: mutar(
        `[ "\${r##*$'\\n'}" = 200 ] && ! grep -qE 'data-dgst|\\$RX\\(' <<<"\${r%$'\\n'*}"`,
        `[ "\${r##*$'\\n'}" = 200 ]`,
      ),
    });
    expect(r.out).toContain('Família bloqueada abriu');
    expect(r.code).toBe(1);
  });

  it('tela que falha depois do "carregando" ($RX, sem data-dgst) não conta como aberta', () => {
    // Com a correção: bloqueio certo passa mesmo com o formato $RX.
    const ok = run({ cfg: { blockRx: true } });
    expect(ok.out).toContain('4f_bloqueios: pass');
    expect(ok.code).toBe(0);
  });

  it('sem o `$RX(` no script, a tela de erro do formato $RX conta como aberta e o 4f reprova', () => {
    const r = run({
      cfg: { blockRx: true },
      script: mutar(`'data-dgst|\\$RX\\('`, `'data-dgst'`),
    });
    expect(r.out).toContain('Família bloqueada abriu');
    expect(r.code).toBe(1);
  });

  it('Família bloqueada: cada tela tem que deixar uma linha nova de recusa no log', () => {
    const r = run({ cfg: { blockLogOnce: true } });
    expect(r.out).toContain('/lancamentos (sem linha nova no log)');
    expect(r.code).toBe(1);
  });

  it('o passo 6 pega o + 1 sozinho, mesmo com o 4h correto', () => {
    const r = run({
      script: mutar('encerrar_sessoes live "passo 6"', 'SALTO=1 encerrar_sessoes live "passo 6"'),
    });
    expect(r.out).toContain('passo 6: sessão da fase 1 continuou valendo após a volta');
    expect(r.out).toContain('4h_volta_automatica_para_edu81: pass');
    expect(r.code).toBe(1);
  });

  it('com a imagem da fase 1 à frente da do meio, o passo 3 aceita schema_version nula e o passo 4 exige a da fase 1', () => {
    const r = run({ cfg: { f1Ahead: true } });
    expect(r.out).toContain(
      'passo 3 (copia das contas): pass (conferir=IGUAL contas=2 schema_version=nula_banco_a_frente)',
    );
    expect(r.out).toContain('passo 7 (reaplica a fase 1): pass');
    expect(r.code).toBe(0);
  });

  it.each([
    [
      { f1Ahead: true, semLinhaGrants: true },
      'passo 3: banco à frente da imagem do meio, mas o grants não manteve schema_version',
    ],
    [
      { f1Ahead: true, aheadSchemaSet: true },
      'passo 3: banco à frente da imagem do meio, mas schema_version da Família 1 não ficou nula',
    ],
    [
      { f1Ahead: true, f1SchemaStale: true },
      'passo 4: schema_version da Família 1 diferente da versão da imagem',
    ],
    [{ badWhen: true }, 'passo 3: não consegui ler a versão da imagem'],
  ])('banco à frente: reprova %o', (cfg, motivo) => {
    const r = run({ cfg });
    expect(r.out).toContain(motivo);
    expect(r.out).toContain('RESULTADO: FAIL');
    expect(r.code).toBe(1);
  });

  it('sem rodar o migrate de novo depois da cópia, a Família fica sem schema_version e reprova', () => {
    const r = run({
      script: mutar('OUT="$(dc meio run --rm --no-deps -T migrate </dev/null 2>&1)"', 'OUT=""'),
    });
    expect(r.out).toContain('schema_version da Família 1 diferente da versão da imagem');
    expect(r.code).toBe(1);
  });

  it('sem o override, o backup usaria a etiqueta da produção: o isolamento reprova antes de subir', () => {
    const r = run({ script: mutar('-f "$WORK_DIR/backup-image.yml" ', '') });
    expect(r.out).toContain('backup sem a imagem própria do ensaio');
    expect(r.code).toBe(1);
    expect(r.calls).not.toMatch(/ up -d /);
  });

  it('volta sem restaurar a imagem do backup da fase 0 não passa como 6b', () => {
    const r = run({
      script: mutar('write_env f0 "$OLD_IMAGE" "$BACKUP_FASE0"\nverify', 'verify'),
    });
    // continua com a imagem nova, que não grava em daily/
    expect(r.out).toContain('passo 6 (backup da fase 0): backup.sh não gerou um dump novo de finah em daily');
    expect(r.code).toBe(1);
  });

  it('a cópia do dump com dados reais sai do disco logo depois do restore', () => {
    const r = run({ script: mutar('rm -f -- "$WORK_DIR/origem.dump"', ':') });
    expect(r.calls).toContain('DUMP-AINDA-NO-DISCO');
  });
});
