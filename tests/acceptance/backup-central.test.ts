import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

// Testa backup.sh, ensaio.sh e restore.sh com o banco central e várias Famílias usando psql/pg_dump/pg_restore falsos.
// A execução em Postgres + Docker de verdade é coberta no scripts/compose-smoke.sh.

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function createSandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-central-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, 'bin'));
  mkdirSync(path.join(dir, 'backups/daily'), { recursive: true });
  mkdirSync(path.join(dir, 'status'), { recursive: true });

  for (const name of ['backup.sh', 'ensaio.sh', 'restore.sh', 'banco-novo.sh']) {
    const raw = readFileSync(path.join('docker/backup', name), 'utf8');
    const patched = raw
      .replaceAll('/backups', path.join(dir, 'backups'))
      .replaceAll('/tmp/ensaio.lock', path.join(dir, 'ensaio.lock'));
    writeFileSync(path.join(dir, name), patched);
    chmodSync(path.join(dir, name), 0o755);
  }
  for (const sql of ['retrato.sql', 'retrato-tabelas.sql', 'saldos.sql']) {
    writeFileSync(path.join(dir, sql), readFileSync(path.join('docker/backup', sql), 'utf8'));
  }

  const stub = (name: string, body: string) => {
    writeFileSync(path.join(dir, 'bin', name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(dir, 'bin', name), 0o755);
  };

  stub(
    'psql',
    `echo "psql $*" >> "$LOG"
case "$*" in
  *"pg_database where datname"*)
    [ -z "\${FAIL_PG_DB:-}" ] || exit 2
    echo "\${CENTRAL_EXISTS:-1}"
    ;;
  *"to_regclass('public.households')"*)
    echo "\${HAS_HOUSEHOLDS:-1}"
    ;;
  *"from public.households"*)
    [ -z "\${FAIL_HOUSEHOLDS:-}" ] || exit 2
    case "$*" in
      *"status <> 'deleted'"*)
        printf '%b' "\${HOUSEHOLDS_ALL_ROWS:-\${HOUSEHOLDS_ROWS:-finah\\nhh_familia_a\\nhh_familia_b\\n}}"
        ;;
      *)
        printf '%b' "\${HOUSEHOLDS_ROWS:-finah\\nhh_familia_a\\nhh_familia_b\\n}"
        ;;
    esac
    ;;
  *has_database_privilege*)
    echo "\${ABERTO:-f}"
    ;;
  *pg_database_size*)
    echo 1000
    ;;
  *pg_catalog.pg_class*)
    [ -z "\${FAIL_LIST_TABLES:-}" ] || exit 2
    case "$*" in
      *"-d finah_central"* | *"-d finah_central_restore"*) printf 'accounts\\nhouseholds\\n' ;;
      *) printf 'bank_accounts\\nusers\\n' ;;
    esac
    ;;
  *"count(*)"*)
    echo 2
    ;;
  *retrato-tabelas.sql*)
    if [ -n "\${MISSING_CENTRAL_TABLE:-}" ]; then
      echo "tabela public.households 1"
    else
      echo "tabela public.accounts 2"
      echo "tabela public.households 1"
    fi
    ;;
  *retrato.sql*)
    echo "tabela public.users 2"
    echo "conta 1 1000"
    ;;
  *"-v data="*)
    # snapshot do backup.sh: lê stdin, extrai tipo e grava retrato sintético
    stdin="$(cat)"
    echo "snapshot $*" >> "$LOG"
    echo "$stdin" | grep -q 'retrato-tabelas.sql' && echo "SNAP_SQL=retrato-tabelas.sql" >> "$LOG"
    echo "$stdin" | grep -q 'retrato.sql' && echo "SNAP_SQL=retrato.sql" >> "$LOG"
    if [ "$DUMP_DB" = "finah_central" ]; then
      echo "data 2026-12-13"
      echo "tipo central"
      echo "tabela public.accounts 2"
      echo "tabela public.households 1"
    else
      echo "data 2026-12-13"
      echo "tipo familia"
      echo "tabela public.users 2"
      echo "conta 1 1000"
    fi
    echo "dump-$DUMP_DB" > "$DUMP"
    : > "$DUMP.ok"
    ;;
esac`,
  );

  stub(
    'pg_dump',
    `echo "pg_dump $*" >> "$LOG"
for a; do case "$a" in --file=*) echo dump > "\${a#--file=}";; esac; done`,
  );
  stub('pg_restore', 'echo "pg_restore $*" >> "$LOG"');
  stub(
    'age',
    `echo "age $*" >> "$LOG"
while [ "$1" != --output ]; do shift; done
echo cifrado > "$2"`,
  );
  stub('rclone', 'echo "rclone $*" >> "$LOG"');

  const run = (script: string, args: string[] = [], env: Record<string, string> = {}) => {
    const log = path.join(dir, 'calls.log');
    writeFileSync(log, '');
    const res = spawnSync(path.join(dir, script), args, {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
        LOG: log,
        PGDATABASE: 'finah',
        BACKUP_STATUS_FILE: path.join(dir, 'status', 'backup-status.json'),
        DRILL_STATUS_FILE: path.join(dir, 'status', 'restore-drill.json'),
        DRILL_RESERVE_MB: '0',
        ...env,
      },
    });
    return {
      status: res.status ?? 1,
      stdout: res.stdout,
      stderr: res.stderr,
      calls: readFileSync(log, 'utf8'),
    };
  };

  return { dir, run };
}

