import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * scripts/backup-deploy.sh (EDU-193) pelo passo de verdade do deploy.yml: o `run` é lido do arquivo e roda com `ssh`,
 * `docker` e `backup.sh` falsos no PATH. O `docker` falso lê a entrada padrão (sem `</dev/null` ele engoliria o resto
 * do script) e troca /proc/1/fd/1 por um arquivo. Nomes e ids inventados.
 */
const REPO = join(import.meta.dirname, '..');
const YML = readFileSync(join(REPO, '.github/workflows/deploy.yml'), 'utf8');
const PASSO = YML.split('      - name: Backup do banco antes de mexer\n')[1]?.split('\n      - ')[0] ?? '';
const RUN = (PASSO.split('        run: |\n')[1] ?? '').replace(/^ {10}/gm, '');

const BANCO = 'finah_familia_inventada';
const ID = '0192f3a1-1111-4222-8333-0123456789ab';
const DESTINO = 'nuvem-inventada:pasta';
const OK_BANCO = `[backup] ok ${BANCO} (12K)`;
const FIM = (codigo: number) => `[backup] 2026-01-01T03:00:00-03:00 FALHOU (código ${codigo})`;
const DETALHES = '[backup] detalhes só no servidor, no registro do contêiner backup';
const DETALHES_75 =
  '[backup] detalhes no registro do contêiner backup, que recomeça do zero se a publicação trocar o contêiner';

let dir: string;
let registro: string;

const executavel = (nome: string, corpo: string) => {
  writeFileSync(join(dir, 'bin', nome), `#!/usr/bin/env bash\n${corpo}`);
  chmodSync(join(dir, 'bin', nome), 0o755);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'backup-deploy-'));
  registro = join(dir, 'registro');
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'app'));
  executavel('ssh', '[ "$1" = vps ] || exit 97\nexec bash -c "$2"\n');
  executavel(
    'docker',
    `cat >/dev/null
[ -z "\${DOCKER_ERRO:-}" ] || { echo "$DOCKER_ERRO" >&2; exit 1; }
[ "$PWD" = "${join(dir, 'app')}" ] || exit 98
[ "\${*:1:6}" = "compose exec -T backup sh -c" ] || exit 99
exec sh -c "\${7//\\/proc\\/1\\/fd\\/1/$REGISTRO}"
`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Backup = { saida?: (string | Buffer)[]; erro?: string[]; codigo?: number };

/** Roda o passo do deploy.yml como o Actions (`bash -e`). */
function passo({ saida = [], erro = [], codigo = 0 }: Backup, env: Record<string, string> = {}) {
  writeFileSync(join(dir, 'saida'), Buffer.concat(saida.flatMap((l) => [Buffer.from(l), Buffer.from('\n')])));
  writeFileSync(join(dir, 'erro'), erro.map((l) => `${l}\n`).join(''));
  executavel('backup.sh', `cat "${dir}/saida"\ncat "${dir}/erro" >&2\nexit ${codigo}\n`);
  writeFileSync(join(dir, 'passo.sh'), RUN);
  const r = spawnSync('bash', ['-e', join(dir, 'passo.sh')], {
    cwd: REPO,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      APP_DIR: join(dir, 'app'),
      GITHUB_STEP_SUMMARY: join(dir, 'resumo'),
      REGISTRO: registro,
      ...env,
    },
  });
  const ler = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
  const publico = r.stdout + r.stderr;
  return {
    codigo: r.status,
    linhas: publico.split('\n').filter(Boolean),
    publico,
    resumo: ler(join(dir, 'resumo')),
    registro: ler(registro),
  };
}

const semDetalhe = (texto: string) => {
  for (const s of [BANCO, ID, DESTINO, 'pg_dump', '/backups']) expect(texto).not.toContain(s);
};

