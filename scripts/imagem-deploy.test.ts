import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Passo "Guarda a imagem atual" do deploy.yml (EDU-198): o `run` é lido do arquivo e roda com `ssh` e `docker` falsos
 * no PATH. Sem a imagem atual, o passo falha e o deploy para antes de mexer na produção. Nomes inventados.
 */
const REPO = join(import.meta.dirname, '..');
const YML = readFileSync(join(REPO, '.github/workflows/deploy.yml'), 'utf8');
const NOME = '      - name: Guarda a imagem atual (para voltar atrás)\n';
const PASSO = YML.split(NOME)[1]?.split('\n      - ')[0] ?? '';
const RUN = (PASSO.split('        run: |\n')[1] ?? '').replace(/^ {10}/gm, '');

let dir: string;

const executavel = (nome: string, corpo: string) => {
  writeFileSync(join(dir, 'bin', nome), `#!/usr/bin/env bash\n${corpo}`);
  chmodSync(join(dir, 'bin', nome), 0o755);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imagem-deploy-'));
  mkdirSync(join(dir, 'bin'));
  // ssh falso: roda o comando remoto aqui, com o docker falso; SSH_CAIDO simula a conexão perdida.
  executavel('ssh', '[ -z "${SSH_CAIDO:-}" ] || exit 255\n[ "$1" = vps ] || exit 97\nexec bash -c "$2"\n');
  executavel(
    'docker',
    `echo "$*" >> "${join(dir, 'chamadas')}"
[ "\${*:1:2}" = "image inspect" ] && { [ -n "\${SEM_IMAGEM:-}" ] && exit 1; exit 0; }
[ "\${1}" = tag ] && { [ -n "\${TAG_FALHA:-}" ] && exit 1; exit 0; }
exit 99
`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Roda o passo como o Actions (`bash -e`). */
function passo(env: Record<string, string> = {}) {
  writeFileSync(join(dir, 'passo.sh'), RUN);
  const r = spawnSync('bash', ['-e', join(dir, 'passo.sh')], {
    cwd: REPO,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      GITHUB_OUTPUT: join(dir, 'saida'),
      ...env,
    },
  });
  const ler = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
  return {
    codigo: r.status,
    publico: r.stdout + r.stderr,
    saida: ler(join(dir, 'saida')),
    chamadas: ler(join(dir, 'chamadas')),
  };
}

describe('passo "Guarda a imagem atual" do deploy.yml', () => {
  it('o passo existe e vem antes de marcar a publicação em andamento', () => {
    expect(RUN).toContain('finah:previous');
    expect(YML.indexOf(NOME)).toBeGreaterThan(-1);
    expect(YML.indexOf(NOME)).toBeLessThan(YML.indexOf('      - name: Marca publicação em andamento'));
  });

  it('com a imagem atual: guarda como finah:previous e o deploy segue', () => {
    const r = passo();
    expect(r.codigo).toBe(0);
    expect(r.chamadas).toContain('image inspect finah:local');
    expect(r.chamadas).toContain('tag finah:local finah:previous');
    expect(r.saida).toBe('guardada=sim\n');
  });

  it('sem a imagem atual: o passo falha, não guarda nada e não libera a volta automática', () => {
    const r = passo({ SEM_IMAGEM: '1' });
    expect(r.codigo).not.toBe(0);
    expect(r.chamadas).not.toContain('tag ');
    expect(r.saida).toBe('');
    expect(r.publico).toContain('::error::');
    expect(r.publico).not.toContain('imagem atual guardada: sim');
  });

  it('a imagem existe mas etiquetar falha: o passo falha e não diz que guardou', () => {
    const r = passo({ TAG_FALHA: '1' });
    expect(r.codigo).not.toBe(0);
    expect(r.chamadas).toContain('tag finah:local finah:previous');
    expect(r.saida).toBe('');
    expect(r.publico).toContain('::error::');
    expect(r.publico).not.toContain('imagem atual guardada: sim');
  });

  it('conexão perdida: o passo falha e não diz que guardou', () => {
    const r = passo({ SSH_CAIDO: '1' });
    expect(r.codigo).not.toBe(0);
    expect(r.saida).toBe('');
  });

  it('o passo de volta só roda se a imagem foi guardada', () => {
    expect(YML).toContain("steps.imagem.outputs.guardada == 'sim'");
  });
});