describe('backup e ensaio com banco central e várias Famílias (EDU-88)', () => {
  it('backup.sh gera dump e retrato para finah_central, finah (sem duplicar) e demais Famílias', () => {
    const { dir, run } = createSandbox();
    const { status, stdout, calls } = run('backup.sh');
    expect(status).toBe(0);
    expect(stdout).toContain('ok (4 banco(s))');

    const daily = readdirSync(path.join(dir, 'backups/daily')).sort();
    const dumps = daily.filter((f) => f.endsWith('.dump'));
    expect(dumps.map((f) => f.replace(/-\d{8}-\d{6}\.dump$/, ''))).toEqual([
      'finah',
      'finah_central',
      'hh_familia_a',
      'hh_familia_b',
    ]);

    const centralRetrato = readFileSync(
      path.join(
        dir,
        'backups/daily',
        dumps.find((f) => f.startsWith('finah_central-'))!.replace('.dump', '.retrato'),
      ),
      'utf8',
    );
    expect(centralRetrato).toContain('tipo central');
    expect(centralRetrato).not.toContain('conta ');

    const famRetrato = readFileSync(
      path.join(
        dir,
        'backups/daily',
        dumps.find((f) => f.startsWith('finah-'))!.replace('.dump', '.retrato'),
      ),
      'utf8',
    );
    expect(famRetrato).toContain('tipo familia');
    expect(famRetrato).toContain('conta 1 1000');

    expect(calls).toContain('SNAP_SQL=retrato-tabelas.sql');
    expect(calls).toContain('SNAP_SQL=retrato.sql');
  });

  it('backup.sh faz retenção por banco e cifra todos os bancos para o off-site', () => {
    const { dir, run } = createSandbox();
    const dailyDir = path.join(dir, 'backups/daily');
    for (const old of [
      'finah_central-20260101-030000.dump',
      'finah_central-20260102-030000.dump',
      'finah-20260101-030000.dump',
    ]) {
      writeFileSync(path.join(dailyDir, old), 'old');
      writeFileSync(path.join(dailyDir, old.replace('.dump', '.retrato')), 'old');
    }

    const { status, calls } = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '2',
      HOUSEHOLDS_ROWS: 'finah\n',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(status).toBe(0);

    const remaining = readdirSync(dailyDir).filter((f) => f.endsWith('.dump'));
    expect(remaining.filter((f) => f.startsWith('finah_central-'))).toHaveLength(2);
    expect(remaining.filter((f) => f.startsWith('finah-'))).toHaveLength(2);

    const offsite = readdirSync(path.join(dir, 'backups/offsite/daily')).filter((f) =>
      f.endsWith('.dump.age'),
    );
    expect(offsite.some((f) => f.startsWith('finah_central-'))).toBe(true);
    expect(offsite.some((f) => f.startsWith('finah-'))).toBe(true);
    expect(calls).toContain('rclone copy');
  });

  it.each([
    ['falha no pg_database', { FAIL_PG_DB: '1' }],
    ['falha ao ler households', { FAIL_HOUSEHOLDS: '1' }],
    ['nome inválido em households', { HOUSEHOLDS_ROWS: 'finah\nbad;name\n' }],
    ['nome reservado em households', { HOUSEHOLDS_ROWS: 'finah\npostgres\n' }],
  ])('backup.sh falha fechado em %s sem gerar dump', (_label, env) => {
    const { dir, run } = createSandbox();
    const { status, calls } = run('backup.sh', [], env);
    expect(status).not.toBe(0);
    expect(calls).not.toContain('pg_dump');
    expect(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')).toContain('"status":"error"');
  });

  it('backup.sh só apaga a sobra de ensaio se nenhuma Família não removida usa o nome', () => {
    const { run } = createSandbox();

    expect(run('backup.sh').calls).toContain('drop database if exists "finah_ensaio"');

    const emPreparo = run('backup.sh', [], { HOUSEHOLDS_ALL_ROWS: 'finah\nfinah_ensaio\n' });
    expect(emPreparo.status).toBe(0);
    expect(emPreparo.calls).not.toContain('drop database');
  });

  it('ensaio.sh sem argumento testa central e todas as Famílias e grava ok', () => {
    const { dir, run } = createSandbox();
    expect(run('backup.sh').status).toBe(0);

    const { status, stdout } = run('ensaio.sh');
    expect(status).toBe(0);
    expect(stdout).toContain('finah_central tabelas: 2 conferidas, passou');
    expect(stdout).toContain('finah saldos: 1 conferidos, passou');
    expect(stdout).toContain('hh_familia_a saldos: 1 conferidos, passou');
    expect(stdout).toContain('hh_familia_b saldos: 1 conferidos, passou');
    expect(stdout).toContain('PASSOU');
    expect(readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8')).toContain('"status":"ok"');
  });

  it('ensaio.sh falha se o dump do finah_central não existir', () => {
    const { dir, run } = createSandbox();
    expect(run('backup.sh', [], { HOUSEHOLDS_ROWS: 'finah\n' }).status).toBe(0);
    const dailyDir = path.join(dir, 'backups/daily');
    for (const f of readdirSync(dailyDir).filter((n) => n.startsWith('finah_central-'))) {
      rmSync(path.join(dailyDir, f));
    }

    const { status, stdout } = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: 'finah\n' });
    expect(status).toBe(1);
    expect(stdout).toContain('nenhum backup local encontrado (finah_central)');
    expect(stdout).toContain('FALHOU');
  });

  it('ensaio.sh falha quando falta uma tabela no dump restaurado do finah_central', () => {
    const { run } = createSandbox();
    expect(run('backup.sh', [], { HOUSEHOLDS_ROWS: 'finah\n' }).status).toBe(0);

    const { status, stdout, calls } = run('ensaio.sh', [], {
      HOUSEHOLDS_ROWS: 'finah\n',
      MISSING_CENTRAL_TABLE: '1',
    });
    expect(status).toBe(1);
    expect(stdout).toContain('finah_central public.accounts: retrato 2 linhas, tabela ausente, falhou');
    expect(calls).toContain('drop database if exists "finah_ensaio" with (force)');
  });

  it('ensaio.sh não apaga finah_ensaio quando ele aparece na lista ou quando listar_bancos falha', () => {
    const { run } = createSandbox();

    const colisao = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: 'finah\nfinah_ensaio\n' });
    expect(colisao.status).toBe(1);
    expect(colisao.stdout).toContain('nenhum banco listado pode se chamar finah_ensaio');
    expect(colisao.calls).not.toContain('drop database');

    const falhaLista = run('ensaio.sh', [], { FAIL_HOUSEHOLDS: '1' });
    expect(falhaLista.status).toBe(1);
    expect(falhaLista.stdout).toContain('não consegui listar os bancos');
    expect(falhaLista.calls).not.toContain('drop database');
  });

  it('restore.sh aceita latest:finah_central, compara tabelas do central e recusa sobrescrever bancos ativos', () => {
    const { dir, run } = createSandbox();
    const bkp = run('backup.sh');
    expect(bkp.status).toBe(0);
    expect(bkp.calls).toContain("status in ('active', 'blocked')");

    const ok = run('restore.sh', ['latest:finah_central', 'finah_central_restore']);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('comparado com "finah_central"');
    expect(ok.stdout).toContain('accounts');
    expect(ok.stdout).toContain('households');
    expect(ok.stdout).not.toContain('users');
    expect(ok.calls).toContain("status <> 'deleted'");

    for (const live of ['finah', 'finah_central', 'hh_familia_a']) {
      const blocked = run('restore.sh', ['latest', live]);
      expect(blocked.status).toBe(1);
      expect(blocked.calls).not.toContain('pg_restore');
      expect(blocked.calls).not.toContain('drop database');
    }

    const prov = run('restore.sh', ['latest', 'hh_em_preparo'], {
      HOUSEHOLDS_ALL_ROWS: 'finah\nhh_em_preparo\n',
    });
    expect(prov.status).toBe(1);
    expect(prov.calls).not.toContain('pg_restore');
    expect(prov.calls).not.toContain('drop database');

    const listErr = run('restore.sh', ['latest:finah_central', 'finah_central_restore'], {
      FAIL_LIST_TABLES: '1',
    });
    expect(listErr.status).toBe(1);
    expect(listErr.stdout).toContain('não consegui listar tabelas');

    expect(existsSync(path.join(dir, 'status/backup-status.json'))).toBe(true);
  });
});
