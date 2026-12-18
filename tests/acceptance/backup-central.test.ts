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
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

// Testa backup.sh, ensaio.sh e restore.sh com o banco central e várias Famílias em pastas separadas
// (/backups/central e /backups/households/<uuid>), usando psql/pg_dump/pg_restore/age/rclone falsos.
// A execução em Postgres + Docker de verdade é coberta no scripts/compose-smoke.sh.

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

function createSandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-central-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, 'bin'));
  mkdirSync(path.join(dir, 'backups'), { recursive: true });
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
  stub('rclone', 'echo "rclone $*" >> "$LOG"; exit "${RCLONE_EXIT:-0}"');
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

describe('backup e ensaio por Família em pastas separadas (EDU-88 e EDU-92)', () => {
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

  it('uuid_valido aceita UUID minúsculo estrito e recusa bordas de path traversal e formato (F2)', () => {
    const helper = path.resolve('docker/backup/banco-novo.sh');
    const check = (val: string) => {
      try {
        execFileSync('sh', ['-c', `. "${helper}"; uuid_valido "$1"`, '_', val], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    };

    expect(check(HH_1)).toBe(true);
    expect(check('01234567-89ab-cdef-0123-456789abcdef')).toBe(true);

    for (const bad of [
      '',
      '../etc',
      '../../backups',
      `${HH_1}/../x`,
      `11111111-1111-4111-8111-11111111111A`, // maiúscula
      `11111111-1111-4111-8111-11111111111g`, // fora de hex
      `11111111-1111-4111-8111-11111111111`, // curto
      `11111111-1111-4111-8111-1111111111111`, // longo
      `1111111--1111-4111-8111-111111111111`, // hífen extra
      `11111111-1111-4111-8111-11111111111-`, // hífen no fim
      `-1111111-1111-4111-8111-111111111111`, // hífen no início
      `${HH_1}\n`,
      '11111111-1111-4111-8111-11111111111*',
      '11111111 1111 4111 8111 111111111111',
    ]) {
      expect(check(bad), `deveria recusar ${JSON.stringify(bad)}`).toBe(false);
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
  ])('backup.sh falha fechado em %s sem criar pastas de Família nem chamar rclone (F2)', (_label, env) => {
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
  });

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

  it('retenção das cópias cifradas só roda depois da cifra nova do mesmo banco (EDU-182)', () => {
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
    // Central cifrou: fica só a nova. Os outros não têm cifra nova: as antigas continuam.
    const novas = readdirSync(central.daily);
    expect(novas).toHaveLength(1);
    expect(central.nomes).not.toContain(novas[0]);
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
    expect(calls.match(/^rclone copy /gm)).toHaveLength(1);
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
      expect(calls.match(/^rclone copy /gm)).toHaveLength(1);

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
    ['o envio também falha', { RCLONE_EXIT: '1' }, 1],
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

    // Com chave pública: espelha pastas e só .dump.age entra em offsite/.
    const { status, calls } = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|hh_familia_a\n`,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(status).toBe(0);

    const offsiteFiles = walkFiles(path.join(dir, 'backups/offsite')).map((f) =>
      path.relative(path.join(dir, 'backups/offsite'), f),
    );
    expect(offsiteFiles).toEqual([
      expect.stringMatching(/^central\/daily\/finah_central-\d{8}-\d{6}\.dump\.age$/),
      expect.stringMatching(new RegExp(`^households/${HH_1}/daily/finah-\\d{8}-\\d{6}\\.dump\\.age$`)),
      expect.stringMatching(new RegExp(`^households/${HH_A}/daily/hh_familia_a-\\d{8}-\\d{6}\\.dump\\.age$`)),
    ]);
    // Zero .dump e zero .retrato na árvore de envio.
    expect(offsiteFiles.every((f) => f.endsWith('.dump.age'))).toBe(true);

    // Apenas rclone copy (nunca sync, delete ou purge).
    const rcloneCalls = calls.split('\n').filter((l) => l.startsWith('rclone '));
    expect(rcloneCalls).toHaveLength(1);
    expect(rcloneCalls[0]).toContain('rclone copy ');
    expect(calls).not.toMatch(/rclone (sync|delete|purge)\b/);

    const backupSource = readFileSync('docker/backup/backup.sh', 'utf8');
    expect(backupSource).not.toMatch(/^\s*rclone\s+(sync|delete|purge)\b/m);
  });

  it('retenção roda por pasta só após validação, falha preserva dumps anteriores e legado na raiz fica intocado (F4)', () => {
    const { dir, run } = createSandbox();

    // Backups legados da Família 1 na raiz.
    const legacyDaily = path.join(dir, 'backups/daily');
    const legacyWeekly = path.join(dir, 'backups/weekly');
    mkdirSync(legacyDaily, { recursive: true });
    mkdirSync(legacyWeekly, { recursive: true });
    const legacy1 = path.join(legacyDaily, 'finah-20250101-030000.dump');
    const legacy2 = path.join(legacyDaily, 'finah-20250102-030000.dump');
    const legacyW = path.join(legacyWeekly, 'finah-20250105-030000.dump');
    writeFileSync(legacy1, 'legado1');
    writeFileSync(legacy2, 'legado2');
    writeFileSync(legacyW, 'legadoW');

    // Dumps antigos dentro das novas pastas (central e duas Famílias).
    const centralDaily = path.join(dir, 'backups/central/daily');
    const hh1Daily = path.join(dir, `backups/households/${HH_1}/daily`);
    const hhADaily = path.join(dir, `backups/households/${HH_A}/daily`);
    mkdirSync(centralDaily, { recursive: true });
    mkdirSync(hh1Daily, { recursive: true });
    mkdirSync(hhADaily, { recursive: true });
    for (const old of ['finah_central-20260101-030000.dump', 'finah_central-20260102-030000.dump']) {
      writeFileSync(path.join(centralDaily, old), 'old');
      writeFileSync(path.join(centralDaily, old.replace('.dump', '.retrato')), 'old');
    }
    for (const old of ['hh_familia_a-20260101-030000.dump', 'hh_familia_a-20260102-030000.dump']) {
      writeFileSync(path.join(hhADaily, old), 'old');
      writeFileSync(path.join(hhADaily, old.replace('.dump', '.retrato')), 'old');
    }

    // 1) Falha no pg_dump de hh_familia_a: preserva os 2 dumps anteriores dela e envia os outros bancos.
    const failDump = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '1',
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|hh_familia_a\n`,
      FAIL_DUMP_DB: 'hh_familia_a',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(failDump.status).toBe(1);
    expect(failDump.calls).toContain('rclone copy ');
    expect(failDump.calls).not.toMatch(/^age .*hh_familia_a-/m);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.dump'))).toHaveLength(2);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.partial'))).toHaveLength(0);

    // 2) Falha na validação de hh_familia_a: preserva os 2 dumps anteriores dela e envia os outros bancos.
    const failVal = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '1',
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|hh_familia_a\n`,
      FAIL_VALIDATE_DB: 'hh_familia_a',
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(failVal.status).toBe(1);
    expect(failVal.calls).toContain('rclone copy ');
    expect(failVal.calls).not.toMatch(/^age .*hh_familia_a-/m);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.dump'))).toHaveLength(2);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.partial'))).toHaveLength(0);
    // Legados intocados.
    expect(existsSync(legacy1)).toBe(true);
    expect(existsSync(legacy2)).toBe(true);
    expect(existsSync(legacyW)).toBe(true);

    // 3) Rodada boa com BACKUP_KEEP_DAILY=2 em pastas com 2 dumps antigos + 1 novo (independe do segundo atual).
    for (const old of ['finah_central-20260103-030000.dump', 'finah_central-20260104-030000.dump']) {
      writeFileSync(path.join(centralDaily, old), 'old');
      writeFileSync(path.join(centralDaily, old.replace('.dump', '.retrato')), 'old');
    }
    for (const old of ['finah-20260103-030000.dump', 'finah-20260104-030000.dump']) {
      writeFileSync(path.join(hh1Daily, old), 'old');
      writeFileSync(path.join(hh1Daily, old.replace('.dump', '.retrato')), 'old');
    }
    const ok = run('backup.sh', [], {
      BACKUP_KEEP_DAILY: '2',
      BACKUP_KEEP_WEEKLY: '1',
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n${HH_A}|hh_familia_a\n`,
    });
    expect(ok.status).toBe(0);
    expect(readdirSync(centralDaily).filter((f) => f.endsWith('.dump'))).toHaveLength(2);
    expect(readdirSync(hh1Daily).filter((f) => f.endsWith('.dump'))).toHaveLength(2);
    expect(readdirSync(hhADaily).filter((f) => f.endsWith('.dump'))).toHaveLength(2);
    expect(existsSync(legacy1)).toBe(true);
    expect(existsSync(legacy2)).toBe(true);
    expect(existsSync(legacyW)).toBe(true);
  });

  it('pasta local vazia com envio off-site usa apenas rclone copy e nunca sync/delete/purge (F4, F7)', () => {
    const { run } = createSandbox();
    const { status, calls } = run('backup.sh', [], {
      HOUSEHOLDS_ROWS: `${HH_1}|finah\n`,
      RCLONE_REMOTE: 'gdrive:finah-backups',
      BACKUP_AGE_RECIPIENT: 'age1teste',
    });
    expect(status).toBe(0);
    expect(calls).toContain('rclone copy ');
    expect(calls).not.toMatch(/rclone (sync|delete|purge)\b/);
  });

  it('docker-compose.yml mantém rclone exclusivo do serviço backup (C14 / F3)', () => {
    const compose = readFileSync('docker-compose.yml', 'utf8');
    const servicesBlock = compose.split(/^services:\n/m)[1]!.split(/^networks:\n/m)[0]!;
    const blocks = servicesBlock.split(/\n(?= {2}[a-z0-9_-]+:\n)/);
    for (const block of blocks) {
      const name = block.trimStart().split(':')[0];
      if (name === 'backup') {
        expect(block).toContain('/config/rclone');
        expect(block).toContain('RCLONE_REMOTE');
      } else {
        expect(block, `serviço ${name} não pode receber rclone`).not.toContain('rclone');
        expect(block, `serviço ${name} não pode receber RCLONE_REMOTE`).not.toContain('RCLONE_REMOTE');
      }
    }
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
    expect(readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8')).toContain('"status":"ok"');

    // Confirma log_min_messages=panic e criação fechada (PUBLIC + finah_admin) para cada banco, em sequência.
    const restoreLines = calls.split('\n').filter((l) => l.startsWith('pg_restore '));
    expect(restoreLines).toHaveLength(4);
    for (const line of restoreLines) {
      expect(line).toContain('log_min_messages=panic');
    }
    // Execução sequencial: cada banco cria -> restaura -> derruba antes de o próximo criar.
    const seqEvents = calls
      .split('\n')
      .map((l) => {
        if (l.includes('create database "finah_ensaio"')) return 'create';
        if (l.startsWith('pg_restore ')) return 'restore';
        if (l.includes('drop database if exists "finah_ensaio"')) return 'drop';
        return null;
      })
      .filter((e): e is 'create' | 'restore' | 'drop' => e !== null);
    // Antes do 1º banco há um drop de sobra; depois cada ciclo faz create -> restore -> drop.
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

  it('ensaio.sh com 2 Famílias: falha na 2ª reprova o conjunto inteiro, grava error e não vaza valores (F5, F6)', () => {
    const { dir, run } = createSandbox();
    const rows = `${HH_1}|finah\n${HH_A}|hh_familia_a\n`;
    expect(run('backup.sh', [], { HOUSEHOLDS_ROWS: rows }).status).toBe(0);

    // Caso 1: saldo divergente na 2ª Família (1ª passou, conjunto falha).
    const saldoDif = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: rows, FAIL_SALDO_DB: 'hh_familia_a' });
    expect(saldoDif.status).toBe(1);
    expect(saldoDif.stdout).toContain('finah saldos: 1 conferidos, passou');
    expect(saldoDif.stdout).toContain('hh_familia_a saldos: 1 conferidos, 1 diferentes, falhou');
    expect(saldoDif.stdout).toContain('FALHOU');
    expect(saldoDif.stdout + saldoDif.stderr).not.toContain('98765432');
    expect(readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8')).toContain('"status":"error"');

    // Caso 2: pg_restore falha na 2ª Família (saída do pg_restore descartada, sem vazar saldo/email/senha).
    const restoreErr = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: rows, FAIL_RESTORE_DB: 'hh_familia_a' });
    expect(restoreErr.status).toBe(1);
    expect(restoreErr.stdout).toContain('o arquivo não restaurou (hh_familia_a)');
    expect(restoreErr.stdout + restoreErr.stderr).not.toContain('98765432');
    expect(restoreErr.stdout + restoreErr.stderr).not.toContain('segredo@exemplo.test');
    expect(restoreErr.stdout + restoreErr.stderr).not.toContain('senha-falsa-123');
    expect(readFileSync(path.join(dir, 'status/restore-drill.json'), 'utf8')).toContain('"status":"error"');

    // Caso 3: dump da 2ª Família ausente na pasta dela (mesmo com arquivo legado na raiz).
    const hhADaily = path.join(dir, `backups/households/${HH_A}/daily`);
    for (const f of readdirSync(hhADaily)) rmSync(path.join(hhADaily, f));
    const missing = run('ensaio.sh', [], { HOUSEHOLDS_ROWS: rows });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('nenhum backup local encontrado (hh_familia_a)');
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

  it('restore.sh encontra latest, latest:<banco> e latest:<uuid> nas novas pastas e recusa bancos ativos (F6)', () => {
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

    // Recusa path traversal em latest:<alvo> sem chamar psql.
    const badLatest = run('restore.sh', ['latest:../etc', 'finah_restore_ok']);
    expect(badLatest.status).toBe(1);
    expect(badLatest.calls).toBe('');

    for (const live of ['finah', 'finah_central', 'hh_familia_a', 'hh_familia_b']) {
      const blocked = run('restore.sh', ['latest', live]);
      expect(blocked.status).toBe(1);
      expect(blocked.calls).not.toContain('pg_restore');
      expect(blocked.calls).not.toContain('drop database');
    }

    const prov = run('restore.sh', ['latest', 'hh_em_preparo'], {
      HOUSEHOLDS_ALL_ROWS: `${HH_1}|finah\n${HH_A}|hh_em_preparo\n`,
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
