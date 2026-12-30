import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Trava e isolamento do scripts/compose-smoke.sh (EDU-195) e a prova do backup do deploy (EDU-196), com um `docker`
 * falso. O script apaga volumes, então este teste nunca pode alcançar o Docker de verdade:
 * - roda uma cópia numa pasta temporária, com um PATH só com o `docker` e o `curl` falsos e as ferramentas da lista;
 * - antes de cada execução, `preparar()` confere que é o falso que responde e para o teste se não for;
 * - DOCKER_HOST aponta para um endereço que não existe e o ambiente é montado do zero (sem herdar nada da CI).
 */
const SCRIPTS = ['compose-smoke.sh', 'seed-refusal.sh', 'backup-deploy.sh'];
const FERRAMENTAS = 'bash cat cut dirname grep mktemp rm sed seq sh sleep tail tee wc'.split(' ');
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

/** Anota o ambiente e os argumentos (só a primeira linha) de cada chamada; `resto` é o que o docker falso faz depois. */
const dockerFalso = (resto = '') =>
  executavel(
    join(bin, 'docker'),
    `if [ "\${1:-}" = quem-responde ]; then echo "${senha}"; exit 0; fi
args="$*"
echo "${Object.keys(DO_TESTE)
      .map((nome) => `\${${nome}-ausente}|`)
      .join('')}\${args%%$'\\n'*}" >> "${dir}/chamadas"
${resto}`,
  );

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
  // O seed "passa" em production, então o script falha nessa conferência e sai pelo trap, já tendo feito up, exec,
  // build, ps, run e logs.
  dockerFalso();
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
  const desvio = /bin\/docker|\bPATH=|command -p|DOCKER_HOST|DOCKER_CONTEXT|docker (-H|--host|--context)/;
  // `bash -l`, `sh -lc`, `--login` e /etc/profile recarregariam o PATH do sistema.
  const login = /(?<![\w.])(?:ba)?sh\s+(?:-\S+\s+)*(?:-[a-zA-Z]*l[a-zA-Z]*\b|--login\b)|\/etc\/profile/;
  for (const f of SCRIPTS) {
    const codigo = readFileSync(join(dir, 'scripts', f), 'utf8');
    if (desvio.test(codigo) || login.test(codigo)) throw new Error(`${f} desvia do docker falso`);
  }
  const sh = (cmd: string) => spawnSync(BASH, ['-c', cmd], { cwd: dir, encoding: 'utf8', env }).stdout.trim();
  if (sh('type -P docker') !== join(bin, 'docker')) throw new Error('docker não é o falso');
  if (sh('docker quem-responde') !== senha) throw new Error('o docker falso não respondeu');
};

