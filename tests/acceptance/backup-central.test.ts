import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

// Testa backup.sh, ensaio.sh e restore.sh com o banco central, Famílias em pastas separadas
// (/backups/central e /backups/households/<uuid>) e retenção remota segura (EDU-88, EDU-92 e EDU-93),
// usando psql/pg_dump/pg_restore/age/rclone simulados. A execução real em Postgres/rclone/Docker fica em compose-smoke.sh.

const HH_1 = '11111111-1111-4111-8111-111111111111';
const HH_A = '22222222-2222-4222-8222-222222222222';
const HH_B = '33333333-3333-4333-8333-333333333333';
const DEFAULT_ROWS = `${HH_1}|finah\n${HH_A}|hh_familia_a\n${HH_B}|hh_familia_b\n`;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function walkFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out.sort();
}

function writeAgedFile(filePath: string, content: string, ageDays: number) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
  const when = new Date(Date.now() - ageDays * 86_400_000);
  utimesSync(filePath, when, when);
}

function createSandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-central-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, 'bin'));
  mkdirSync(path.join(dir, 'backups'), { recursive: true });
  mkdirSync(path.join(dir, 'status'), { recursive: true });
  mkdirSync(path.join(dir, 'remote'), { recursive: true });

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

  const realDate = execFileSync('sh', ['-c', 'command -v date'], { encoding: 'utf8' }).trim();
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
        printf '%b' "\${HOUSEHOLDS_ALL_ROWS:-\${HOUSEHOLDS_ROWS:-${DEFAULT_ROWS}}}"
        ;;
      *)
        printf '%b' "\${HOUSEHOLDS_ROWS:-${DEFAULT_ROWS}}"
        ;;
    esac
    ;;
  *has_database_privilege*)
    if [ -n "\${ABERTO_ADMIN:-}" ]; then
      case "$*" in
        *"finah_admin"*) echo t ;;
        *) echo f ;;
      esac
    else
      echo "\${ABERTO:-f}"
    fi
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
    cur="$(cat "$LAST_RESTORED" 2>/dev/null || true)"
    if [ -n "\${FAIL_SALDO_DB:-}" ] && [ "$cur" = "$FAIL_SALDO_DB" ]; then
      echo "conta 1 987654326"
    else
      echo "conta 1 987654321"
    fi
    ;;
  *"-v data="*)
    # snapshot do backup.sh: lê stdin, extrai tipo e grava retrato sintético
    stdin="$(cat)"
    echo "snapshot $*" >> "$LOG"
    echo "$stdin" | grep -q 'retrato-tabelas.sql' && echo "SNAP_SQL=retrato-tabelas.sql" >> "$LOG"
    echo "$stdin" | grep -q 'retrato.sql' && echo "SNAP_SQL=retrato.sql" >> "$LOG"
    if [ -n "\${FAIL_DUMP_DB:-}" ] && [ "$DUMP_DB" = "$FAIL_DUMP_DB" ]; then
      exit 2
    fi
    if [ "$DUMP_DB" = "finah_central" ]; then
      echo "data 2026-12-13"
      echo "tipo central"
      echo "tabela public.accounts 2"
      echo "tabela public.households 1"
    else
      echo "data 2026-12-13"
      echo "tipo familia"
      echo "tabela public.users 2"
      echo "conta 1 987654321"
    fi
    echo "dump-$DUMP_DB" > "$DUMP"
    : > "$DUMP.ok"
    ;;
esac`,
  );

  stub(
    'pg_dump',
    `echo "pg_dump $*" >> "$LOG"
db=""
for a; do
  case "$a" in
    --dbname=*) db="\${a#--dbname=}" ;;
  esac
done
if [ -n "\${FAIL_DUMP_DB:-}" ] && [ "$db" = "$FAIL_DUMP_DB" ]; then
  exit 1
fi
for a; do case "$a" in --file=*) echo "dump-$db" > "\${a#--file=}";; esac; done`,
  );

  stub(
    'pg_restore',
    `echo "pg_restore PGOPTIONS=\${PGOPTIONS:-} $*" >> "$LOG"
case "$*" in
  *"--list "*)
    if [ -n "\${FAIL_VALIDATE_DB:-}" ]; then
      case "$*" in
        *"/$FAIL_VALIDATE_DB-"*) exit 1 ;;
      esac
    fi
    exit 0
    ;;
esac
for a; do last="$a"; done
base="$(basename "$last")"
db="\${base%%-*}"
echo "$db" > "$LAST_RESTORED"
if [ -n "\${FAIL_RESTORE_DB:-}" ] && [ "$db" = "$FAIL_RESTORE_DB" ]; then
  echo "erro com segredo@exemplo.test saldo 987654321 senha-falsa-123" >&2
  exit 1
fi`,
  );

  stub(
    'age',
    `echo "age $*" >> "$LOG"
if [ -n "\${FAIL_AGE_DB:-}" ]; then
  case "$*" in *"/$FAIL_AGE_DB-"*) falha=1 ;; esac
fi
while [ "$1" != --output ]; do shift; done
echo cifrado > "$2" # na falha, o arquivo fica pela metade
[ -z "\${falha:-}" ]`,
  );

  // Stub realista do rclone: suporta copy, lsf (--format tsp) e delete (--filter-from + --min-age) sobre $REMOTE_DIR.
  stub(
    'rclone',
    `echo "rclone $*" >> "$LOG"
[ -z "\${RCLONE_EXIT:-}" ] || exit "$RCLONE_EXIT"
cmd="$1"
shift
map_remote() {
  raw="$1"
  sub="\${raw#gdrive:finah-backups}"
  sub="\${sub#/}"
  if [ -z "$sub" ]; then
    printf '%s\\n' "$REMOTE_DIR"
  else
    printf '%s/%s\\n' "$REMOTE_DIR" "$sub"
  fi
}
case "$cmd" in
  copy)
    src="$1"
    dst="$2"
    if [ -n "\${FAIL_RCLONE_COPY:-}" ]; then
      case "$dst" in *"$FAIL_RCLONE_COPY"*) exit 3 ;; esac
    fi
    if [ -z "\${RCLONE_SKIP_COPY_WRITE:-}" ]; then
      dest_local="$(map_remote "$dst")"
      mkdir -p "$dest_local"
      cp -a "$src"/. "$dest_local"/
    fi
    if [ -n "\${RCLONE_WIPE_LOCAL:-}" ]; then
      find "$src" -type f -name '*.dump.age' -delete
    fi
    ;;
  lsf)
    for a; do target="$a"; done
    if [ -n "\${FAIL_RCLONE_LSF:-}" ]; then
      case "$target" in *"$FAIL_RCLONE_LSF"*) exit 3 ;; esac
    fi
    if [ -n "\${RCLONE_LSF_RAW:-}" ]; then
      printf '%b' "$RCLONE_LSF_RAW"
      exit 0
    fi
    dest_local="$(map_remote "$target")"
    [ -d "$dest_local" ] || exit 0
    find "$dest_local" -type f -name '*.dump.age' | sort | while read -r f; do
      rel="\${f#"$dest_local"/}"
      sz="$(stat -c '%s' "$f")"
      ep="$(stat -c '%Y' "$f")"
      mt="$(date -d "@$ep" '+%Y-%m-%d %H:%M:%S')"
      printf '%s|%s|%s\\n' "$mt" "$sz" "$rel"
    done
    ;;
  delete)
    target="$1"
    shift
    filter_file=""
    min_age=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --filter-from) filter_file="$2"; shift 2 ;;
        --min-age) min_age="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    if [ -n "\${FAIL_RCLONE_DELETE:-}" ]; then
      case "$target" in *"$FAIL_RCLONE_DELETE"*) exit 3 ;; esac
    fi
    dest_local="$(map_remote "$target")"
    if [ -n "$filter_file" ] && [ -f "$filter_file" ]; then
      echo "FILTER_CONTENT $(tr '\\n' ';' < "$filter_file")" >> "$LOG"
      while IFS= read -r rule; do
        case "$rule" in
          '+ /'*)
            rel="\${rule#+ /}"
            f="$dest_local/$rel"
            if [ -f "$f" ]; then
              if [ -n "$min_age" ]; then
                days="\${min_age%d}"
                now="$(date +%s)"
                ep="$(stat -c '%Y' "$f")"
                if [ $((now - ep)) -ge $((days * 86400)) ]; then
                  rm -f "$f"
                  echo "DELETED $target/$rel" >> "$LOG"
                fi
              else
                rm -f "$f"
                echo "DELETED $target/$rel" >> "$LOG"
              fi
            fi
            ;;
        esac
      done < "$filter_file"
      if ! grep -qx -- '- \\*' "$filter_file"; then
        find "$dest_local" -type f -mtime +"\${min_age%d}" -print -delete | sed 's/^/DELETED /' >> "$LOG"
      fi
    fi
    ;;
  *)
    echo "rclone subcomando inesperado: $cmd" >&2
    exit 99
    ;;
