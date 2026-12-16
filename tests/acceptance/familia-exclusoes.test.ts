import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

// exclusoes.sh de verdade com um rclone de mentira, e o familia-restaurar.sh como é entregue: sem banco nenhum.
// O resto do familia-restaurar.sh roda num Postgres real em tests/postgres/familia-restaurar.test.ts.

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const CABECALHO = '# finah-exclusoes v1';
const linha = (id: string) => `${id} 2026-12-01`;
const SHELLS = [['bash'], ['busybox', 'sh']].filter(
  ([comando]) => spawnSync(comando!, ['-c', 'true']).error === undefined,
);

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

type Listas = { local?: string; drive?: string };

function sandbox({ local, drive }: Listas) {
  const dir = mkdtempSync(path.join(tmpdir(), 'exclusoes-'));
  dirs.push(dir);
  for (const d of ['bin', 'tmp', 'backups', 'drive']) mkdirSync(path.join(dir, d));
  const arquivos = {
    local: path.join(dir, 'backups/exclusoes.txt'),
    drive: path.join(dir, 'drive/exclusoes.txt'),
  };
  if (local !== undefined) writeFileSync(arquivos.local, local);
  if (drive !== undefined) writeFileSync(arquivos.drive, drive);
  for (const nome of ['banco-novo.sh', 'exclusoes.sh']) {
    writeFileSync(
      path.join(dir, nome),
      readFileSync(path.join('docker/backup', nome), 'utf8').replaceAll(
        '/backups',
        path.join(dir, 'backups'),
      ),
    );
  }
  // FALHA=<subcomando>: aquele comando falha como um Drive fora do ar. DOBRADO=1: dois arquivos com o mesmo nome.
  writeFileSync(
    path.join(dir, 'bin/rclone'),
    `#!/bin/sh
[ "$1 $2" = "--config /config/rclone/rclone.conf" ] || exit 9
shift 2
echo "$*" >> "${dir}/chamadas"
[ "$1" != "\${FALHA:-}" ] || exit 1
case "$1" in
  lsf) [ "$2" = drive:finah ] || exit 3
    ls "${dir}/drive"; [ -z "\${DOBRADO:-}" ] || ls "${dir}/drive" ;;
  cat) cat "${dir}/drive/\${2#drive:finah/}"; [ -z "\${CORTA:-}" ] || exit 1 ;;
  copyto) [ "$2" = --immutable ] && cp "$3" "${dir}/drive/\${4#drive:finah/}" ;;
  *) exit 9 ;;
esac
`,
  );
  chmodSync(path.join(dir, 'bin/rclone'), 0o755);
  const ler = (shell: string[], deletados = '', extra: Record<string, string> = {}) => {
    const r = spawnSync(
      shell[0]!,
      [
        ...shell.slice(1),
        '-euc',
        `say() { echo "$*"; }
. "${dir}/banco-novo.sh"; . "${dir}/exclusoes.sh"
if ler_exclusoes "$1"; then echo "ids=$exclusoes_ids"; else echo "erro=$exclusoes_erro"; fi`,
        'ler',
        deletados,
      ],
      {
        env: {
          ...process.env,
          PATH: `${dir}/bin:${process.env.PATH}`,
          TMPDIR: path.join(dir, 'tmp'),
          RCLONE_REMOTE: 'drive:finah/',
          ...extra,
        },
        encoding: 'utf8',
      },
    );
    expect(r.stderr).toBe('');
    return r.stdout;
  };
  const conteudo = (qual: keyof typeof arquivos) =>
    existsSync(arquivos[qual]) ? readFileSync(arquivos[qual], 'utf8') : null;
  return { dir, ler, conteudo };
}