const smoke = (extra: Record<string, string> = {}, path = bin, script = 'compose-smoke.sh') => {
  const env = ambiente(extra, path);
  preparar(env);
  return spawnSync(BASH, [`scripts/${script}`], { cwd: dir, encoding: 'utf8', env, timeout: 20_000 });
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

  // Sem confirmação no ambiente: se a proteção falhasse, o script ainda pararia na trava.
  it.each(['bash -l -c true', 'sh -lc true', 'bash -e --login -c true', '. /etc/profile'])(
    'script que recarrega o PATH do sistema (%s): para antes de chamar o docker',
    (linha) => {
      const f = join(dir, 'scripts/backup-deploy.sh');
      writeFileSync(f, `${readFileSync(f, 'utf8')}${linha}\n`);
      executavel(join(bin, 'docker'), `echo chamado >> "${dir}/docker-chamado"\n`);
      expect(() => smoke()).toThrow('backup-deploy.sh desvia do docker falso');
      expect(existsSync(join(dir, 'docker-chamado'))).toBe(false);
    },
  );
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

/**
 * A prova do backup do deploy (EDU-196): o começo do compose-smoke.sh (trava e valores do teste) e a função
 * `backup_do_deploy`, lidos do arquivo, com o backup-deploy.sh de verdade. O `docker` falso roda o comando do contêiner
 * com um `backup.sh` falso e troca /proc/1/fd/1 por um arquivo, que é o registro do contêiner. O trecho do contêiner em
 * backup-deploy.sh roda nesta máquina com as ferramentas da lista, inclusive `rm`: cuidado ao mudá-lo.
 * O limite de 30 s é para máquina ocupada: os casos de falha leem o registro 20 vezes.
 */
describe('compose-smoke.sh: backup pelo script do deploy', { timeout: 30_000 }, () => {
  const BANCO = 'finah_inventado';
  const HORA = '2026-01-01T03:00:00-03:00';
  const DETALHE = [
    `[backup] ${HORA} gerando /backups/households/x/daily/${BANCO}-1.dump (${BANCO})`,
    `[backup] ok ${BANCO} (12K)`,
    `[backup] ${HORA} gerando /backups/central/daily/finah_central-1.dump (finah_central)`,
    '[backup] ok finah_central (8K)',
  ];
  const TOTAL = '[backup] ok (2 banco(s))';
  const COMPLETO = [...DETALHE, TOTAL];
  const TEE = '| tee -a /proc/1/fd/1 >&3';

  const arquivo = (nome: string, texto: string[]) =>
    writeFileSync(join(dir, nome), texto.map((l) => `${l}\n`).join(''));
  const noDeploy = (de: string, para: string) => {
    const f = join(dir, 'scripts/backup-deploy.sh');
    const codigo = readFileSync(f, 'utf8');
    expect(codigo.split(de)).toHaveLength(2);
    writeFileSync(
      f,
      codigo.replace(de, () => para),
    );
  };

  type Caso = { antes?: string[]; saida?: string[]; codigo?: number; logs?: string };
  const provar = ({ antes = ['[backup] agendado'], saida = COMPLETO, codigo = 0, logs = '' }: Caso = {}) => {
    const fonte = readFileSync(join(dir, 'scripts/compose-smoke.sh'), 'utf8');
    const comeco = fonte.split('\n# Lê uma variável do .env')[0] ?? '';
    const funcoes =
      /^registro_do_backup\(\) [^]*?^backup_do_deploy\(\) \{\n[^]*?^\}\n/m.exec(fonte)?.[0] ?? '';
    expect(comeco).toContain('export COMPOSE_PROJECT_NAME=');
    expect(funcoes).not.toBe('');
    writeFileSync(
      join(dir, 'scripts/prova.sh'),
      `${comeco}\nPG_DB=${BANCO}\n${funcoes}backup_do_deploy\necho seguiu\n`,
    );
    arquivo('registro', antes);
    arquivo('saida', saida);
    executavel(join(bin, 'backup.sh'), `cat "${dir}/saida"\nexit ${codigo}\n`);
    executavel(join(bin, 'sleep-falso'), '');
    rmSync(join(bin, 'sleep'));
    symlinkSync(join(bin, 'sleep-falso'), join(bin, 'sleep'));
    dockerFalso(`case "$args" in
  'compose logs --no-log-prefix backup')
    ${logs}
    cat "${dir}/registro" ;;
  'compose exec -T backup sh -c '*)
    cat >/dev/null
    no_conteiner="\${7//\\/proc\\/1\\/fd\\/1/${dir}/registro}"
    case "$no_conteiner" in */proc/1*) exit 99 ;; esac
    exec sh -c "$no_conteiner" ;;
  *) exit 98 ;;
esac
`);
    const r = smoke({ GITHUB_ACTIONS: 'true' }, bin, 'prova.sh');
    const publico = r.stdout + r.stderr;
    // Nem quando passa nem quando falha: o detalhe nunca sai.
    for (const s of [BANCO, 'finah_central', '/backups', HORA, '[backup]']) expect(publico).not.toContain(s);
    for (const c of chamadas()) expect(c.ambiente).toEqual(DO_TESTE);
    return { codigo: r.status, seguiu: r.stdout.includes('seguiu'), erro: r.stderr.trim() };
  };
  const recusa = (motivo: string) => ({ codigo: 1, seguiu: false, erro: `✗ backup do deploy: ${motivo}` });
  const TUDO = 'início da Família 1; fim da Família 1; início do central; fim do central; total';

  it('resumo só com total e código e detalhe no registro: passa, com um backup só', () => {
    expect(provar()).toEqual({ codigo: 0, seguiu: true, erro: '' });
    expect(chamadas().filter((c) => c.args.startsWith('compose exec'))).toHaveLength(1);
    expect(readFileSync(join(dir, 'registro'), 'utf8')).toBe(`[backup] agendado\n${COMPLETO.join('\n')}\n`);
  });

  it('registro ainda vazio antes do backup: passa', () => {
    expect(provar({ antes: [] }).codigo).toBe(0);
  });

  it('o registro demora a aparecer: espera e passa', () => {
    const logs = `n=$(grep -c 'compose logs' "${dir}/chamadas"); [ "$n" -ge 4 ] || { echo '[backup] agendado'; exit 0; }`;
    expect(provar({ logs }).codigo).toBe(0);
    expect(chamadas().filter((c) => c.args.startsWith('compose logs'))).toHaveLength(4);
  });

  it('o script do deploy deixa de gravar no registro: falha e diz o que faltou', () => {
    noDeploy(TEE, '| cat >&3');
    expect(provar()).toEqual(recusa(`não chegou ao registro do contêiner: ${TUDO}`));
  });

  it('linhas iguais de um backup anterior não contam', () => {
    noDeploy(TEE, '| cat >&3');
    expect(provar({ antes: COMPLETO })).toEqual(recusa(`não chegou ao registro do contêiner: ${TUDO}`));
  });

  it('só o total chega ao registro: falha', () => {
    noDeploy(TEE, '| tail -n 1 | tee -a /proc/1/fd/1 >&3');
    expect(provar()).toEqual(recusa(`não chegou ao registro do contêiner: ${TUDO.replace('; total', '')}`));
  });

  it.each([
    ['início da Família 1', 0],
    ['fim da Família 1', 1],
    ['início do central', 2],
    ['fim do central', 3],
  ])('falta uma linha (%s): falha e diz qual', (nome, i) => {
    expect(provar({ saida: COMPLETO.filter((_, n) => n !== i) })).toEqual(
      recusa(`não chegou ao registro do contêiner: ${nome}`),
    );
  });

  it('o resumo do deploy passa a mostrar o detalhe: falha sem repeti-lo', () => {
    noDeploy('echo "[backup] código $code"', 'echo "[backup] código $code"\necho "$saida"');
    expect(provar()).toEqual(recusa('o resumo deveria ter só o total de 2 bancos e o código'));
  });

  it('total de um banco só: falha', () => {
    expect(provar({ saida: [...DETALHE.slice(0, 2), '[backup] ok (1 banco(s))'] })).toEqual(
      recusa('o resumo deveria ter só o total de 2 bancos e o código'),
    );
  });

  it.each([1, 75])('backup sai com %i: falha com o código, sem o detalhe', (codigo) => {
    expect(provar({ codigo })).toEqual(recusa(`saiu com ${codigo}`));
  });

  it('registro ilegível: falha antes do backup', () => {
    expect(provar({ logs: 'exit 1' })).toEqual(recusa('não consegui ler o registro do contêiner'));
    expect(chamadas().some((c) => c.args.startsWith('compose exec'))).toBe(false);
  });

  it('entra no lugar do primeiro backup do smoke, sem backup a mais', () => {
    const linhasDoSmoke = readFileSync(join(dir, 'scripts/compose-smoke.sh'), 'utf8').split('\n');
    expect(linhasDoSmoke.filter((l) => l === 'backup_do_deploy')).toHaveLength(1);
    expect(linhasDoSmoke.filter((l) => /^docker compose exec .*\bbackup backup\.sh/.test(l))).toHaveLength(1);
    expect(linhasDoSmoke.indexOf('backup_do_deploy')).toBeLessThan(
      linhasDoSmoke.indexOf('docker compose exec -T backup backup.sh'),
    );
  });
});

describe('compose-smoke.sh: credenciais fora da linha de comando (EDU-205)', { timeout: 30_000 }, () => {
  const SENHA1 = 'senha-seed-inventada-1';
  const SENHA2 = 'senha-seed-inventada-2';
  const SEGREDOS = ['inventada1', 'inventada2', 'inventada3', SENHA1, SENHA2];

  /** Seed recusa em production e aceita em dev; curl responde o bastante para chegar ao 2º login, que falha. */
  const montar = () => {
    symlinkSync(noSistema('sha256sum'), join(bin, 'sha256sum'));
    writeFileSync(
      join(dir, '.env'),
      `${readFileSync(join(dir, '.env'), 'utf8')}${[
        'SEED_USER1_NAME=Pessoa Um',
        'SEED_USER1_EMAIL=um@exemplo.invalid',
        `SEED_USER1_PASSWORD=${SENHA1}`,
        'SEED_USER2_NAME=Pessoa Dois',
        'SEED_USER2_EMAIL=dois@exemplo.invalid',
        `SEED_USER2_PASSWORD=${SENHA2}`,
        '',
      ].join('\n')}`,
    );
    dockerFalso(`if [ "\${1:-}" = run ]; then
  echo "\${DATABASE_URL-ausente}|\${CENTRAL_DATABASE_URL-ausente}|\${SEED_USER1_PASSWORD-ausente}|\${SEED_USER2_PASSWORD-ausente}" >> "${dir}/ambientes"
  case "$args" in *NODE_ENV=production*)
    echo 'O seed só roda com NODE_ENV=development ou NODE_ENV=test (recebido: NODE_ENV="production")' >&2
    exit 1 ;;
  esac
fi
`);
    executavel(
      join(bin, 'curl'),
      `echo "$*" >> "${dir}/enderecos"
for a in "$@"; do case "$a" in password@*) cat "\${a#password@}" >> "${dir}/senhas-lidas"; echo >> "${dir}/senhas-lidas" ;; esac; done
case "$*" in
  *%{http_code}*/privacy) echo 200 ;;
  *%{http_code}*) echo 307 ;;
esac
`,
    );
  };
  const vazamentos = () => {
    const texto = [...chamadas().map((c) => c.args), ...linhas('enderecos')].join('\n');
    return SEGREDOS.filter((s) => texto.includes(s));
  };

  it('seed e login: nenhum valor na linha de comando, e os valores chegam ao contêiner e ao curl', () => {
    montar();
    const r = smoke({ GITHUB_ACTIONS: 'true' });
    expect(r.stderr).toContain('login de um@exemplo.invalid falhou');
    expect(vazamentos()).toEqual([]);
    const runs = chamadas().filter((c) => c.args.startsWith('run '));
    expect(runs).toHaveLength(3);
    for (const c of runs) expect(c.args).toMatch(/-e DATABASE_URL (-e|finah-seed)/);
    expect(linhas('ambientes')).toEqual([
      'postgres://finah_app:inventada2@db:5432/finah|ausente|ausente|ausente',
      'postgres://finah_provisioner:inventada3@db:5432/finah|postgres://finah_provisioner:inventada3@db:5432/finah_central|ausente|ausente',
      `postgres://finah_app:inventada2@db:5432/finah|postgres://finah_app:inventada2@db:5432/finah_central|${SENHA1}|${SENHA2}`,
    ]);
    expect(linhas('senhas-lidas')).toEqual([SENHA1, SENHA1]);
    expect(linhas('enderecos').some((l) => l.includes('password@'))).toBe(true);
    // A pasta temporária (cookies e senha) some no fim.
    expect(readdirSync(dir).filter((f) => f.startsWith('tmp.'))).toEqual([]);
  });

  it.each([
    [
      'DATABASE_URL do seed',
      '-e NODE_ENV=production -e DATABASE_URL \\',
      '-e NODE_ENV=production -e DATABASE_URL="$SEED_APP_URL" \\',
    ],
    [
      'senha do seed',
      '-e SEED_USER1_NAME -e SEED_USER1_EMAIL -e SEED_USER1_PASSWORD',
      '-e SEED_USER1_NAME -e SEED_USER1_EMAIL -e SEED_USER1_PASSWORD="$SEED_USER1_PASSWORD"',
    ],
  ])('mutação: %s de volta na linha de comando é pega', (_, de, para) => {
    montar();
    const f = join(dir, 'scripts/compose-smoke.sh');
    const codigo = readFileSync(f, 'utf8');
    expect(codigo.split(de)).toHaveLength(2);
    writeFileSync(
      f,
      codigo.replace(de, () => para),
    );
    smoke({ GITHUB_ACTIONS: 'true' });
    expect(vazamentos()).not.toEqual([]);
  });

  it('mutação: senha do login de volta no --data-urlencode é pega', () => {
    montar();
    const f = join(dir, 'scripts/compose-smoke.sh');
    const codigo = readFileSync(f, 'utf8');
    expect(codigo.split('"password@$pw"')).toHaveLength(3);
    writeFileSync(f, codigo.replaceAll('"password@$pw"', '"password=$2"'));
    smoke({ GITHUB_ACTIONS: 'true' });
    expect(vazamentos()).toEqual([SENHA1]);
  });
});

describe(
  'compose-smoke.sh: temporários apagados também na interrupção (EDU-205)',
  { timeout: 30_000 },
  () => {
    const sobras = () => readdirSync(dir).filter((f) => f.startsWith('tmp.'));

    /** O docker falso manda o sinal ao script no `build` do seed, com o arquivo de cookies já criado. */
    const interromper = (sinal: string, script = 'compose-smoke.sh') => {
      dockerFalso(`case "$args" in build*) kill -${sinal} "$PPID"; sleep 1 ;; esac\n`);
      return smoke({ GITHUB_ACTIONS: 'true' }, bin, script);
    };

    it.each([
      ['INT', 130],
      ['TERM', 143],
      ['HUP', 129],
    ])('%s: sai com %i e não deixa temporário', (sinal, codigo) => {
      const r = interromper(sinal);
      expect(r.status).toBe(codigo);
      expect(chamadas().some((c) => c.args.startsWith('compose down -v'))).toBe(true);
      expect(sobras()).toEqual([]);
    });

    /** Só a pasta temporária, o trap e o ops_health; o curl falso interrompe o script com o cabeçalho já gravado. */
    const tokenInterrompido = (mudar = (codigo: string) => codigo) => {
      const fonte = mudar(readFileSync(join(dir, 'scripts/compose-smoke.sh'), 'utf8'));
      const comeco = fonte.split('\n# Lê uma variável do .env')[0] ?? '';
      const temp = /^SMOKE_TMP=[^]*?^trap 'duas_limpar; rm -rf [^\n]*\n/m.exec(fonte)?.[0] ?? '';
      const funcao = /^ops_health\(\) \{\n[^]*?^\}\n/m.exec(fonte)?.[0] ?? '';
      expect(temp).toContain("trap 'exit 143' TERM");
      expect(funcao).toContain('ops_health() {');
      writeFileSync(
        join(dir, 'scripts/prova.sh'),
        `${comeco}\nexport SMOKE_PID=$$\nBASE=http://127.0.0.1:13900\n${temp}${funcao}ops_health token-inventado-${'y'.repeat(24)}\necho seguiu\n`,
      );
      executavel(
        join(bin, 'curl'),
        `echo "$*" >> "${dir}/enderecos"
for a in "$@"; do case "$a" in @*) grep -q token-inventado "\${a#@}" && echo lido >> "${dir}/cabecalho" ;; esac; done
kill -TERM "$SMOKE_PID"
echo 200
`,
      );
      return smoke({ GITHUB_ACTIONS: 'true' }, bin, 'prova.sh');
    };

    it('TERM com o token já no arquivo de cabeçalho: sai com 143 e o arquivo some', () => {
      const r = tokenInterrompido();
      expect(r.status).toBe(143);
      expect(r.stdout).not.toContain('seguiu');
      expect(linhas('cabecalho')).toEqual(['lido']);
      expect(linhas('enderecos')).toHaveLength(1);
      expect(linhas('enderecos')[0]).not.toContain('token-inventado');
      expect(sobras()).toEqual([]);
    });

    it('mutação: cabeçalho de volta na linha de comando é pego', () => {
      tokenInterrompido((codigo) => {
        expect(codigo.split('-H @"$hdr"')).toHaveLength(2);
        return codigo.replace('-H @"$hdr"', () => '-H "Authorization: Bearer $1"');
      });
      expect(linhas('cabecalho')).toEqual([]);
      expect(linhas('enderecos')[0]).toContain('token-inventado');
    });

    it('mutação: cabeçalho num mktemp fora da pasta do smoke (como antes) fica para trás com o token', () => {
      const r = tokenInterrompido((codigo) => {
        expect(codigo.split('hdr="$(mktemp -p "$SMOKE_TMP")"')).toHaveLength(2);
        return codigo.replace('hdr="$(mktemp -p "$SMOKE_TMP")"', 'hdr="$(mktemp)"');
      });
      expect(r.status).toBe(143);
      const sobra = sobras();
      expect(sobra).toHaveLength(1);
      expect(readFileSync(join(dir, sobra[0]!), 'utf8')).toContain('token-inventado');
    });
  },
);
