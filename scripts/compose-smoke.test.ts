import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Trava e isolamento do scripts/compose-smoke.sh (EDU-195), com um `docker` falso. O script apaga volumes, então este
 * teste nunca pode alcançar o Docker de verdade:
 * - roda uma cópia numa pasta temporária, com um PATH só com o `docker` e o `curl` falsos e as ferramentas da lista;
 * - antes de cada execução, `preparar()` confere que é o falso que responde e para o teste se não for;
 * - DOCKER_HOST aponta para um endereço que não existe e o ambiente é montado do zero (sem herdar nada da CI).
 */
const SCRIPTS = ['compose-smoke.sh', 'seed-refusal.sh'];
const FERRAMENTAS = ['cat', 'cut', 'dirname', 'grep', 'mktemp', 'rm', 'sed', 'seq', 'sleep', 'tail'];
const PROJETO = 'finah-smoke';
/** O que toda chamada do Docker precisa receber. Vazio conta como definido: ausente, o valor do .env valeria. */
const DO_TESTE: Record<string, string> = {
  COMPOSE_PROJECT_NAME: PROJETO,
  COMPOSE_FILE: 'docker-compose.yml',
  COMPOSE_PROFILES: '',
  FINAH_IMAGE: 'finah-smoke:local',
  BACKUP_DIR: './backups/smoke',
  APP_BIND: '127.0.0.1',
  APP_PORT: '13900',
  DB_PORT: '15900',
  RCLONE_REMOTE: '',
  BACKUP_AGE_RECIPIENT: '',
  RCLONE_CONFIG_DIR: './backups/smoke-rclone',
};
/** Valores inventados no lugar dos de uma instalação de verdade. Nenhum pode chegar ao Docker. */
const DE_FORA: Record<string, string> = {
  COMPOSE_PROJECT_NAME: 'finah',
  COMPOSE_FILE: 'docker-compose.yml:outro.yml',
  COMPOSE_PROFILES: 'vps',
  FINAH_IMAGE: 'finah:local',
  BACKUP_DIR: './backups',
  APP_BIND: '0.0.0.0',
  APP_PORT: '3000',
  DB_PORT: '5432',
  RCLONE_REMOTE: 'destino-inventado:pasta',
  BACKUP_AGE_RECIPIENT: 'age1inventada',
  RCLONE_CONFIG_DIR: './docker/backup/rclone',
};

const noSistema = (nome: string) => {
  const achado = ['/usr/bin', '/bin'].map((d) => join(d, nome)).find((f) => existsSync(f));
  if (!achado) throw new Error(`ferramenta ausente: ${nome}`);
  return achado;
};
const BASH = noSistema('bash');

let dir: string;
let bin: string;
let senha: string;

const executavel = (arquivo: string, corpo: string) => {
  writeFileSync(arquivo, `#!${BASH}\n${corpo}`);
  chmodSync(arquivo, 0o755);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'compose-smoke-'));
  bin = join(dir, 'bin');
  senha = randomUUID();
  mkdirSync(bin);
  mkdirSync(join(dir, 'scripts'));
  for (const f of SCRIPTS) copyFileSync(join(import.meta.dirname, f), join(dir, 'scripts', f));
  for (const f of FERRAMENTAS) symlinkSync(noSistema(f), join(bin, f));
  writeFileSync(
    join(dir, '.env'),
    [
      ...Object.entries(DE_FORA).map(([nome, valor]) => `${nome}=${valor}`),
      'POSTGRES_PASSWORD=inventada1',
      'FINAH_APP_DB_PASSWORD=inventada2',
      'FINAH_PROVISIONER_DB_PASSWORD=inventada3',
      `OPS_HEALTH_TOKEN=${'x'.repeat(32)}`,
      '',
    ].join('\n'),
  );
  // Só comandos internos do bash: anota o ambiente e os argumentos. O seed "passa" em production, então o script
  // falha nessa conferência e sai pelo trap, já tendo feito up, exec, build, ps, run e logs.
  executavel(
    join(bin, 'docker'),
    `if [ "\${1:-}" = quem-responde ]; then echo "${senha}"; exit 0; fi
echo "${Object.keys(DO_TESTE)
      .map((nome) => `\${${nome}-ausente}|`)
      .join('')}$*" >> "${dir}/chamadas"
`,
  );
  executavel(join(bin, 'curl'), `echo "$*" >> "${dir}/enderecos"\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ambiente = (extra: Record<string, string>, path: string) => ({
  NODE_ENV: 'test' as const,
  PATH: path,
  HOME: dir,
  TMPDIR: dir,
  DOCKER_HOST: `unix://${dir}/nao-existe.sock`,
  ...extra,
});

/** Para o teste, sem executar o script, se `docker` não for o falso. Só chama `docker` depois de conferir o caminho. */
const preparar = (env: ReturnType<typeof ambiente>) => {
  for (const f of SCRIPTS) {
    const desvio = /bin\/docker|\bPATH=|command -p|DOCKER_HOST|DOCKER_CONTEXT|docker (-H|--host|--context)/;
    if (desvio.test(readFileSync(join(dir, 'scripts', f), 'utf8')))
      throw new Error(`${f} desvia do docker falso`);
  }
  const sh = (cmd: string) => spawnSync(BASH, ['-c', cmd], { cwd: dir, encoding: 'utf8', env }).stdout.trim();
  if (sh('type -P docker') !== join(bin, 'docker')) throw new Error('docker não é o falso');
  if (sh('docker quem-responde') !== senha) throw new Error('o docker falso não respondeu');
};