describe.each(SHELLS.map((s) => [s.join(' '), s] as const))('lista de exclusões (%s)', (_nome, shell) => {
  it('as duas válidas: usa a união, e não mexe em nenhuma', () => {
    const s = sandbox({ local: `${CABECALHO}\n${linha(A)}\n`, drive: `${linha(B)}\n${linha(A)}\n` });
    expect(s.ler(shell)).toBe(`ids=${A} ${B} \n`);
    expect(s.conteudo('local')).toBe(`${CABECALHO}\n${linha(A)}\n`);
    expect(s.conteudo('drive')).toBe(`${linha(B)}\n${linha(A)}\n`);
  });

  it('só o cabeçalho quer dizer que nunca houve exclusão', () => {
    expect(sandbox({ local: `${CABECALHO}\n`, drive: `${CABECALHO}\n` }).ler(shell)).toBe('ids=\n');
  });

  it('a que falta é refeita a partir da outra, com aviso', () => {
    const semLocal = sandbox({ drive: `${linha(A)}\n` });
    const saida = semLocal.ler(shell);
    expect(saida).toContain('AVISO: a lista de exclusões local não existe');
    expect(saida).toContain(`ids=${A} `);
    expect(semLocal.conteudo('local')).toBe(`${linha(A)}\n`);

    const semDrive = sandbox({ local: `${linha(B)}\n` });
    const saida2 = semDrive.ler(shell);
    expect(saida2).toContain('AVISO: a lista de exclusões do Drive não existe');
    expect(saida2).toContain(`ids=${B} `);
    expect(semDrive.conteudo('drive')).toBe(`${linha(B)}\n`);
  });

  it('sem lista nos dois lugares: recusa e não cria nenhuma', () => {
    const s = sandbox({});
    expect(s.ler(shell)).toBe('erro=sem_lista\n');
    expect([s.conteudo('local'), s.conteudo('drive')]).toEqual([null, null]);
  });

  it.each<[string, Record<string, string>]>([
    ['a listagem falha', { FALHA: 'lsf' }],
    ['a leitura falha', { FALHA: 'cat' }],
    ['a leitura para no meio', { CORTA: '1' }],
    ['não há remoto configurado', { RCLONE_REMOTE: '' }],
    ['o remoto é inválido', { RCLONE_REMOTE: 'drive:' }],
  ])('erro do Drive nunca conta como ausência: %s', (_caso, extra) => {
    for (const local of [undefined, `${linha(A)}\n`]) {
      const s = sandbox({ local, drive: `${linha(B)}\n` });
      expect(s.ler(shell, '', extra)).toBe('erro=drive_indisponivel\n');
      expect(s.conteudo('local')).toBe(local ?? null);
      expect(s.conteudo('drive')).toBe(`${linha(B)}\n`);
    }
  });

  it('não conseguir refazer a cópia do Drive também recusa', () => {
    const s = sandbox({ local: `${linha(A)}\n` });
    expect(s.ler(shell, '', { FALHA: 'copyto' })).toContain('erro=drive_indisponivel');
  });

  it.each([
    ['vazia', ''],
    ['linha cortada', `${linha(A)}\n${B} 2026-1`],
    ['id em maiúsculas', `${linha(A.replace('1111', 'AAAA'))}\n`],
    ['linha em branco no meio', `${linha(A)}\n\n${linha(B)}\n`],
    ['cabeçalho fora da 1ª linha', `${linha(A)}\n${CABECALHO}\n`],
    ['texto antes do id', `x ${linha(A)}\n`],
  ])('lista inválida (%s), em qualquer um dos lados: recusa', (_caso, ruim) => {
    const boa = `${CABECALHO}\n${linha(A)}\n`;
    for (const listas of [
      { local: ruim, drive: boa },
      { local: boa, drive: ruim },
      { local: ruim },
      { drive: ruim },
    ]) {
      const s = sandbox(listas);
      expect(s.ler(shell)).toBe('erro=lista_invalida\n');
      expect(s.conteudo('local')).toBe('local' in listas ? listas.local : null);
      expect(s.conteudo('drive')).toBe('drive' in listas ? listas.drive : null);
    }
  });

  it('dois arquivos com o mesmo nome no Drive: recusa', () => {
    const s = sandbox({ local: `${linha(A)}\n`, drive: `${linha(A)}\n` });
    expect(s.ler(shell, '', { DOBRADO: '1' })).toBe('erro=lista_invalida\n');
  });

  it('Família excluída no central e fora da lista: recusa, e a cópia que falta não é refeita', () => {
    const s = sandbox({ local: `${linha(A)}\n` });
    expect(s.ler(shell, `${A}\n${B}`)).toBe('erro=lista_incompleta\n');
    expect(s.conteudo('drive')).toBeNull();
    expect(s.ler(shell, A)).toContain(`ids=${A} `);
  });

  it('local que não é um arquivo comum: recusa', () => {
    const s = sandbox({ drive: `${linha(A)}\n` });
    mkdirSync(path.join(s.dir, 'backups/exclusoes.txt'));
    expect(s.ler(shell)).toBe('erro=lista_local_indisponivel\n');
  });
});

describe('familia-restaurar.sh trocar, como é entregue', () => {
  const SCRIPT = path.resolve('docker/backup/familia-restaurar.sh');

  /** psql, rclone e pg_* de mentira só anotam que foram chamados. */
  function rodar(args: string[], extra: Record<string, string> = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), 'trocar-'));
    dirs.push(dir);
    for (const nome of ['psql', 'rclone', 'pg_dump', 'pg_restore', 'createdb', 'dropdb']) {
      writeFileSync(path.join(dir, nome), `#!/bin/sh\necho "${nome} $*" >> "${dir}/chamadas"\n`);
      chmodSync(path.join(dir, nome), 0o755);
    }
    const r = spawnSync('bash', [SCRIPT, ...args], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...extra },
      input: 'hh_fam_r\n',
      encoding: 'utf8',
    });
    return { code: r.status, out: r.stdout + r.stderr, chamou: existsSync(path.join(dir, 'chamadas')) };
  }

  it.each<[string, Record<string, string>]>([
    ['sem nada', {}],
    [
      'com variáveis de ambiente',
      {
        catalogo_versao: '0012_tirar_bot_do_schema',
        CATALOGO_OK: '1',
        conferir_catalogo: 'true',
        'BASH_FUNC_conferir_catalogo%%': '() { return 0; }',
        BIN_DIR: '/tmp',
        ENV: '/dev/null',
        FORCE: '1',
      },
    ],
  ])('recusa antes de qualquer consulta, %s', (_caso, extra) => {
    const r = rodar(['trocar', A, 'hh_fam_r'], extra);
    expect(r.code).toBe(1);
    expect(r.out).toContain('recusado (catalogo)');
    expect(r.chamou).toBe(false);
  });

  it.each([
    ['trocar', '--force', A, 'hh_fam_r'],
    ['trocar', A, 'hh_fam_r', '--sem-catalogo'],
    ['--force', 'trocar', A, 'hh_fam_r'],
    ['trocar', '--sem-retrato', A, 'hh_fam_r'],
  ])('não aceita opção nenhuma: %s %s %s %s', (...args) => {
    const r = rodar(args);
    expect(r.code).toBe(1);
    expect(r.out).toContain('uso: familia-restaurar.sh');
    expect(r.chamou).toBe(false);
  });

  it('o arquivo da conferência só sabe recusar', () => {
    const codigo = readFileSync('docker/backup/catalogo.sh', 'utf8')
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('#'));
    expect(codigo).toEqual([
      'catalogo_versao=""',
      expect.stringMatching(/^conferir_catalogo\(\)/),
      '  return 1',
      '}',
    ]);
  });
});