describe('passo de backup do deploy.yml', () => {
  it('sucesso: mostra só o total e o código, e o deploy segue', () => {
    const r = passo({
      saida: [
        `[backup] gerando /backups/households/${ID}/daily/x.dump (${BANCO})`,
        OK_BANCO,
        `[backup] cópias cifradas enviadas para ${DESTINO} (2 banco(s))`,
        '[backup] ok (2 banco(s))',
      ],
    });
    expect(r.linhas).toEqual(['[backup] ok (2 banco(s))', '[backup] código 0']);
    expect(r.codigo).toBe(0);
  });

  it('um banco falha: o passo fica vermelho e mostra só o total e o código', () => {
    const r = passo({
      saida: [
        `[backup] ERRO: pg_dump falhou (${BANCO}); dumps anteriores preservados`,
        '[backup] ERRO: 1 banco(s) falharam (2 concluído(s))',
        FIM(1),
      ],
      erro: [`pg_dump: error: connection to database "${BANCO}" failed`],
      codigo: 1,
    });
    expect(r.linhas).toEqual([
      '[backup] ERRO: 1 banco(s) falharam (2 concluído(s))',
      '[backup] código 1',
      DETALHES,
    ]);
    expect(r.codigo).toBe(1);
  });

  it.each<[string, Backup]>([
    [
      'id inválido na lista de bancos',
      { saida: [FIM(1)], erro: [`household_id inválido na lista: ${ID}`], codigo: 1 },
    ],
    [
      'erro do pg_dump só na saída de erro',
      { erro: [`pg_dump: error: query failed on "${BANCO}"`], codigo: 2 },
    ],
    ['linha nova que ninguém previu', { saida: [`[backup] resumo novo: ${BANCO}`], codigo: 3 }],
    [
      'total no meio de outra linha',
      { saida: [`x [backup] ERRO: 1 banco(s) falharam (2 concluído(s)) ${BANCO}`], codigo: 1 },
    ],
    ['total de sucesso com código de falha', { saida: ['[backup] ok (2 banco(s))'], codigo: 1 }],
    [
      'texto no lugar do número de falhas',
      { saida: [`[backup] ERRO: ${BANCO} banco(s) falharam (2 concluído(s))`], codigo: 1 },
    ],
    [
      'texto no lugar do número de concluídos',
      { saida: [`[backup] ERRO: 1 banco(s) falharam (${BANCO} concluído(s))`], codigo: 1 },
    ],
    ['sem saída nenhuma', { codigo: 137 }],
  ])('%s: não repete a linha e mantém o código', (_nome, backup) => {
    const r = passo(backup);
    expect(r.linhas).toEqual([
      '[backup] saída não reconhecida',
      `[backup] código ${backup.codigo}`,
      DETALHES,
    ]);
    expect(r.codigo).toBe(backup.codigo);
  });

  it.each([
    ['sem a linha de total', OK_BANCO],
    ['com texto no lugar do número', `[backup] ok (${BANCO} banco(s))`],
    ['com o total de erro', '[backup] ERRO: 1 banco(s) falharam (2 concluído(s))'],
  ])('sucesso %s: avisa, e o código segue o do backup', (_nome, linha) => {
    const r = passo({ saida: [linha] });
    expect(r.linhas).toEqual(['[backup] saída não reconhecida', '[backup] código 0']);
    expect(r.codigo).toBe(0);
  });

  it('duas linhas de total: vale a última', () => {
    const r = passo({ saida: ['[backup] ok (1 banco(s))', '[backup] ok (2 banco(s))'] });
    expect(r.linhas).toEqual(['[backup] ok (2 banco(s))', '[backup] código 0']);
  });

  it.each(['C', 'C.UTF-8'])('byte inválido na saída, em %s: o total ainda aparece', (LC_ALL) => {
    const total = '[backup] ERRO: 1 banco(s) falharam (2 concluído(s))';
    const r = passo({ saida: [Buffer.from([0xff]), total], codigo: 1 }, { LC_ALL });
    expect(r.linhas).toEqual([total, '[backup] código 1', DETALHES]);
  });

  it('75: avisa que só o envio falhou e o deploy segue', () => {
    const r = passo({
      saida: [
        OK_BANCO,
        '[backup] ERRO: o envio off-site falhou; os backups locais estão preservados em /backups',
        FIM(75),
      ],
      erro: [`rclone: falha em ${DESTINO}`],
      codigo: 75,
    });
    expect(r.linhas.slice(0, 3)).toEqual([
      '[backup] só o envio da cópia externa falhou',
      '[backup] código 75',
      DETALHES_75,
    ]);
    expect(r.linhas[3]).toMatch(/^::warning title=Backup sem cópia externa::/);
    expect(r.linhas).toHaveLength(4);
    semDetalhe(r.publico + r.resumo);
    expect(r.codigo).toBe(0);
  });

  it('a saída completa, normal e de erro, fica no registro do contêiner', () => {
    const r = passo({
      saida: [OK_BANCO, '[backup] ERRO: 1 banco(s) falharam (1 concluído(s))'],
      erro: [`pg_dump: error: "${BANCO}"`],
      codigo: 1,
    });
    expect(r.registro.split('\n').filter(Boolean)).toEqual([
      OK_BANCO,
      '[backup] ERRO: 1 banco(s) falharam (1 concluído(s))',
      `pg_dump: error: "${BANCO}"`,
    ]);
    semDetalhe(r.publico);
  });

  it.each([0, 1])('registro do contêiner sem escrita: o código %i continua o do backup', (codigo) => {
    const total =
      codigo === 0 ? '[backup] ok (1 banco(s))' : '[backup] ERRO: 1 banco(s) falharam (0 concluído(s))';
    const r = passo({ saida: [total], codigo }, { REGISTRO: join(dir, 'nao-existe', 'registro') });
    expect(r.linhas.slice(0, 2)).toEqual([total, `[backup] código ${codigo}`]);
    expect(r.codigo).toBe(codigo);
  });

  it('Docker fora do ar ou pasta que não existe: falha sem repetir a mensagem', () => {
    const casos: Record<string, string>[] = [
      { DOCKER_ERRO: `service "${BANCO}" is not running` },
      { APP_DIR: join(dir, BANCO) },
    ];
    for (const env of casos) {
      const r = passo({ saida: ['[backup] ok (1 banco(s))'] }, env);
      expect(r.linhas).toEqual(['[backup] saída não reconhecida', '[backup] código 1', DETALHES]);
      expect(r.codigo).toBe(1);
    }
  });

  it('as linhas de total são as que o backup.sh escreve', () => {
    const backup = readFileSync(join(REPO, 'docker/backup/backup.sh'), 'utf8');
    expect(backup).toContain('echo "[backup] ok ($ok_count banco(s))"');
    expect(backup).toContain(
      'echo "[backup] ERRO: $local_failed banco(s) falharam ($ok_count concluído(s))"',
    );
  });
});