const smoke = (extra: Record<string, string> = {}, path = bin) => {
  const env = ambiente(extra, path);
  preparar(env);
  return spawnSync(BASH, ['scripts/compose-smoke.sh'], { cwd: dir, encoding: 'utf8', env, timeout: 20_000 });
};
const linhas = (arquivo: string) =>
  existsSync(join(dir, arquivo)) ? readFileSync(join(dir, arquivo), 'utf8').split('\n').filter(Boolean) : [];
const chamadas = () =>
  linhas('chamadas').map((linha) => {
    const partes = linha.split('|');
    const nomes = Object.keys(DO_TESTE);
    return {
      ambiente: Object.fromEntries(nomes.map((nome, i) => [nome, partes[i]])),
      args: partes.slice(nomes.length).join('|'),
    };
  });

describe('a proteção deste teste', () => {
  it('outro docker no PATH: para antes de chamá-lo e antes do script', () => {
    const outro = join(dir, 'outro');
    mkdirSync(outro);
    executavel(join(outro, 'docker'), `echo chamado >> "${dir}/outro-chamado"\n`);
    expect(() => smoke({ GITHUB_ACTIONS: 'true' }, `${outro}:${bin}`)).toThrow('docker não é o falso');
    expect(existsSync(join(dir, 'outro-chamado'))).toBe(false);
    expect(chamadas()).toEqual([]);
  });

  it('sem o docker falso: para', () => {
    rmSync(join(bin, 'docker'));
    expect(() => smoke({ GITHUB_ACTIONS: 'true' })).toThrow('docker não é o falso');
  });
});

describe('compose-smoke.sh: trava', () => {
  it.each<[string, Record<string, string>]>([
    ['sem nada', {}],
    ['só CI=true', { CI: 'true' }],
    ['GITHUB_ACTIONS diferente de true', { GITHUB_ACTIONS: 'false', CI: 'true' }],
    ['confirmação vazia', { SMOKE_MAQUINA_DESCARTAVEL: '' }],
    ['confirmação errada (1)', { SMOKE_MAQUINA_DESCARTAVEL: '1' }],
    ['confirmação errada (sim)', { SMOKE_MAQUINA_DESCARTAVEL: 'sim' }],
    ['confirmação com sobra', { SMOKE_MAQUINA_DESCARTAVEL: 'sim-pode-apagar ' }],
  ])('%s: recusa sem chamar o Docker, nem na saída', (_caso, env) => {
    const r = smoke(env);
    expect(r.status).toBe(1);
    expect(chamadas()).toEqual([]);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('recusado');
    expect(r.stderr).toContain('máquina descartável, sem dados');
    expect(r.stderr).toContain('SMOKE_MAQUINA_DESCARTAVEL=sim-pode-apagar');
  });
});

describe('compose-smoke.sh: passa da trava só com valores do teste', () => {
  const confirmacoes: [string, Record<string, string>][] = [
    ['GITHUB_ACTIONS=true', { GITHUB_ACTIONS: 'true' }],
    ['confirmação exata', { SMOKE_MAQUINA_DESCARTAVEL: 'sim-pode-apagar' }],
  ];
  const ambientes: [string, Record<string, string>][] = [
    ['só o .env com outro projeto', {}],
    [
      'ambiente com outro projeto',
      { ...DE_FORA, COMPOSE_PROJECT_NAME: 'finah-dev', BASE_URL: 'https://outro.example.com' },
    ],
  ];
  it.each(confirmacoes.flatMap(([c, a]) => ambientes.map(([n, b]) => [c, n, { ...a, ...b }] as const)))(
    '%s, %s: toda chamada usa o projeto descartável, inclusive a limpeza',
    (_confirmacao, _ambiente, env) => {
      const r = smoke(env);
      expect(r.stderr).not.toContain('recusado');
      expect(r.stderr).toContain('deveria sair com 1 (saiu com 0)');
      const feitas = chamadas();
      const args = feitas.map((c) => c.args);
      expect(args[0]).toBe('compose up -d --build');
      for (const inicio of ['compose exec', 'build', 'compose ps', 'run', 'compose logs'])
        expect(args.some((a) => a.startsWith(inicio))).toBe(true);
      expect(args.slice(-2)).toEqual(['rmi -f finah-seed-smoke:local', 'compose down -v --remove-orphans']);
      for (const c of feitas) expect(c.ambiente).toEqual(DO_TESTE);
      expect(linhas('enderecos')).toEqual(['-fsS http://127.0.0.1:13900/api/health']);
    },
  );

  it('o resto do script não troca o projeto: um só lugar define o nome e nenhum comando usa -p', () => {
    const codigo = readFileSync(join(dir, 'scripts/compose-smoke.sh'), 'utf8')
      .split('\n')
      .filter((linha) => !linha.trimStart().startsWith('#'))
      .join('\n');
    expect(codigo.match(/COMPOSE_PROJECT_NAME/g)).toHaveLength(1);
    expect(codigo).toContain(`export COMPOSE_PROJECT_NAME=${PROJETO}\n`);
    expect(codigo).not.toMatch(/compose\s+(-p|--project-name)/);
  });
});