esac`,
  );
  // Falha de um passo do próprio script em um banco só: FAIL_MV, FAIL_CP, FAIL_CHMOD e FAIL_RM são padrões dos argumentos.
  for (const cmd of ['mv', 'cp', 'chmod', 'rm']) {
    const real = execFileSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).trim();
    const falha = `FAIL_${cmd.toUpperCase()}`;
    stub(
      cmd,
      `if [ -n "\${${falha}:-}" ]; then\n  case "$*" in $${falha}) exit 1 ;; esac\nfi\nexec ${real} "$@"`,
    );
  }
  // Dia da semana fixo (quarta), para a cópia semanal não depender do dia em que o teste roda.
  stub('date', `[ "$1" != +%u ] || { echo "\${DOW:-3}"; exit 0; }\nexec ${realDate} "$@"`);

  const run = (script: string, args: string[] = [], env: Record<string, string> = {}) => {
    const log = path.join(dir, 'calls.log');
    writeFileSync(log, '');
    const lastRestored = path.join(dir, 'last-restored');
    rmSync(lastRestored, { force: true });
    const res = spawnSync(path.join(dir, script), args, {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
        LOG: log,
        LAST_RESTORED: lastRestored,
        REMOTE_DIR: path.join(dir, 'remote'),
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

describe('backup, retenção remota e ensaio por Família (EDU-88, EDU-92 e EDU-93)', () => {
  it('backup.sh gera dump e retrato em central/ e households/<uuid>/ com 0700/0600 (F2)', () => {
    const { dir, run } = createSandbox();
    const { status, stdout, calls } = run('backup.sh');
    expect(status).toBe(0);
    expect(stdout).toContain('ok (4 banco(s))');

    const centralDaily = path.join(dir, 'backups/central/daily');
    const hh1Daily = path.join(dir, `backups/households/${HH_1}/daily`);
    const hhADaily = path.join(dir, `backups/households/${HH_A}/daily`);
    const hhBDaily = path.join(dir, `backups/households/${HH_B}/daily`);

    expect(readdirSync(centralDaily).filter((f) => f.endsWith('.dump'))).toEqual([
      expect.stringMatching(/^finah_central-\d{8}-\d{6}\.dump$/),
    ]);
    expect(readdirSync(hh1Daily).filter((f) => f.endsWith('.dump'))).toEqual([
      expect.stringMatching(/^finah-\d{8}-\d{6}\.dump$/),
    ]);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.dump'))).toEqual([
      expect.stringMatching(/^hh_familia_a-\d{8}-\d{6}\.dump$/),
    ]);
    expect(readdirSync(hhBDaily).filter((f) => f.endsWith('.dump'))).toEqual([
      expect.stringMatching(/^hh_familia_b-\d{8}-\d{6}\.dump$/),
    ]);
    // Nenhuma pasta legacy criada quando Família 1 já está em households.
    expect(existsSync(path.join(dir, 'backups/daily'))).toBe(false);

    // Permissões 0700 nas pastas e 0600 nos arquivos.
    for (const d of [
      path.join(dir, 'backups/central'),
      centralDaily,
      path.join(dir, 'backups/households'),
      path.join(dir, `backups/households/${HH_1}`),
      hh1Daily,
    ]) {
      expect(statSync(d).mode & 0o777).toBe(0o700);
    }
    for (const f of walkFiles(path.join(dir, 'backups'))) {
      expect(statSync(f).mode & 0o777).toBe(0o600);
    }

    const centralDump = readdirSync(centralDaily).find((f) => f.endsWith('.dump'))!;
    const centralRetrato = readFileSync(
      path.join(centralDaily, centralDump.replace('.dump', '.retrato')),
      'utf8',
    );
    expect(centralRetrato).toContain('tipo central');
    expect(centralRetrato).not.toContain('conta ');

    const famDump = readdirSync(hh1Daily).find((f) => f.endsWith('.dump'))!;
    const famRetrato = readFileSync(path.join(hh1Daily, famDump.replace('.dump', '.retrato')), 'utf8');
    expect(famRetrato).toContain('tipo familia');
    expect(famRetrato).toContain('conta 1 987654321');

    expect(calls).toContain('SNAP_SQL=retrato-tabelas.sql');
    expect(calls).toContain('SNAP_SQL=retrato.sql');
  });

  it('uuid_valido, remoto_valido e subpasta_remota_valida recusam raiz, vazio e traversal (F2, K1, K5)', () => {
    const helper = path.resolve('docker/backup/banco-novo.sh');
    const check = (fn: string, val: string) => {
      try {
        execFileSync('sh', ['-c', `. "${helper}"; ${fn} "$1"`, '_', val], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    };

    expect(check('uuid_valido', HH_1)).toBe(true);
    expect(check('uuid_valido', '01234567-89ab-cdef-0123-456789abcdef')).toBe(true);
    for (const bad of [
      '',
      '../etc',
      '../../backups',
      `${HH_1}/../x`,
      '11111111-1111-4111-8111-11111111111A',
      '11111111-1111-4111-8111-11111111111g',
      '11111111-1111-4111-8111-11111111111',
      '11111111-1111-4111-8111-1111111111111',
      '1111111--1111-4111-8111-111111111111',
      `${HH_1}\n`,
      '11111111-1111-4111-8111-11111111111*',
    ]) {
      expect(check('uuid_valido', bad), `uuid_valido deveria recusar ${JSON.stringify(bad)}`).toBe(false);
    }

    for (const good of [
      'gdrive:finah-backups',
      'b2:bucket/sub',
      '/tmp/offsite-smoke',
      'gdrive:finah-backups/',
    ]) {
      expect(check('remoto_valido', good), `remoto_valido deveria aceitar ${good}`).toBe(true);
    }
    for (const bad of [
      '',
      '/',
      '///',
      '.',
      '..',
      './backups',
      '/tmp/../etc',
      'gdrive:',
      'gdrive:/',
      'gdrive:.',
      'gdrive:..',
      'gdrive:finah/../outro',
      '-flag',
      'gdrive:com espaco',
      'gdrive:a*b',
    ]) {
      expect(check('remoto_valido', bad), `remoto_valido deveria recusar ${JSON.stringify(bad)}`).toBe(false);
    }

    expect(check('subpasta_remota_valida', 'central')).toBe(true);
    expect(check('subpasta_remota_valida', `households/${HH_1}`)).toBe(true);
    for (const bad of ['', '.', '/', '..', 'daily', 'households', 'households/..', `households/${HH_1}/..`]) {
      expect(check('subpasta_remota_valida', bad)).toBe(false);
    }
  });

  it.each([
    ['falha no pg_database', { FAIL_PG_DB: '1' }],
    ['falha ao ler households', { FAIL_HOUSEHOLDS: '1' }],
    ['household_id com ..', { HOUSEHOLDS_ROWS: `${HH_1}|finah\n../escape|hh_familia_a\n` }],
    ['household_id com /', { HOUSEHOLDS_ROWS: `${HH_1}|finah\nfoo/bar|hh_familia_a\n` }],
    [
      'household_id maiúsculo',
      { HOUSEHOLDS_ROWS: `${HH_1}|finah\n22222222-2222-4222-8222-22222222222A|hh_familia_a\n` },
    ],
    ['household_id duplicado', { HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_1}|hh_familia_a\n` }],
    ['db_name duplicado', { HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|finah\n` }],
    ['db_name inválido em households', { HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|bad;name\n` }],
    ['db_name reservado em households', { HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|postgres\n` }],
    ['db_name igual a finah_central', { HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|finah_central\n` }],
    ['linha sem separador', { HOUSEHOLDS_ROWS: `${HH_1}|finah\nsem_separador\n` }],
    ['REMOTE_RETENTION_DAYS=13 (< 14)', { REMOTE_RETENTION_DAYS: '13' }],
    ['REMOTE_RETENTION_DAYS=0', { REMOTE_RETENTION_DAYS: '0' }],
    ['REMOTE_RETENTION_DAYS=abc', { REMOTE_RETENTION_DAYS: 'abc' }],
    ['REMOTE_RETENTION_DAYS vazio', { REMOTE_RETENTION_DAYS: '' }],
  ])(
    'backup.sh falha fechado em %s sem criar pastas de Família nem chamar rclone (F2, K1, K3)',
    (_label, env) => {
      const { dir, run } = createSandbox();
      const { status, calls } = run('backup.sh', [], {
        RCLONE_REMOTE: 'gdrive:finah-backups',
        BACKUP_AGE_RECIPIENT: 'age1teste',
        ...env,
      });
      expect(status).not.toBe(0);
      expect(existsSync(path.join(dir, 'backups/households'))).toBe(false);
      expect(calls).not.toContain('pg_dump');
      expect(calls).not.toContain('rclone');
      expect(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')).toContain('"status":"error"');
    },
  );

  it.each([
    ['raiz /', '/'],
    ['ponto .', '.'],
    ['traversal ..', 'gdrive:finah/../outro'],
    ['sem caminho', 'gdrive:'],
    ['raiz remota', 'gdrive:/'],
  ])(
    'RCLONE_REMOTE %s: faz todas as cópias locais, não cifra nem envia nem poda, sai com 1 (K3, K1)',
    (_label, remoto) => {
      const { dir, run } = createSandbox();
      const { status, calls } = run('backup.sh', [], {
        RCLONE_REMOTE: remoto,
        BACKUP_AGE_RECIPIENT: 'age1teste',
      });
      expect(status).toBe(1);
      expect(walkFiles(path.join(dir, 'backups')).filter((f) => f.endsWith('.dump'))).toHaveLength(4);
      expect(walkFiles(path.join(dir, 'backups/offsite'))).toEqual([]);
      expect(calls).not.toMatch(/^(age|rclone) /m);
      const st = JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(st).toMatchObject({ status: 'error', local: 'ok', offsite: 'error' });
    },
  );

  it.each([
    [
      'sem BACKUP_AGE_RECIPIENT',
      { BACKUP_AGE_RECIPIENT: '' },
      'RCLONE_REMOTE definido sem BACKUP_AGE_RECIPIENT',
      0,
    ],
    // O central é o primeiro alvo: chave inválida falha logo nele.
    [
      'com chave inválida',
      { BACKUP_AGE_RECIPIENT: 'age1invalida', FAIL_AGE_DB: 'finah_central' },
      'a cifra de finah_central falhou',
      0,
    ],
    [
      'com falha na cifra só do 2º banco',
      { BACKUP_AGE_RECIPIENT: 'age1teste', FAIL_AGE_DB: 'finah' },
      'a cifra de finah falhou',
      1,
    ],
  ])(
    'off-site %s: faz todas as cópias locais, não envia nada e sai com erro (EDU-182)',
    (_label, env, erro, cifradas) => {
      const { dir, run } = createSandbox();
      const statusFile = path.join(dir, 'status/backup-status.json');
      writeFileSync(
        statusFile,
        '{"status":"ok","timestamp":1700000000,"offsite":"ok","last_ok":1700000000}\n',
      );

      const { status, stdout, calls } = run('backup.sh', [], {
        RCLONE_REMOTE: 'gdrive:finah-backups',
        ...env,
      });

      // 1 e não 75: o deploy para em vez de só avisar.
      expect(status).toBe(1);
      expect(stdout).toContain(erro);
      for (const [pasta, db] of [
        ['central', 'finah_central'],
        [`households/${HH_1}`, 'finah'],
        [`households/${HH_A}`, 'hh_familia_a'],
        [`households/${HH_B}`, 'hh_familia_b'],
      ]) {
        expect(readdirSync(path.join(dir, 'backups', pasta!, 'daily')).sort()).toEqual([
          expect.stringMatching(new RegExp(`^${db}-\\d{8}-\\d{6}\\.dump$`)),
          expect.stringMatching(new RegExp(`^${db}-\\d{8}-\\d{6}\\.retrato$`)),
        ]);
      }

      // Nada enviado, nada sem cifra na pasta de envio e nenhuma sobra pela metade.
      const preparadas = walkFiles(path.join(dir, 'backups/offsite'));
      expect(preparadas).toHaveLength(cifradas);
      expect(preparadas.every((f) => f.endsWith('.dump.age'))).toBe(true);
      expect(walkFiles(path.join(dir, 'backups')).filter((f) => f.includes('.partial'))).toEqual([]);
      expect(calls).not.toMatch(/^rclone /m);

      // O alarme toca e o último sucesso não avança.
      expect(JSON.parse(readFileSync(statusFile, 'utf8'))).toMatchObject({
        status: 'error',
        offsite: 'error',
        last_ok: 1700000000,
      });
    },
  );

  it.each([
    ['outro começo', 'valorinventado188'],
    ['começo certo no meio', 'xage1valorinventado188'],
    ['letra maiúscula', 'age1ValorInventado188'],
    ['começo em maiúsculas', 'AGE1VALORINVENTADO188'],
    ['hífen', 'age1valor-inventado188'],
    ['espaço no fim', 'age1valorinventado188 '],
    ['quebra de linha', 'age1valorinventado188\nage1outroinventado188'],
    ['letra com acento', 'age1valorinventádo188'],
    ['só o começo', 'age1'],
  ])(
    'chave fora do formato (%s): copia todos os bancos, não cifra nem envia, sai com 1 e não mostra o valor (EDU-188)',
    (_label, chave) => {
      const { dir, run } = createSandbox();
      const { status, stdout, stderr, calls } = run('backup.sh', [], {
        RCLONE_REMOTE: 'gdrive:finah-backups',
        BACKUP_AGE_RECIPIENT: chave,
      });
      expect(status).toBe(1);
      expect(stdout).toContain('BACKUP_AGE_RECIPIENT fora do formato');
      // "age1" sozinho faz parte da própria mensagem de ajuda; os outros valores não podem aparecer nem em parte.
      expect(`${stdout}${stderr}`).not.toMatch(/inventa|inventá/i);
      expect(calls).not.toMatch(/^(age|rclone) /m);
      expect(walkFiles(path.join(dir, 'backups')).filter((f) => f.endsWith('.dump'))).toHaveLength(4);
      expect(walkFiles(path.join(dir, 'backups/offsite'))).toEqual([]);
      expect(JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8'))).toMatchObject({
        status: 'error',
        offsite: 'error',
      });
    },
  );

  it('falha de cifra em um banco: nenhuma retenção das cópias cifradas roda em nenhum alvo (EDU-182, K3)', () => {
    const { dir, run } = createSandbox();
    const offsite = path.join(dir, 'backups/offsite');
    const antigas = (pasta: string, db: string) => {
      const daily = path.join(offsite, pasta, 'daily');
      mkdirSync(daily, { recursive: true });
      const nomes = ['20260101', '20260102'].map((d) => `${db}-${d}-030000.dump.age`);
      for (const nome of nomes) writeFileSync(path.join(daily, nome), 'old');
      return { daily, nomes };
    };
    const central = antigas('central', 'finah_central');
    const hh1 = antigas(`households/${HH_1}`, 'finah');
    const hhA = antigas(`households/${HH_A}`, 'hh_familia_a');

    const { status, calls } = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '1',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      FAIL_AGE_DB: 'finah',
    });
    expect(status).toBe(1);
    expect(calls).not.toMatch(/^rclone /m);
    // O central cifrou (ganhou a cópia nova), mas com a cifra de outro banco falha nada é podado (K3): as antigas ficam em todos.
    const novas = readdirSync(central.daily).filter((n) => !central.nomes.includes(n));
    expect(novas).toHaveLength(1);
    expect(readdirSync(central.daily).sort()).toEqual([...central.nomes, ...novas].sort());
    expect(readdirSync(hh1.daily).sort()).toEqual(hh1.nomes);
    expect(readdirSync(hhA.daily).sort()).toEqual(hhA.nomes);
  });

  it('com a chave certa, falha só no envio sai com 75 e mantém as cópias locais e cifradas (EDU-182)', () => {
    const { dir, run } = createSandbox();
    const { status, calls } = run('backup.sh', [], {
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      RCLONE_EXIT: '1',
    });
    expect(status).toBe(75);
    expect(calls.match(/^rclone copy /gm)).toHaveLength(4);
    const arquivos = walkFiles(path.join(dir, 'backups'));
    expect(arquivos.filter((f) => f.endsWith('.dump'))).toHaveLength(4);
    expect(arquivos.filter((f) => f.endsWith('.dump.age'))).toHaveLength(4);
    expect(JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8'))).toMatchObject({
      status: 'error',
      offsite: 'error',
      last_ok: null,
    });
  });

  it('domingo mantém a cópia semanal de cada banco, local e cifrada (EDU-182)', () => {
    const { dir, run } = createSandbox();
    const semanais = (raiz: string) => walkFiles(path.join(dir, raiz)).filter((f) => f.includes('/weekly/'));

    const semChave = run('backup.sh', [], {
      DOW: '7',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: '',
    });
    expect(semChave.status).toBe(1);
    expect(semanais('backups/offsite')).toEqual([]);
    expect(semanais('backups')).toHaveLength(4);
    rmSync(path.join(dir, 'backups'), { recursive: true });

    const ok = run('backup.sh', [], {
      DOW: '7',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(ok.status).toBe(0);
    const cifradas = semanais('backups/offsite');
    expect(cifradas).toHaveLength(4);
    expect(cifradas.every((f) => f.endsWith('.dump.age'))).toBe(true);
    const locais = semanais('backups').filter((f) => !cifradas.includes(f));
    expect(locais).toHaveLength(4);
    expect(locais.every((f) => f.endsWith('.dump'))).toBe(true);
  });

  // Cada banco e a pasta dele; o central é sempre o primeiro da fila.
  const CENTRAL = ['central', 'finah_central'] as const;
  const FAMILIA_1 = [`households/${HH_1}`, 'finah'] as const;
  const FAMILIA_A = [`households/${HH_A}`, 'hh_familia_a'] as const;
  const FAMILIA_B = [`households/${HH_B}`, 'hh_familia_b'] as const;
  const UMA_FAMILIA = { HOUSEHOLDS_ROWS: `${HH_1}|finah\n` };
  // Banco principal ainda fora de households: a cópia dele fica na raiz.
  const SEM_REGISTRO = { HAS_HOUSEHOLDS: '0' };
  const LEGADO = ['.', 'finah'] as const;

  it.each([
    ['dump do central, 1 Família', CENTRAL, [FAMILIA_1], { ...UMA_FAMILIA, FAIL_DUMP_DB: 'finah_central' }],
    [
      'validação do central, 1 Família',
      CENTRAL,
      [FAMILIA_1],
      { ...UMA_FAMILIA, FAIL_VALIDATE_DB: 'finah_central' },
    ],
    [
      'dump do central, banco principal ainda sem registro',
      CENTRAL,
      [LEGADO],
      { ...SEM_REGISTRO, FAIL_DUMP_DB: 'finah_central' },
    ],
    [
      'dump do central, 3 Famílias',
      CENTRAL,
      [FAMILIA_1, FAMILIA_A, FAMILIA_B],
      { FAIL_DUMP_DB: 'finah_central' },
    ],
    [
      'validação do central, 3 Famílias',
      CENTRAL,
      [FAMILIA_1, FAMILIA_A, FAMILIA_B],
      { FAIL_VALIDATE_DB: 'finah_central' },
    ],
    [
      'dump de uma Família do meio',
      FAMILIA_A,
      [CENTRAL, FAMILIA_1, FAMILIA_B],
      { FAIL_DUMP_DB: 'hh_familia_a' },
    ],
    [
      'gravação do retrato',
      CENTRAL,
      [FAMILIA_1],
      { ...UMA_FAMILIA, FAIL_MV: '*finah_central-*.retrato.partial*' },
    ],
    ['gravação do dump', CENTRAL, [FAMILIA_1], { ...UMA_FAMILIA, FAIL_MV: '*finah_central-*.dump.partial*' }],
    ['preparo das pastas', CENTRAL, [FAMILIA_1], { ...UMA_FAMILIA, FAIL_CHMOD: '700 */central/daily *' }],
  ] as const)(
    'falha em um banco (%s): os outros são copiados, cifrados e enviados; sai com 1 (EDU-184)',
    (_label, [pastaFalha, dbFalha], bons, env) => {
      const { dir, run } = createSandbox();
      const statusFile = path.join(dir, 'status/backup-status.json');
      writeFileSync(
        statusFile,
        '{"status":"ok","timestamp":1700000000,"offsite":"ok","last_ok":1700000000}\n',
      );
      // Cópias anteriores do banco que falha, acima do limite da retenção: têm de continuar todas.
      const anteriores = ['20260101', '20260102', '20260103'].map((d) => `${dbFalha}-${d}-030000.dump`);
      const semear = (raiz: string, nomes: string[]) => {
        const daily = path.join(dir, 'backups', raiz, pastaFalha, 'daily');
        mkdirSync(daily, { recursive: true });
        for (const nome of nomes) writeFileSync(path.join(daily, nome), 'old');
        return daily;
      };
      const localFalha = semear('.', anteriores);
      const cifradasAnteriores = anteriores.map((n) => `${n}.age`);
      const offsiteFalha = semear('offsite', cifradasAnteriores);

      const { status, stdout, calls } = run('backup.sh', [], {
        BACKUP_KEEP_DAILY: '1',
        RCLONE_REMOTE: 'gdrive:finah-backups',
        BACKUP_AGE_RECIPIENT: 'age1teste',
        ...env,
      });

      expect(status).toBe(1);
      expect(stdout).toMatch(new RegExp(`ERRO: .*\\(${dbFalha}\\)`));
      expect(stdout).toContain(`1 banco(s) falharam (${bons.length} concluído(s))`);
      for (const [pasta, db] of bons) {
        const daily = readdirSync(path.join(dir, 'backups', pasta, 'daily'));
        expect(daily.filter((f) => f.startsWith(`${db}-`) && f.endsWith('.dump'))).toHaveLength(1);
        expect(readdirSync(path.join(dir, 'backups/offsite', pasta, 'daily'))).toEqual([
          expect.stringMatching(new RegExp(`^${db}-\\d{8}-\\d{6}\\.dump\\.age$`)),
        ]);
      }
      expect(calls.match(/^rclone copy /gm)).toHaveLength(bons.length);

      // O banco que falhou não ganha cópia, não passa pela retenção e não deixa sobra.
      expect(readdirSync(localFalha).filter((f) => f.endsWith('.dump'))).toEqual(anteriores);
      expect(readdirSync(offsiteFalha)).toEqual(cifradasAnteriores);
      expect(walkFiles(path.join(dir, 'backups')).filter((f) => f.includes('.partial'))).toEqual([]);

      // O alarme toca e o último sucesso não avança, mesmo com o envio dos outros certo.
      expect(JSON.parse(readFileSync(statusFile, 'utf8'))).toMatchObject({
        status: 'error',
        offsite: 'ok',
        last_ok: 1700000000,
      });
    },
  );

  it('falha na cópia semanal do central não impede a das Famílias e sai com 1 (EDU-184)', () => {
    const { dir, run } = createSandbox();
    const { status, stdout } = run('backup.sh', [], { DOW: '7', FAIL_CP: '*finah_central-*' });
    expect(status).toBe(1);
    expect(stdout).toContain('cópia semanal falhou (finah_central)');
    const semanais = walkFiles(path.join(dir, 'backups')).filter((f) => f.includes('/weekly/'));
    expect(semanais).toHaveLength(3);
  });

  it('falha ao remover cópia antiga do central não impede os outros bancos e sai com 1 (EDU-184)', () => {
    const { dir, run } = createSandbox();
    const daily = path.join(dir, 'backups/central/daily');
    mkdirSync(daily, { recursive: true });
    writeFileSync(path.join(daily, 'finah_central-20260101-030000.dump'), 'old');
    const { status, stdout } = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '1',
      FAIL_RM: '*finah_central-20260101-*',
    });
    expect(status).toBe(1);
    expect(stdout).toContain('não consegui remover cópias antigas (finah_central)');
    expect(stdout).toContain('1 banco(s) falharam (3 concluído(s))');
  });

  it.each([
    ['o envio também falha', { RCLONE_EXIT: '1' }, 3],
    ['a cifra de outro banco falha', { FAIL_AGE_DB: 'finah' }, 0],
    ['falta a chave de cifra', { BACKUP_AGE_RECIPIENT: '' }, 0],
    ['a chave de cifra está fora do formato', { BACKUP_AGE_RECIPIENT: 'valor-inventado' }, 0],
  ])('falha no dump do central e %s: sai com 1, nunca 75 (EDU-184)', (_label, env, envios) => {
    const { dir, run } = createSandbox();
    const { status, calls } = run('backup.sh', [], {
      FAIL_DUMP_DB: 'finah_central',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      ...env,
    });
    expect(status).toBe(1);
    expect(calls.match(/^rclone /gm) ?? []).toHaveLength(envios);
    expect(walkFiles(path.join(dir, 'backups')).filter((f) => f.endsWith('.dump'))).toHaveLength(3);
    expect(JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8'))).toMatchObject({
      status: 'error',
      offsite: 'error',
    });
  });

  it('todos os bancos falham: não envia nada e sai com 1 (EDU-184)', () => {
    const { run } = createSandbox();
    const { status, stdout, calls } = run('backup.sh', [], {
      FAIL_MV: '*.dump.partial*',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(status).toBe(1);
    expect(stdout).toContain('4 banco(s) falharam (0 concluído(s))');
    expect(calls).not.toMatch(/^(age|rclone) /m);
  });

  it('off-site espelha central/ e households/<uuid>/ só com .dump.age e usa só rclone copy (F3, F4, F7)', () => {
    const { dir, run } = createSandbox();

    // Com chave pública: espelha pastas e só .dump.age entra em offsite/ e remote/.
    const { status, calls } = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|hh_familia_a\n`,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(status).toBe(0);

    const offsiteFiles = walkFiles(path.join(dir, 'backups/offsite')).map((f) =>
      path.relative(path.join(dir, 'backups/offsite'), f),
    );
    expect(offsiteFiles.every((f) => f.endsWith('.dump.age'))).toBe(true);
    expect(offsiteFiles.some((f) => /^central\/daily\/finah_central-\d{8}-\d{6}\.dump\.age$/.test(f))).toBe(
      true,
    );
    expect(
      offsiteFiles.some((f) =>
        new RegExp(`^households/${HH_1}/daily/finah-\\d{8}-\\d{6}\\.dump\\.age$`).test(f),
      ),
    ).toBe(true);
    expect(
      offsiteFiles.some((f) =>
        new RegExp(`^households/${HH_A}/daily/hh_familia_a-\\d{8}-\\d{6}\\.dump\\.age$`).test(f),
      ),
    ).toBe(true);

    // Apenas rclone copy e lsf (0 arquivos > 60d para apagar); zero sync/purge.
    expect(calls).toContain('rclone copy ');
    expect(calls).not.toMatch(/rclone (sync|purge)\b/);
    expect(calls).not.toContain('rclone delete ');

    const backupSource = readFileSync('docker/backup/backup.sh', 'utf8');
    expect(backupSource).not.toMatch(/^\s*rclone\s+(sync|purge)\b/m);
  });

  it('retenção remota: 10 arquivos (1 < 48 h + 9 > 60 d) mantém 7 mais novos e apaga 3 com --min-age 60d e --drive-use-trash=false; legado na raiz intocado (K1, K5)', () => {
    const { dir, run } = createSandbox();
    const rows = `${HH_1}|finah\n`;

    // 9 arquivos antigos (> 60 d) na pasta remota da Família 1, com idades distintas (61..69 dias).
    const hh1Remote = path.join(dir, `remote/households/${HH_1}/daily`);
    for (let i = 1; i <= 9; i++) {
      writeAgedFile(path.join(hh1Remote, `finah-2025010${i}-030000.dump.age`), `old-${i}`, 70 - i);
    }
    // 6 arquivos antigos (> 60 d) na pasta remota do central (com o novo de hoje = 7 total → 0 apagados).
    const centralRemote = path.join(dir, 'remote/central/daily');
    for (let i = 1; i <= 6; i++) {
      writeAgedFile(
        path.join(centralRemote, `finah_central-2025010${i}-030000.dump.age`),
        `old-${i}`,
        70 - i,
      );
    }
    // Arquivo antigo (> 60 d) na raiz legada remota: NUNCA pode ser apagado (K5).
    const legacyRemote = path.join(dir, 'remote/daily/finah-20250101-030000.dump.age');
    writeAgedFile(legacyRemote, 'legado-raiz', 120);

    const res = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: rows,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(res.status).toBe(0);

    // 1 cópia nova + 9 antigas = 10 nomes: apaga 3. No domingo a semanal repete o nome da diária e não conta de novo.
    const apagadosEsperados = 3;
    const nomes = (p: string) => new Set(walkFiles(path.join(dir, p)).map((f) => path.basename(f)));

    expect(nomes(`remote/households/${HH_1}`).size).toBe(7);
    // Os 3 mais antigos (20250101, 20250102, 20250103) foram apagados; o mais novo dos antigos (20250109) permaneceu.
    expect(existsSync(path.join(hh1Remote, 'finah-20250101-030000.dump.age'))).toBe(false);
    expect(existsSync(path.join(hh1Remote, 'finah-20250102-030000.dump.age'))).toBe(false);
    expect(existsSync(path.join(hh1Remote, 'finah-20250103-030000.dump.age'))).toBe(false);
    expect(existsSync(path.join(hh1Remote, 'finah-20250109-030000.dump.age'))).toBe(true);

    // Central tinha 7 nomes: nada é apagado.
    expect(nomes('remote/central').size).toBe(7);

    // Chamada rclone delete traz obrigatoriamente --min-age 60d e --drive-use-trash=false na pasta explícita da Família.
    const delLines = res.calls.split('\n').filter((l) => l.startsWith('rclone delete '));
    expect(delLines.length).toBeGreaterThanOrEqual(1);
    const hhDel = delLines.find((l) => l.includes(`gdrive:finah-backups/households/${HH_1}`))!;
    expect(hhDel).toBeDefined();
    expect(hhDel).toContain('--min-age 60d');
    expect(hhDel).toContain('--drive-use-trash=false');
    expect(hhDel).toContain('--filter-from ');
    expect(res.calls).not.toMatch(/rclone (sync|purge)\b/);

    // Log registra a contagem de arquivos apagados por alvo.
    expect(res.stdout).toContain(`retenção remota ${HH_1}: ${apagadosEsperados} arquivo(s) apagado(s)`);

    // Legado na raiz remota 100% intocado (K5).
    expect(existsSync(legacyRemote)).toBe(true);
    expect(res.calls).not.toContain('DELETED gdrive:finah-backups/daily/');
  });

  it('cópia semanal com o mesmo nome da diária não ocupa vaga entre as 7 protegidas (K1)', () => {
    const { dir, run } = createSandbox();
    const hh1 = path.join(dir, `remote/households/${HH_1}`);
    for (let i = 1; i <= 9; i++) {
      writeAgedFile(path.join(hh1, `daily/finah-2025010${i}-030000.dump.age`), `old-${i}`, 70 - i);
    }
    for (const pasta of ['daily', 'weekly']) {
      writeAgedFile(path.join(hh1, pasta, 'finah-20261214-030000.dump.age'), 'recente', 0.1);
    }
    const central = path.join(dir, 'remote/central/daily/finah_central-20261214-030000.dump.age');
    writeAgedFile(central, 'recente', 0.1);

    const res = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n`,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      RCLONE_SKIP_COPY_WRITE: '1',
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain(`retenção remota ${HH_1}: 3 arquivo(s) apagado(s)`);
    expect(walkFiles(hh1)).toHaveLength(8);
    expect(existsSync(path.join(hh1, 'daily/finah-20250104-030000.dump.age'))).toBe(true);
  });

  it('com a pasta off-site local vazia na hora da poda, não apaga nada no remoto (K1)', () => {
    const { dir, run } = createSandbox();
    const hh1 = path.join(dir, `remote/households/${HH_1}/daily`);
    for (let i = 1; i <= 9; i++) {
      writeAgedFile(path.join(hh1, `finah-2025010${i}-030000.dump.age`), `old-${i}`, 70 - i);
    }

    const res = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n`,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      RCLONE_WIPE_LOCAL: '1',
    });
    expect(res.status).toBe(75);
    expect(res.stdout).toContain('pasta local sem .dump.age válido');
    expect(res.calls).not.toContain('rclone delete ');
  });

  it('a poda recusa subpasta fora de central/ e households/<uuid>/ antes de chamar o rclone (K1)', () => {
    const { dir, run } = createSandbox();
    const fn = /^podar_remoto\(\).*?^}$/ms.exec(readFileSync('docker/backup/backup.sh', 'utf8'))![0];
    writeFileSync(
      path.join(dir, 'podar.sh'),
      `#!/bin/sh
. "${dir}/banco-novo.sh"
RETENTION_DAYS=60 REMOTE_MIN_KEEP=7 REMOTE_FRESH_MAX_AGE=172800 DIR="${dir}/backups"
CUR_PRUNE_TMP= CUR_FILTER_TMP=
cleanup_partials() { :; }
${fn}
podar_remoto gdrive:finah-backups "$1" alvo
`,
    );
    chmodSync(path.join(dir, 'podar.sh'), 0o755);
    writeAgedFile(path.join(dir, 'backups/offsite/weekly/daily/x.dump.age'), 'x', 0.1);

    const res = run('podar.sh', ['weekly']);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('subpasta inválida');
    expect(res.calls).toBe('');
  });

  it('prazo remoto com zero na frente é recusado antes de qualquer envio (K1)', () => {
    const { run } = createSandbox();
    for (const dias of ['060', '090']) {
      const res = run('backup.sh', [], {
        RCLONE_REMOTE: 'gdrive:finah-backups',
        BACKUP_AGE_RECIPIENT: 'age1teste',
        REMOTE_RETENTION_DAYS: dias,
      });
      expect(res.status, dias).toBe(1);
      expect(res.stdout).toContain('REMOTE_RETENTION_DAYS inválido');
      expect(res.calls).not.toContain('rclone ');
    }
  });

  it('latest do banco principal fora da lista de Famílias recusa o legado quando há backup novo (K4)', () => {
    const { dir, run } = createSandbox();
    expect(run('backup.sh').status).toBe(0);
    writeAgedFile(path.join(dir, 'backups/daily/finah-20250101-030000.dump'), 'legado', 300);

    const res = run('restore.sh', ['latest', 'finah_dr'], { CENTRAL_EXISTS: '0' });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('use latest:<household_id> ou latest:legado');
    expect(res.calls).not.toContain('pg_restore');

    const legado = run('restore.sh', ['latest:legado', 'finah_dr'], { CENTRAL_EXISTS: '0' });
    expect(legado.status).toBe(0);
    expect(legado.calls).toContain('/backups/daily/finah-20250101-030000.dump');
  });

  it('retenção remota com <= 7 cópias antigas ou sem cópia < 48 h (ou tamanho 0) não apaga nada (K1)', () => {
    const { dir, run } = createSandbox();
    const rows = `${HH_1}|finah\n`;

    // Caso 1: pasta remota só com arquivos > 48 h (simula upload que não produziu arquivo novo no remoto).
    const hh1Remote = path.join(dir, `remote/households/${HH_1}/daily`);
    for (let i = 1; i <= 9; i++) {
      writeAgedFile(path.join(hh1Remote, `finah-2025010${i}-030000.dump.age`), `old-${i}`, 70 - i);
    }
    const semRecente = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: rows,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      RCLONE_SKIP_COPY_WRITE: '1',
    });
    expect(semRecente.status).toBe(75);
    expect(semRecente.calls).not.toContain('rclone delete ');
    expect(semRecente.stdout).toContain(
      'nenhum .dump.age remoto com menos de 48 h e tamanho > 0; 0 arquivo(s) apagado(s)',
    );
    expect(walkFiles(path.join(dir, `remote/households/${HH_1}`))).toHaveLength(9);

    // Caso 2: arquivo < 48 h existe, mas com tamanho 0 bytes → trava de 48 h também recusa.
    writeAgedFile(path.join(hh1Remote, 'finah-20261214-030000.dump.age'), '', 0.1);
    const tamanhoZero = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: rows,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      RCLONE_SKIP_COPY_WRITE: '1',
    });
    expect(tamanhoZero.status).toBe(75);
    expect(tamanhoZero.calls).not.toContain('rclone delete ');
    expect(walkFiles(path.join(dir, `remote/households/${HH_1}`))).toHaveLength(10);

    // Caso 3: exatamente 7 arquivos no remoto (1 < 48 h com tamanho > 0 + 6 > 60 d) → 0 apagados.
    rmSync(path.join(dir, 'remote'), { recursive: true, force: true });
    mkdirSync(path.join(dir, 'remote'), { recursive: true });
    for (let i = 1; i <= 6; i++) {
      writeAgedFile(path.join(hh1Remote, `finah-2025010${i}-030000.dump.age`), `old-${i}`, 70 - i);
    }
    writeAgedFile(path.join(hh1Remote, 'finah-20261214-030000.dump.age'), 'recente-ok', 0.1);
    const centralRemote = path.join(dir, 'remote/central/daily');
    writeAgedFile(path.join(centralRemote, 'finah_central-20261214-030000.dump.age'), 'recente-ok', 0.1);

    const seteCopias = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: rows,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      RCLONE_SKIP_COPY_WRITE: '1',
    });
    expect(seteCopias.status).toBe(0);
    expect(seteCopias.calls).not.toContain('rclone delete ');
    expect(seteCopias.stdout).toContain(
      `retenção remota ${HH_1}: 0 arquivo(s) apagado(s) (7 cópia(s) protegida(s))`,
    );
    expect(walkFiles(path.join(dir, `remote/households/${HH_1}`))).toHaveLength(7);

    // Caso 4: 10 arquivos, mas os 9 antigos têm 30 dias (< 60 d) → 0 apagados mesmo com > 7 cópias.
    rmSync(path.join(dir, 'remote'), { recursive: true, force: true });
    mkdirSync(path.join(dir, 'remote'), { recursive: true });
    for (let i = 1; i <= 9; i++) {
      writeAgedFile(path.join(hh1Remote, `finah-2026111${i}-030000.dump.age`), `mid-${i}`, 30 + i);
    }
    writeAgedFile(path.join(hh1Remote, 'finah-20261214-030000.dump.age'), 'recente-ok', 0.1);
    writeAgedFile(path.join(centralRemote, 'finah_central-20261214-030000.dump.age'), 'recente-ok', 0.1);
    const menosDe60 = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: rows,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      RCLONE_SKIP_COPY_WRITE: '1',
    });
    expect(menosDe60.status).toBe(0);
    expect(menosDe60.calls).not.toContain('rclone delete ');
    expect(walkFiles(path.join(dir, `remote/households/${HH_1}`))).toHaveLength(10);
  });

  it('falha em 1 Família segue com as demais, preserva dumps locais e remotos da que falhou e grava status:error com UUID (K3, K6)', () => {
    const { dir, run } = createSandbox();
    const rows = `${HH_1}|finah\n${HH_A}|hh_familia_a\n${HH_B}|hh_familia_b\n`;

    // Backups legados na raiz (sempre intocados).
    const legacyDaily = path.join(dir, 'backups/daily');
    mkdirSync(legacyDaily, { recursive: true });
    const legacy1 = path.join(legacyDaily, 'finah-20250101-030000.dump');
    writeFileSync(legacy1, 'legado1');

    // Dumps locais antigos de A e B + arquivos remotos antigos de A (10 arquivos) e B (9 arquivos).
    const hhADaily = path.join(dir, `backups/households/${HH_A}/daily`);
    const hhBDaily = path.join(dir, `backups/households/${HH_B}/daily`);
    mkdirSync(hhADaily, { recursive: true });
    mkdirSync(hhBDaily, { recursive: true });
    for (const old of ['hh_familia_a-20260101-030000.dump', 'hh_familia_a-20260102-030000.dump']) {
      writeFileSync(path.join(hhADaily, old), 'old');
      writeFileSync(path.join(hhADaily, old.replace('.dump', '.retrato')), 'old');
    }
    for (const old of ['hh_familia_b-20260101-030000.dump', 'hh_familia_b-20260102-030000.dump']) {
      writeFileSync(path.join(hhBDaily, old), 'old');
      writeFileSync(path.join(hhBDaily, old.replace('.dump', '.retrato')), 'old');
    }
    const hhARemote = path.join(dir, `remote/households/${HH_A}/daily`);
    const hhBRemote = path.join(dir, `remote/households/${HH_B}/daily`);
    for (let i = 1; i <= 9; i++) {
      writeAgedFile(path.join(hhARemote, `hh_familia_a-2025010${i}-030000.dump.age`), `old-${i}`, 70 - i);
      writeAgedFile(path.join(hhBRemote, `hh_familia_b-2025010${i}-030000.dump.age`), `old-${i}`, 70 - i);
    }
    writeAgedFile(path.join(hhARemote, 'hh_familia_a-20261214-020000.dump.age'), 'ontem', 0.2);

    // 1) Falha no pg_dump da 1ª Família (hh_familia_a): 2ª Família (hh_familia_b) recebe dump + off-site + retenção normalmente.
    const failDump = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '1',
      HOUSEHOLDS_ROWS: rows,
      FAIL_DUMP_DB: 'hh_familia_a',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(failDump.status).toBe(1);
    expect(failDump.calls).toContain('rclone copy ');
    expect(failDump.calls).not.toMatch(/^age .*hh_familia_a-/m);
    // Família A preservou os 2 dumps locais antigos, 0 .partial, 0 podas locais nem remotos (10 remotos intactos).
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.dump'))).toHaveLength(2);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.partial'))).toHaveLength(0);
    expect(walkFiles(path.join(dir, `remote/households/${HH_A}`))).toHaveLength(10);
    const rcloneFailDumpCalls = failDump.calls
      .split('\n')
      .filter((l) => l.startsWith('rclone '))
      .join('\n');
    expect(rcloneFailDumpCalls).not.toContain(`households/${HH_A}`);
    // Sanitização de logs (K6): sem credenciais, tokens, e-mails ou saldos fictícios na saída nem no JSON.
    for (const marker of ['98765432', 'segredo@exemplo.test', 'senha-falsa-123']) {
      expect(failDump.stdout + failDump.stderr).not.toContain(marker);
    }
    // Família B recebeu dump novo, retenção local (KEEP_DAILY=1 → 1 dump), copy e retenção remota (7 cópias).
    expect(readdirSync(hhBDaily).filter((f) => f.endsWith('.dump'))).toHaveLength(1);
    expect(walkFiles(path.join(dir, `remote/households/${HH_B}`))).toHaveLength(7);
    expect(failDump.calls).toContain(
      `rclone copy ${dir}/backups/offsite/households/${HH_B} gdrive:finah-backups/households/${HH_B}`,
    );
    // JSON de status registra erro, contagem=1 e apenas UUID (nunca db_name).
    const statusJson = JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')) as {
      status: string;
      offsite: string;
      failed_count: number;
      failed_targets: string[];
    };
    expect(statusJson.status).toBe('error');
    expect(statusJson.offsite).toBe('ok');
    expect(statusJson.failed_count).toBe(1);
    expect(statusJson.failed_targets).toEqual([HH_A]);
    expect(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')).not.toContain('hh_familia_a');
    expect(existsSync(legacy1)).toBe(true);

    // 2) Falha na validação (pg_restore --list) de hh_familia_a: mesmo isolamento.
    const failVal = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '1',
      HOUSEHOLDS_ROWS: rows,
      FAIL_VALIDATE_DB: 'hh_familia_a',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(failVal.status).toBe(1);
    expect(failVal.calls).toContain('rclone copy ');
    expect(failVal.calls).not.toMatch(/^age .*hh_familia_a-/m);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.dump'))).toHaveLength(2);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.partial'))).toHaveLength(0);
    expect(walkFiles(path.join(dir, `remote/households/${HH_A}`))).toHaveLength(10);

    // 3) Falha na cifra (age) de hh_familia_a: não chama rclone para A, B segue normal, status error.
    const failAge = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '2',
      HOUSEHOLDS_ROWS: rows,
      FAIL_AGE_DB: 'hh_familia_a',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(failAge.status).toBe(1);
    // Falha de cifra para tudo antes do envio (EDU-182): nada vai ao remoto e nada é podado.
    expect(failAge.calls).not.toMatch(/^rclone /m);
    expect(walkFiles(path.join(dir, `remote/households/${HH_A}`))).toHaveLength(10);

    // 4) Falha só no dump do central: não poda central/, segue fazendo dump das Famílias e sai != 0.
    const centralDaily = path.join(dir, 'backups/central/daily');
    for (const old of ['finah_central-20260101-030000.dump', 'finah_central-20260102-030000.dump']) {
      writeFileSync(path.join(centralDaily, old), 'old');
    }
    const failCentral = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '1',
      HOUSEHOLDS_ROWS: rows,
      FAIL_DUMP_DB: 'finah_central',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(failCentral.status).toBe(1);
    expect(readdirSync(centralDaily).filter((f) => f.endsWith('.dump')).length).toBeGreaterThanOrEqual(2);
    expect(failCentral.calls).not.toContain('gdrive:finah-backups/central');
    expect(failCentral.calls).toContain(`gdrive:finah-backups/households/${HH_B}`);
    const centralErrStatus = JSON.parse(
      readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8'),
    ) as {
      status: string;
      failed_targets: string[];
    };
    expect(centralErrStatus.status).toBe('error');
    expect(centralErrStatus.failed_targets).toEqual(['central']);
  });

  it('K3: envio falha em 1 de 2 Famílias: mantém cópia local e histórico remoto dela, poda só a que enviou, sai com 75 (K3)', () => {
    const { dir, run } = createSandbox();
    const rows = `${HH_A}|hh_familia_a\n${HH_B}|hh_familia_b\n`;
    const remotoA = path.join(dir, `remote/households/${HH_A}/daily`);
    const remotoB = path.join(dir, `remote/households/${HH_B}/daily`);
    for (let i = 1; i <= 9; i++) {
      writeAgedFile(path.join(remotoA, `hh_familia_a-2025010${i}-030000.dump.age`), `old-a-${i}`, 70 - i);
      writeAgedFile(path.join(remotoB, `hh_familia_b-2025010${i}-030000.dump.age`), `old-b-${i}`, 70 - i);
    }
    writeAgedFile(path.join(remotoA, 'hh_familia_a-20261214-020000.dump.age'), 'ontem-a', 0.2);
    writeAgedFile(path.join(remotoB, 'hh_familia_b-20261214-020000.dump.age'), 'ontem-b', 0.2);
    const antesA = Object.fromEntries(
      walkFiles(path.join(dir, `remote/households/${HH_A}`)).map((p) => [p, readFileSync(p, 'utf8')]),
    );

    const { status, calls } = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: rows,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
      FAIL_RCLONE_COPY: `households/${HH_A}`,
    });
    expect(status).toBe(75);

    // Histórico remoto da Família que falhou: os 10 arquivos, byte a byte, sem novo envio.
    const depoisA = Object.fromEntries(
      walkFiles(path.join(dir, `remote/households/${HH_A}`)).map((p) => [p, readFileSync(p, 'utf8')]),
    );
    expect(depoisA).toEqual(antesA);
    expect(Object.keys(depoisA)).toHaveLength(10);
    // A outra Família enviou e foi podada para as 7 mais novas (a nova + ontem + 5 antigas).
    expect(walkFiles(path.join(dir, `remote/households/${HH_B}`))).toHaveLength(7);
    expect(calls).not.toMatch(new RegExp(`^rclone (delete|lsf) .*households/${HH_A}`, 'm'));
    expect(calls).toMatch(new RegExp(`^rclone delete .*households/${HH_B}`, 'm'));

    // Cópias locais e cifradas de todos os alvos continuam, sem sobra pela metade.
    const arquivos = walkFiles(path.join(dir, 'backups'));
    expect(arquivos.filter((p) => p.endsWith('.dump'))).toHaveLength(4);
    expect(arquivos.filter((p) => p.endsWith('.dump.age'))).toHaveLength(4);
    expect(arquivos.filter((p) => p.includes('.partial'))).toEqual([]);

    // Ordem: todas as cópias locais, depois a cifra, depois o envio.
    const linhas = calls.split('\n');
    const ultimaLocal = linhas.map((l, i) => (/^pg_dump /.test(l) ? i : -1)).reduce((a, b) => Math.max(a, b));
    const primeiraCifra = linhas.findIndex((l) => l.startsWith('age '));
    const ultimaCifra = linhas
      .map((l, i) => (l.startsWith('age ') ? i : -1))
      .reduce((a, b) => Math.max(a, b));
    const primeiroEnvio = linhas.findIndex((l) => l.startsWith('rclone '));
    expect(ultimaLocal).toBeLessThan(primeiraCifra);
    expect(ultimaCifra).toBeLessThan(primeiroEnvio);

    const st = JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(st).toMatchObject({
      status: 'error',
      local: 'ok',
      offsite: 'error',
      failed_count: 1,
      failed_targets: [HH_A],
    });
    expect(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')).not.toContain('hh_familia_a');
  });

  it.each([
    ['sem chave', ''],
    ['chave fora do formato', 'valor-inventado'],
  ])('K3: %s deixa o histórico remoto intacto, não envia nem poda e sai com 1 (K3)', (_label, chave) => {
    const { dir, run } = createSandbox();
    const remoto = path.join(dir, `remote/households/${HH_A}/daily`);
    for (let i = 1; i <= 9; i++) {
      writeAgedFile(path.join(remoto, `hh_familia_a-2025010${i}-030000.dump.age`), `old-${i}`, 70 - i);
    }
    writeAgedFile(path.join(remoto, 'hh_familia_a-20261214-020000.dump.age'), 'ontem', 0.2);
    const { status, calls } = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: `${HH_A}|hh_familia_a\n`,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: chave,
    });
    expect(status).toBe(1);
    expect(calls).not.toMatch(/^(age|rclone) /m);
    expect(walkFiles(path.join(dir, `remote/households/${HH_A}`))).toHaveLength(10);
    expect(walkFiles(path.join(dir, 'backups')).filter((p) => p.endsWith('.dump'))).toHaveLength(3);
    expect(JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8'))).toMatchObject({
      status: 'error',
      local: 'ok',
      offsite: 'error',
    });
  });

  it('K3: modo de sucesso e modo local gravam local/offsite e nenhum failed_* (K3)', () => {
    const ok = createSandbox();
    const r1 = ok.run('backup.sh', [], {
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(r1.status).toBe(0);
    const s1 = JSON.parse(readFileSync(path.join(ok.dir, 'status/backup-status.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(s1).toMatchObject({ status: 'ok', local: 'ok', offsite: 'ok' });
    expect(s1).not.toHaveProperty('failed_count');
    expect(s1).not.toHaveProperty('failed_targets');

    const local = createSandbox();
    const r2 = local.run('backup.sh', [], {});
    expect(r2.status).toBe(0);
    expect(r2.calls).not.toMatch(/^(age|rclone) /m);
    const s2 = JSON.parse(readFileSync(path.join(local.dir, 'status/backup-status.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(s2).toMatchObject({ status: 'ok', local: 'ok', offsite: 'skipped' });
    expect(s2).not.toHaveProperty('failed_count');
  });

  it('disco local vazio (falha geral ou sem dumps) não chama rclone delete/sync/purge (K1, F4)', () => {
    const { dir, run } = createSandbox();
    const hh1Remote = path.join(dir, `remote/households/${HH_1}/daily`);
    for (let i = 1; i <= 10; i++) {
      writeAgedFile(
        path.join(hh1Remote, `finah-202501${String(i).padStart(2, '0')}-030000.dump.age`),
        'old',
        80 - i,
      );
    }

    const res = run('backup.sh', [], {
      CENTRAL_EXISTS: '0',
      FAIL_DUMP_DB: 'finah',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(res.status).toBe(1);
    expect(res.calls).not.toContain('rclone ');
    expect(walkFiles(path.join(dir, 'remote'))).toHaveLength(10);
  });

  it('docker-compose.yml e entrypoint.sh mantêm rclone e REMOTE_RETENTION_DAYS exclusivos do serviço backup (C14 / K2)', () => {
    const compose = readFileSync('docker-compose.yml', 'utf8');
    const servicesBlock = compose.split(/^services:\n/m)[1]!.split(/^networks:\n/m)[0]!;
    const blocks = servicesBlock.split(/\n(?= {2}[a-z0-9_-]+:\n)/);
    for (const block of blocks) {
      const name = block.trimStart().split(':')[0];
      if (name === 'backup') {
        expect(block).toContain('/config/rclone');
        expect(block).toContain('RCLONE_REMOTE');
        expect(block).toContain('REMOTE_RETENTION_DAYS');
      } else {
        expect(block, `serviço ${name} não pode receber rclone`).not.toContain('rclone');
        expect(block, `serviço ${name} não pode receber RCLONE_REMOTE`).not.toContain('RCLONE_REMOTE');
        expect(block, `serviço ${name} não pode receber REMOTE_RETENTION_DAYS`).not.toContain(
          'REMOTE_RETENTION_DAYS',
        );
      }
    }
    const entrypoint = readFileSync('docker/backup/entrypoint.sh', 'utf8');
    expect(entrypoint).toContain('REMOTE_RETENTION_');
  });

  it('backup.sh só apaga a sobra de ensaio se nenhuma Família não removida usa o nome', () => {
    const { run } = createSandbox();

    expect(run('backup.sh').calls).toContain('drop database if exists "finah_ensaio"');

    const emPreparo = run('backup.sh', [], {
      HOUSEHOLDS_ALL_ROWS: `${HH_1}|finah\n${HH_A}|finah_ensaio\n`,
    });
    expect(emPreparo.status).toBe(0);
    expect(emPreparo.calls).not.toContain('drop database');
  });

  it('ensaio.sh testa central e todas as Famílias em sequência, com log_min_messages=panic e sem vazar saldos (F1, F5, F6)', () => {
    const { dir, run } = createSandbox();
    expect(run('backup.sh').status).toBe(0);

    const { status, stdout, stderr, calls } = run('ensaio.sh');
    expect(status).toBe(0);
    expect(stdout).toContain('finah_central tabelas: 2 conferidas, passou');
    expect(stdout).toContain('finah saldos: 1 conferidos, passou');
    expect(stdout).toContain('hh_familia_a saldos: 1 conferidos, passou');
    expect(stdout).toContain('hh_familia_b saldos: 1 conferidos, passou');
    expect(stdout).toContain('PASSOU');
    expect(stdout + stderr).not.toContain('98765432');
    // Quando ok, restore-drill.json preserva formato exato esperado pelo compose-smoke.sh.
    expect(readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8').trim()).toMatch(
      /^\{"status":"ok","timestamp":[0-9]+\}$/,
    );

    const restoreLines = calls.split('\n').filter((l) => l.startsWith('pg_restore '));
    expect(restoreLines).toHaveLength(4);
    for (const line of restoreLines) {
      expect(line).toContain('log_min_messages=panic');
    }
    const seqEvents = calls
      .split('\n')
      .map((l) => {
        if (l.includes('create database "finah_ensaio"')) return 'create';
        if (l.startsWith('pg_restore ')) return 'restore';
        if (l.includes('drop database if exists "finah_ensaio"')) return 'drop';
        return null;
      })
      .filter((e): e is 'create' | 'restore' | 'drop' => e !== null);
    expect(seqEvents.filter((e) => e === 'create')).toHaveLength(4);
    expect(seqEvents.filter((e) => e === 'restore')).toHaveLength(4);
    let lastPos = -1;
    for (let i = 0; i < 4; i++) {
      const cIdx = seqEvents.indexOf('create', lastPos + 1);
      const rIdx = seqEvents.indexOf('restore', cIdx + 1);
      const dIdx = seqEvents.indexOf('drop', rIdx + 1);
      expect(cIdx).toBeGreaterThan(lastPos);
      expect(rIdx).toBe(cIdx + 1);
      expect(dIdx).toBe(rIdx + 1);
      lastPos = dIdx;
    }
    expect(calls).toContain('template template0');
    expect(calls).toContain('revoke all on database "finah_ensaio" from public');
    expect(calls).toContain('from finah_admin');
    expect(calls).toContain("rolname = 'finah_admin'");
  });

  it('ensaio.sh falha e apaga finah_ensaio se finah_admin tiver CONNECT (F1 / C3)', () => {
    const { dir, run } = createSandbox();
    expect(run('backup.sh', [], { HOUSEHOLDS_ROWS: `${HH_1}|finah\n` }).status).toBe(0);

    const { status, stdout, calls } = run('ensaio.sh', [], {
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n`,
      ABERTO_ADMIN: '1',
    });
    expect(status).toBe(1);
    expect(stdout).toContain('ficou aberto para PUBLIC ou finah_admin');
    expect(calls.lastIndexOf('drop database if exists "finah_ensaio"')).toBeGreaterThan(
      calls.indexOf('pg_restore '),
    );
    expect(readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8')).toContain('"status":"error"');
  });

  it('ensaio.sh com 2 Famílias: falha em uma reprova o conjunto, percorre a outra para diagnóstico e grava UUID sem db_name (F5, K3, K6)', () => {
    const { dir, run } = createSandbox();
    const rows = `${HH_A}|hh_familia_a\n${HH_B}|hh_familia_b\n`;
    expect(run('backup.sh', [], { HOUSEHOLDS_ROWS: rows }).status).toBe(0);

    // Caso 1: saldo divergente na 1ª Família — percorre a 2ª para diagnóstico e falha o conjunto.
    const saldoDif = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: rows, FAIL_SALDO_DB: 'hh_familia_a' });
    expect(saldoDif.status).toBe(1);
    expect(saldoDif.stdout).toContain('hh_familia_a saldos: 1 conferidos, 1 diferentes, falhou');
    expect(saldoDif.stdout).toContain('hh_familia_b saldos: 1 conferidos, passou');
    expect(saldoDif.stdout).toContain('FALHOU');
    expect(saldoDif.stdout + saldoDif.stderr).not.toContain('98765432');
    const drillJsonRaw = readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8');
    const drillJson = JSON.parse(drillJsonRaw) as {
      status: string;
      failed_count: number;
      failed_targets: string[];
    };
    expect(drillJson.status).toBe('error');
    expect(drillJson.failed_count).toBe(1);
    expect(drillJson.failed_targets).toEqual([HH_A]);
    expect(drillJsonRaw).not.toContain('hh_familia_a');

    // Caso 2: pg_restore falha na 1ª Família (saída descartada, sem vazar saldo/email/senha).
    const restoreErr = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: rows, FAIL_RESTORE_DB: 'hh_familia_a' });
    expect(restoreErr.status).toBe(1);
    expect(restoreErr.stdout).toContain('o arquivo não restaurou (hh_familia_a)');
    expect(restoreErr.stdout + restoreErr.stderr).not.toContain('98765432');
    expect(restoreErr.stdout + restoreErr.stderr).not.toContain('segredo@exemplo.test');
    expect(restoreErr.stdout + restoreErr.stderr).not.toContain('senha-falsa-123');
    expect(readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8')).toContain('"status":"error"');

    // Caso 3: dump da 2ª Família ausente na pasta dela.
    const hhBDaily = path.join(dir, `backups/households/${HH_B}/daily`);
    for (const f of readdirSync(hhBDaily)) rmSync(path.join(hhBDaily, f));
    const missing = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: rows });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('nenhum backup local encontrado (hh_familia_b)');
    expect(readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8')).toContain('"status":"error"');
  });

  it('ensaio.sh falha se o dump do finah_central não existir ou perder tabela', () => {
    const { dir, run } = createSandbox();
    const rows = `${HH_1}|finah\n`;
    expect(run('backup.sh', [], { HOUSEHOLDS_ROWS: rows }).status).toBe(0);

    const missingTable = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: rows, MISSING_CENTRAL_TABLE: '1' });
    expect(missingTable.status).toBe(1);
    expect(missingTable.stdout).toContain(
      'finah_central public.accounts: retrato 2 linhas, tabela ausente, falhou',
    );
    expect(missingTable.calls).toContain('drop database if exists "finah_ensaio" with (force)');

    const centralDaily = path.join(dir, 'backups/central/daily');
    for (const f of readdirSync(centralDaily)) rmSync(path.join(centralDaily, f));
    const missingDump = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: rows });
    expect(missingDump.status).toBe(1);
    expect(missingDump.stdout).toContain('nenhum backup local encontrado (finah_central)');
    expect(missingDump.stdout).toContain('FALHOU');
  });

  it('ensaio.sh não apaga finah_ensaio quando ele aparece na lista ou quando listar_bancos falha (F5)', () => {
    const { run } = createSandbox();

    const colisao = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|finah_ensaio\n` });
    expect(colisao.status).toBe(1);
    expect(colisao.stdout).toContain('nenhum banco listado pode se chamar finah_ensaio');
    expect(colisao.calls).not.toContain('drop database');

    const falhaLista = run('ensaio.sh', [], { FAIL_HOUSEHOLDS: '1' });
    expect(falhaLista.status).toBe(1);
    expect(falhaLista.stdout).toContain('não consegui listar os bancos');
    expect(falhaLista.calls).not.toContain('drop database');
  });

  it('restore.sh encontra latest/latest:<banco>/latest:<uuid>, recusa fallback silencioso ao legado e aceita latest:legado (F6, K4)', () => {
    const { dir, run } = createSandbox();
    const bkp = run('backup.sh');
    expect(bkp.status).toBe(0);
    expect(bkp.calls).toContain("status in ('active', 'blocked')");

    const centralOk = run('restore.sh', ['latest:finah_central', 'finah_central_restore']);
    expect(centralOk.status).toBe(0);
    expect(centralOk.stdout).toContain('comparado com "finah_central"');
    expect(centralOk.stdout).toContain('accounts');
    expect(centralOk.stdout).toContain('households');
    expect(centralOk.stdout).not.toContain('users');
    expect(centralOk.calls).toContain("status <> 'deleted'");
    expect(centralOk.calls).toContain('/backups/central/daily/finah_central-');

    const fam1Ok = run('restore.sh', ['latest', 'finah_restore_ok']);
    expect(fam1Ok.status).toBe(0);
    expect(fam1Ok.calls).toContain(`/backups/households/${HH_1}/daily/finah-`);

    const famAByDb = run('restore.sh', ['latest:hh_familia_a', 'hh_a_restore_ok']);
    expect(famAByDb.status).toBe(0);
    expect(famAByDb.stdout).toContain('comparado com "hh_familia_a"');
    expect(famAByDb.calls).toContain(`/backups/households/${HH_A}/daily/hh_familia_a-`);

    const famAByUuid = run('restore.sh', [`latest:${HH_A}`, 'hh_a_uuid_restore']);
    expect(famAByUuid.status).toBe(0);
    expect(famAByUuid.stdout).toContain('comparado com "hh_familia_a"');
    expect(famAByUuid.calls).toContain(`/backups/households/${HH_A}/daily/hh_familia_a-`);

    // K4: com pasta nova vazia e dumps legados presentes em /backups/daily, NÃO pode cair silenciosamente no legado.
    const legacyDir = path.join(dir, 'backups/daily');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(path.join(legacyDir, 'finah-20250101-030000.dump'), 'legado-finah');
    writeFileSync(path.join(legacyDir, 'finah_central-20250101-030000.dump'), 'legado-central');
    writeFileSync(path.join(legacyDir, 'hh_familia_a-20250101-030000.dump'), 'legado-a');

    for (const sub of ['central/daily', `households/${HH_1}/daily`, `households/${HH_A}/daily`]) {
      const full = path.join(dir, 'backups', sub);
      for (const f of readdirSync(full)) rmSync(path.join(full, f));
    }

    for (const targetArg of [
      'latest',
      'latest:finah',
      'latest:finah_central',
      'latest:hh_familia_a',
      `latest:${HH_A}`,
    ]) {
      const emptyFail = run('restore.sh', [targetArg, 'destino_vazio']);
      expect(emptyFail.status, `${targetArg} deveria falhar fechado com pasta nova vazia`).toBe(1);
      expect(emptyFail.stdout).toContain('nenhum backup em');
      expect(emptyFail.calls).not.toContain('pg_restore');
      expect(emptyFail.calls).not.toContain('create database');
    }

    // Alvo explícito latest:legado restaura conscientemente de /backups/daily.
    const legadoOk = run('restore.sh', ['latest:legado', 'finah_legado_restore']);
    expect(legadoOk.status).toBe(0);
    expect(legadoOk.calls).toContain('/backups/daily/finah-20250101-030000.dump');

    // Pré-fase 1 (subpasta ".", sem pastas novas): latest segue usando /backups/daily normalmente.
    rmSync(path.join(dir, 'backups/central'), { recursive: true, force: true });
    rmSync(path.join(dir, 'backups/households'), { recursive: true, force: true });
    const preFase1 = run('restore.sh', ['latest', 'finah_pre_f1'], { CENTRAL_EXISTS: '0' });
    expect(preFase1.status).toBe(0);
    expect(preFase1.calls).toContain('/backups/daily/finah-20250101-030000.dump');

    // Recusa path traversal em latest:<alvo> sem chamar psql.
    const badLatest = run('restore.sh', ['latest:../etc', 'finah_restore_ok']);
    expect(badLatest.status).toBe(1);
    expect(badLatest.calls).toBe('');

    for (const live of ['finah', 'finah_central', 'hh_familia_a', 'hh_familia_b']) {
      const blocked = run('restore.sh', ['latest:legado', live]);
      expect(blocked.status).toBe(1);
      expect(blocked.calls).not.toContain('pg_restore');
      expect(blocked.calls).not.toContain('drop database');
    }

    const prov = run('restore.sh', ['latest:legado', 'hh_em_preparo'], {
      HOUSEHOLDS_ALL_ROWS: `${HH_1}|finah\n${HH_A}|hh_em_preparo\n`,
    });
    expect(prov.status).toBe(1);
    expect(prov.calls).not.toContain('pg_restore');
    expect(prov.calls).not.toContain('drop database');

    const listErr = run('restore.sh', ['latest:legado', 'finah_legado_err'], {
      FAIL_LIST_TABLES: '1',
    });
    expect(listErr.status).toBe(1);
    expect(listErr.stdout).toContain('não consegui listar tabelas');

    expect(existsSync(path.join(dir, 'status/backup-status.json'))).toBe(true);
  });
});

describe('poda local só depois do envio, por alvo (EDU-93, K3)', () => {
  const ROWS = `${HH_A}|hh_familia_a\n${HH_B}|hh_familia_b\n`;
  const COM_REMOTO = { RCLONE_REMOTE: 'gdrive:finah-backups', BACKUP_AGE_RECIPIENT: 'age1teste' };

  // Histórico fictício de uma Família, com KEEP=1: o que o K3 protege (diário e semanal mais antigos, .dump/.retrato e
  // .dump.age) e, de cada pasta, a cópia mais nova do histórico, que a retenção sempre mantém.
  function semear(dir: string, hh: string, db: string) {
    const local = path.join(dir, `backups/households/${hh}`);
    const cifrada = path.join(dir, `backups/offsite/households/${hh}`);
    const protegidos = [
      `${local}/daily/${db}-20260101-030000.dump`,
      `${local}/daily/${db}-20260101-030000.retrato`,
      `${local}/weekly/${db}-20251225-030000.dump`,
      `${local}/weekly/${db}-20251225-030000.retrato`,
      `${cifrada}/daily/${db}-20260101-030000.dump.age`,
      `${cifrada}/weekly/${db}-20251225-030000.dump.age`,
    ];
    for (const f of protegidos) writeAgedFile(f, 'historico-ficticio', 97);
    for (const f of [
      `${local}/weekly/${db}-20260101-030000.dump`,
      `${local}/weekly/${db}-20260101-030000.retrato`,
      `${cifrada}/weekly/${db}-20260101-030000.dump.age`,
    ]) {
      writeAgedFile(f, 'historico-ficticio', 90);
    }
    return protegidos;
  }
  const restantes = (arquivos: string[]) => arquivos.filter((f) => existsSync(f)).length;

  function cenario(env: Record<string, string>) {
    const { dir, run } = createSandbox();
    const a = semear(dir, HH_A, 'hh_familia_a');
    const b = semear(dir, HH_B, 'hh_familia_b');
    const res = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: ROWS,
      BACKUP_KEEP_DAILY: '1',
      BACKUP_KEEP_WEEKLY: '1',
      ...env,
    });
    return { dir, a, b, res };
  }

  it('falha de envio em 1 de 2: o histórico local dela fica; a que enviou é podada; sai 75', () => {
    const { a, b, res } = cenario({ ...COM_REMOTO, FAIL_RCLONE_COPY: `households/${HH_A}` });
    expect(res.status).toBe(75);
    expect(restantes(a)).toBe(6);
    expect(restantes(b)).toBe(0);
    expect(res.stdout).toContain('poda local pulada');
  });

  it('poda remota recusada depois do envio ok: sem poda local daquele alvo', () => {
    const { a, b, res } = cenario({ ...COM_REMOTO, FAIL_RCLONE_LSF: `households/${HH_A}` });
    expect(res.status).toBe(75);
    expect(restantes(a)).toBe(6);
    expect(restantes(b)).toBe(0);
  });

  it('poda remota recusada depois do envio ok: offsite error e o alvo em failed_targets', () => {
    const { dir, res } = cenario({ ...COM_REMOTO, FAIL_RCLONE_LSF: `households/${HH_A}` });
    expect(res.status).toBe(75);
    const st = JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(st).toMatchObject({
      status: 'error',
      local: 'ok',
      offsite: 'error',
      failed_count: 1,
      failed_targets: [HH_A],
    });
  });

  it.each([
    ['chave ausente', { BACKUP_AGE_RECIPIENT: '' }],
    ['chave fora do formato', { BACKUP_AGE_RECIPIENT: 'age1_invalida' }],
    ['RCLONE_REMOTE sem caminho', { RCLONE_REMOTE: 'gdrive:' }],
    ['RCLONE_REMOTE na raiz', { RCLONE_REMOTE: 'gdrive:/' }],
    ['falha do age no 2º alvo', { FAIL_AGE_DB: 'hh_familia_b' }],
    ['falha do age no 1º alvo', { FAIL_AGE_DB: 'hh_familia_a' }],
  ] as const)('%s: sai 1 e nenhum alvo perde histórico local', (_nome, falha) => {
    const { a, b, res } = cenario({ ...COM_REMOTO, ...falha });
    expect(res.status).toBe(1);
    expect(restantes(a)).toBe(6);
    expect(restantes(b)).toBe(6);
    expect(res.calls).not.toMatch(/^rclone (copy|delete|lsf) /m);
  });

  it('sem RCLONE_REMOTE a poda local segue como sempre: todos os alvos', () => {
    const { a, b, res } = cenario({});
    expect(res.status).toBe(0);
    // Sem off-site a pasta cifrada não é tocada (2 dos 6 ficam); o resto é podado.
    expect(restantes(a)).toBe(2);
    expect(restantes(b)).toBe(2);
    expect(res.calls).not.toMatch(/^(age|rclone) /m);
  });

  it('tudo certo com off-site: poda local de todos os alvos, cifrados inclusive', () => {
    const { a, b, res } = cenario({ ...COM_REMOTO });
    expect(res.status).toBe(0);
    expect(restantes(a)).toBe(0);
    expect(restantes(b)).toBe(0);
  });

  it('falha da poda local depois do envio: sai 1, local error e o alvo em failed_targets', () => {
    const { dir, a, b, res } = cenario({ ...COM_REMOTO, FAIL_RM: '*hh_familia_a-20260101-030000.dump*' });
    expect(res.status).toBe(1);
    expect(restantes(b)).toBe(0);
    expect(restantes(a)).toBeGreaterThan(0);
    const st = JSON.parse(readFileSync(path.join(dir, 'status/backup-status.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(st).toMatchObject({ status: 'error', local: 'error', failed_count: 1, failed_targets: [HH_A] });
  });
});
