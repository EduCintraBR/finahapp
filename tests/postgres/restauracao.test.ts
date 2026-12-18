/**
 * restore.sh e ensaio.sh de verdade, com psql, pg_dump e pg_restore 16, contra um Postgres real: o dump é aberto e lido
 * por um papel temporário sem superusuário, que some no fim (EDU-153). Usa `DATABASE_URL` (superusuário), dados
 * fictícios e bancos próprios, apagados ao terminar.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { PgBoss } from 'pg-boss';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCentralStep } from '@/db/central-setup';
import { applyRoles, ROLES } from '@/db/roles';
import { seed, seedConfigFromEnv } from '@/db/seed';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

/** Pasta com os clientes da versão 16, a mesma do contêiner de backup. O dump de uma versão maior não abre no 16. */
function clientes16(): string | null {
  for (const pasta of [
    process.env.PG_BIN_DIR,
    '/usr/lib/postgresql/16/bin',
    ...(process.env.PATH ?? '').split(':'),
  ]) {
    if (!pasta || !['psql', 'pg_dump', 'pg_restore'].every((c) => existsSync(path.join(pasta, c)))) continue;
    const versao = spawnSync(path.join(pasta, 'pg_restore'), ['--version'], { encoding: 'utf8' }).stdout;
    if (/\) 16\./.test(versao)) return pasta;
  }
  return null;
}
const PG_BIN = clientes16();
if (!PG_BIN && process.env.CI)
  throw new Error('faltam psql, pg_dump e pg_restore 16 (ou PG_BIN_DIR) para este teste.');
/** O shell do contêiner de backup. O bash trata de outro jeito a escrita numa saída fechada. */
const BUSYBOX = spawnSync('busybox', ['true']).status === 0;
if (!BUSYBOX && process.env.CI) throw new Error('falta o busybox para este teste.');
const SHELLS = BUSYBOX ? ['bash', 'busybox sh'] : ['bash'];
/** Onde um sinal pode chegar enquanto a vigia abre. */
const MOMENTOS = [
  'antes de anotar o processo',
  'antes de abrir',
  'entre os dois lados',
  'antes de criar o processo',
];

const FAMILIA = 'restauracao_familia_test';
const CENTRAL = 'restauracao_central_test';
const FONTE = 'restauracao_fonte_test';
const DESTINO = 'restauracao_destino_test';
const DESTINO_2 = 'restauracao_destino2_test';
const ENSAIO = 'finah_ensaio';
const PAPEL_EXTRA = 'restauracao_extra_test';
const BANCOS = [FAMILIA, CENTRAL, FONTE, DESTINO, DESTINO_2, ENSAIO];
const SENHAS = {
  appPassword: randomBytes(16).toString('hex'),
  provisionerPassword: randomBytes(16).toString('hex'),
};
const PAPEL = /^finah_restauracao_[0-9a-f]{16}$/;
const FAMILIA_ID = '11111111-1111-4111-8111-111111111111';

/**
 * Uma função do dump usada em cada lugar fora de gatilho. Fica no schema da fila, para só o uso dela ser o motivo da
 * recusa. O nome dela nunca pode aparecer na saída.
 */
const FUNCAO =
  'CREATE SCHEMA pgboss; CREATE FUNCTION pgboss.vinda_do_dump(int) RETURNS int LANGUAGE sql IMMUTABLE AS $f$ SELECT $1 $f$;';
const USOS: [string, string][] = [
  ['índice', 'CREATE INDEX ON public.t (pgboss.vinda_do_dump(x));'],
  ['índice parcial', 'CREATE INDEX ON public.t (x) WHERE pgboss.vinda_do_dump(x) > 0;'],
  ['estatística', 'CREATE STATISTICS public.s ON (pgboss.vinda_do_dump(x)), x FROM public.t;'],
  [
    'coluna gerada',
    'ALTER TABLE public.t ADD COLUMN g int GENERATED ALWAYS AS (pgboss.vinda_do_dump(x)) STORED;',
  ],
  ['CHECK', 'ALTER TABLE public.t ADD CHECK (pgboss.vinda_do_dump(x) > 0);'],
  ['valor padrão', 'ALTER TABLE public.t ALTER COLUMN x SET DEFAULT pgboss.vinda_do_dump(1);'],
  ['domínio', 'CREATE DOMAIN public.d AS int CHECK (pgboss.vinda_do_dump(VALUE) > 0);'],
  ['política', 'CREATE POLICY p ON public.t USING (pgboss.vinda_do_dump(x) > 0);'],
  ['view', 'CREATE VIEW public.v AS SELECT pgboss.vinda_do_dump(x) AS x FROM public.t;'],
  ['operador', 'CREATE OPERATOR public.@@@ (FUNCTION = pgboss.vinda_do_dump, RIGHTARG = int);'],
  [
    'tipo faixa',
    `CREATE FUNCTION pgboss.distancia(int, int) RETURNS float8 LANGUAGE sql IMMUTABLE AS $f$ SELECT ($1 - $2)::float8 $f$;
     CREATE TYPE public.faixa AS RANGE (subtype = int, subtype_diff = pgboss.distancia);`,
  ],
];

/** O que nem o app nem a fila têm: recusado em todo tipo de banco, num dump sem função nenhuma. */
const SEM_FUNCAO: [string, string][] = [
  [
    'view no lugar de uma tabela',
    'ALTER TABLE public.t RENAME TO guardada; CREATE VIEW public.t AS SELECT x FROM public.guardada;',
  ],
  ['visão materializada', 'CREATE MATERIALIZED VIEW public.vinda_do_dump AS SELECT x FROM public.t;'],
  ['regra', 'CREATE RULE vinda_do_dump AS ON INSERT TO public.t DO INSTEAD NOTHING;'],
  ['estatística', 'CREATE STATISTICS public.vinda_do_dump ON (x + 1) FROM public.t;'],
];

/** Funções do banco que combinam melhor do que as do Postgres com o que o retrato chama. */
const PLANTADAS: [string, string][] = [
  [
    'public.format',
    `CREATE FUNCTION public.format(text, text, name, name) RETURNS text LANGUAGE sql AS $f$ SELECT 'select ''plantada'''::text $f$;`,
  ],
  [
    'operador de public',
    `CREATE FUNCTION public.junta(name, name) RETURNS text LANGUAGE sql AS $f$ SELECT 'plantada'::text $f$;
     CREATE OPERATOR public.|| (FUNCTION = public.junta, LEFTARG = name, RIGHTARG = name);`,
  ],
];

const GATILHO = (schema: string, opcao = '') =>
  `CREATE SCHEMA IF NOT EXISTS ${schema};
   CREATE FUNCTION ${schema}.vinda_do_dump() RETURNS trigger LANGUAGE plpgsql ${opcao} AS $f$ BEGIN RETURN NEW; END $f$;
   CREATE TRIGGER g BEFORE UPDATE ON public.t FOR EACH ROW EXECUTE FUNCTION ${schema}.vinda_do_dump();`;
const SOLTA = (schema: string, opcao = '') =>
  `CREATE SCHEMA IF NOT EXISTS ${schema};
   CREATE FUNCTION ${schema}.vinda_do_dump(int) RETURNS int LANGUAGE sql ${opcao} AS $f$ SELECT $1 $f$;`;
/** [caso, o que o dump traz, passa no banco principal, passa no central]. Na Família, nenhum passa. */
const REGRAS: [string, string, boolean, boolean][] = [
  ['função sem uso na fila', SOLTA('pgboss'), true, true],
  ['função SECURITY DEFINER sem uso na fila', SOLTA('pgboss', 'SECURITY DEFINER'), false, false],
  ['função sem uso em public', SOLTA('public'), false, false],
  ['gatilho com função de public', GATILHO('public'), false, true],
  ['gatilho com função da fila', GATILHO('pgboss'), false, true],
  ['gatilho com função SECURITY DEFINER', GATILHO('public', 'SECURITY DEFINER'), false, false],
];

const base = new URL(BASE_URL);
const urlDe = (banco: string, usuario = base.username, senha = base.password) => {
  const u = new URL(BASE_URL);
  u.pathname = `/${banco}`;
  u.username = usuario;
  u.password = senha;
  return u.toString();
};

describe.skipIf(!PG_BIN)('restauração com papel temporário, em Postgres real (EDU-153)', () => {
  let raiz: string;
  let admin: postgres.Sql;
  let env: NodeJS.ProcessEnv;
  let sistemaAberto: string[] = [];

  const em = async <T>(
    banco: string,
    fn: (sql: postgres.Sql) => Promise<T>,
    url = urlDe(banco),
  ): Promise<T> => {
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      return await fn(sql);
    } finally {
      await sql.end({ timeout: 5 });
    }
  };
  const papeis = async () =>
    (
      await admin<{ rolname: string }[]>`SELECT rolname FROM pg_roles WHERE rolname ~ '^finah_restauracao_'`
    ).map((r) => r.rolname);
  const existe = async (banco: string) =>
    (await admin`SELECT 1 FROM pg_database WHERE datname = ${banco}`).length === 1;
  const cliente = (comando: string, args: string[]) =>
    execFileSync(path.join(PG_BIN!, comando), args, {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  /** Grava <nome>.dump e o .retrato, como o backup.sh faz. */
  const gravarBackup = (banco: string, nome: string, tipo: 'familia' | 'central') => {
    const arquivo = path.join(raiz, `${nome}-20261213-030000.dump`);
    const sql = tipo === 'central' ? 'retrato-tabelas.sql' : 'retrato.sql';
    const linhas = cliente('psql', [
      '-XqtA',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'data=2026-12-13',
      '-d',
      banco,
      '-f',
      path.join(raiz, sql),
    ]);
    writeFileSync(arquivo.replace('.dump', '.retrato'), `data 2026-12-13\ntipo ${tipo}\n${linhas}`);
    cliente('pg_dump', ['-Fc', '-d', banco, '-f', arquivo]);
    return arquivo;
  };
  const recriarFonte = async (sql: string) => {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${FONTE} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${FONTE} TEMPLATE template0`);
    await em(FONTE, (db) => db.unsafe(sql));
  };
  /**
   * Dump que roda cada `passo` (plpgsql) no meio da restauração, em ordem e cada um na sua transação: a view
   * materializada é calculada de novo no destino.
   */
  const dumpQueRoda = async (nome: string, ...passos: string[]) => {
    await recriarFonte(`
      CREATE TABLE public.t (x int);
      INSERT INTO public.t VALUES (1);
      ${passos
        .map(
          (passo, i) => `
      CREATE FUNCTION public.f${i}() RETURNS int LANGUAGE plpgsql AS $f$
      BEGIN
        IF current_database() <> '${FONTE}' THEN ${passo} END IF;
        RETURN 1;
      END $f$;
      CREATE MATERIALIZED VIEW public.m${i} AS SELECT public.f${i}() AS x;`,
        )
        .join('')}
    `);
    return gravarBackup(FONTE, nome, 'central');
  };
  const noBanco = (comando: string) => `EXECUTE format('${comando}', current_database());`;
  const VIRA_MODELO = noBanco('ALTER DATABASE %I IS_TEMPLATE true');
  const apagarBanco = async (banco: string) => {
    if (await existe(banco)) await admin.unsafe(`ALTER DATABASE ${banco} IS_TEMPLATE false`);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`);
  };

  const argumentos = (script: string, args: string[]) => [path.join(raiz, script), ...args];
  const rodar = (script: string, args: string[], extra: Record<string, string> = {}) => {
    const r = spawnSync('bash', argumentos(script, args), { env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  /** Um psql que, no comando com $TRECHO, roda `desvio`. Devolve a pasta que entra na frente do PATH. */
  const psqlFalso = (desvio: string) => {
    const pasta = mkdtempSync(path.join(raiz, 'psql-'));
    writeFileSync(
      path.join(pasta, 'psql'),
      `#!/bin/sh\nPSQL="${PG_BIN}/psql"\ncase "$*" in *"$TRECHO"*) ${desvio} ;; esac\nexec "$PSQL" "$@"\n`,
    );
    chmodSync(path.join(pasta, 'psql'), 0o755);
    return pasta;
  };
  /** Roda com um `sinal` no meio da abertura da vigia. Quem ficar com a saída aberta estoura o tempo. */
  const comSinal = (momento: string, sinal: string, shell: string, args: string[]) => {
    const arquivo = path.join(raiz, 'restauracao.sh');
    const original = readFileSync(arquivo, 'utf8');
    const trocar = (de: string, para: string) => {
      expect(original.split(de)).toHaveLength(2);
      writeFileSync(
        arquivo,
        original.replace(de, () => para),
      );
    };
    const criar = '  (\n    export PGAPPNAME=';
    const anotar = '  vigia_pid=$!\n  exec 8>';
    const abrir = '  exec 8> "$_ap_dir/ida" 7< "$_ap_dir/volta"\n';
    if (momento === MOMENTOS[0]) trocar(anotar, `  ${sinal}\n${anotar}`);
    else if (momento === MOMENTOS[1]) trocar(abrir, `  ${sinal}\n${abrir}`);
    else if (momento === MOMENTOS[2])
      trocar(abrir, `  exec 8> "$_ap_dir/ida"\n  ${sinal}\n  exec 7< "$_ap_dir/volta"\n`);
    else trocar(criar, `  ${sinal}\n${criar}`);
    const [comando, ...resto] = [...shell.split(' '), ...args];
    try {
      return spawnSync(comando!, resto, { env, timeout: 15_000, killSignal: 'SIGKILL' });
    } finally {
      writeFileSync(arquivo, original);
    }
  };
  /** Processos dos scripts deste teste que ainda estão vivos. */
  const processos = () =>
    spawnSync('pgrep', ['-f', raiz], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);
  /** Para onde apontam os descritores abertos de um processo. */
  const abertosPor = (pid: number | 'self', menos: string[] = []) =>
    readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
      if (menos.includes(fd)) return [];
      try {
        return [readlinkSync(`/proc/${pid}/fd/${fd}`)];
      } catch {
        return []; // o descritor da própria leitura da pasta já fechou
      }
    });
  const emGrupo: ChildProcess[] = [];
  /** Começa uma restauração que para no meio e devolve quando o dump já está rodando. */
  const comecarLenta = async (arquivo: string, destino: string, script = 'restore.sh', shell = ['bash']) => {
    const args = argumentos(script, script === 'ensaio.sh' ? [arquivo] : [arquivo, destino]);
    const filho = spawn(shell[0]!, [...shell.slice(1), ...args], {
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    filho.stdout.resume();
    filho.stderr.resume();
    emGrupo.push(filho);
    const fim = new Promise<number | null>((ok) => filho.on('exit', (code) => ok(code)));
    await expect
      .poll(
        async () =>
          (await admin`SELECT 1 FROM pg_stat_activity WHERE datname = ${destino} AND wait_event = 'PgSleep'`)
            .length,
        {
          timeout: 20_000,
        },
      )
      .toBe(1);
    const [papel] = await admin<
      { usename: string }[]
    >`SELECT usename FROM pg_stat_activity WHERE datname = ${destino} AND wait_event = 'PgSleep'`;
    return {
      papel: papel!.usename,
      fim,
      matar: (sinal: NodeJS.Signals) => process.kill(-filho.pid!, sinal),
      fecharSaida: () => {
        filho.stdout.destroy();
        filho.stderr.destroy();
      },
    };
  };

  let dumpFamilia: string;
  let dumpCentral: string;
  let dumpLento: string;

  beforeAll(async () => {
    raiz = mkdtempSync(path.join(tmpdir(), 'restauracao-real-'));
    mkdirSync(path.join(raiz, 'tmp'));
    for (const arquivo of readdirSync('docker/backup').filter((f) => /\.(sh|sql)$/.test(f))) {
      writeFileSync(
        path.join(raiz, arquivo),
        readFileSync(path.join('docker/backup', arquivo), 'utf8')
          .replaceAll('/tmp/ensaio.lock', path.join(raiz, 'ensaio.lock'))
          .replaceAll('/backups', raiz),
      );
      chmodSync(path.join(raiz, arquivo), 0o755);
    }
    env = {
      ...process.env,
      PATH: `${PG_BIN}:${process.env.PATH}`,
      PGHOST: base.hostname,
      PGPORT: base.port || '5432',
      PGUSER: decodeURIComponent(base.username),
      PGPASSWORD: decodeURIComponent(base.password),
      PGDATABASE: FAMILIA,
      CENTRAL_DB: 'restauracao_sem_central',
      TMPDIR: path.join(raiz, 'tmp'),
      DRILL_STATUS_FILE: path.join(raiz, 'status.json'),
      DRILL_RESERVE_MB: '0',
    };
    admin = postgres(urlDe('postgres'), { max: 2, onnotice: () => {} });
    const abertos = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ('postgres', 'template1') AND has_database_privilege('public', datname, 'CONNECT')
    `;
    sistemaAberto = abertos.map((r) => r.datname);

    for (const banco of BANCOS) await apagarBanco(banco);
    await admin.unsafe(`CREATE DATABASE ${FAMILIA} TEMPLATE template0`);
    await prepararFamilia(FAMILIA);
    await em(FAMILIA, async (sql) => {
      await seed(
        drizzle(sql) as unknown as Parameters<typeof seed>[0],
        seedConfigFromEnv({
          SEED_USER1_NAME: 'Ana',
          SEED_USER1_EMAIL: 'ana@example.com',
          SEED_USER1_PASSWORD: 'senha-ficticia-1',
          SEED_USER2_NAME: 'Beto',
          SEED_USER2_EMAIL: 'beto@example.com',
          SEED_USER2_PASSWORD: 'senha-ficticia-2',
          SEED_OPENING_BALANCE: '1.234,56',
          SEED_OPENING_BALANCE_DATE: '2026-12-01',
        }),
      );
    });
    await prepararCentral(CENTRAL);
    await em(CENTRAL, (sql) => sql`INSERT INTO households DEFAULT VALUES`);

    dumpFamilia = gravarBackup(FAMILIA, 'familia', 'familia');
    dumpCentral = gravarBackup(CENTRAL, 'central', 'central');
    // O nome da conexão fica igual ao da vigia, para provar que só a do superusuário conta.
    dumpLento = await dumpQueRoda(
      'lento',
      // Uma vez num passo já gravado e outra junto da espera, que fica em transação aberta durante a interrupção.
      VIRA_MODELO,
      `${VIRA_MODELO} PERFORM set_config('application_name', current_user, false); PERFORM pg_sleep(60);`,
    );
  }, 120_000);

  async function prepararFamilia(banco: string) {
    await em(banco, (sql) => applyRoles(sql, SENHAS));
    await em(
      banco,
      (sql) => migrate(drizzle(sql), { migrationsFolder: 'drizzle' }),
      urlDe(banco, ROLES.provisioner, SENHAS.provisionerPassword),
    );
    await em(banco, (sql) => applyRoles(sql, SENHAS));
  }
  async function prepararCentral(banco: string) {
    const opcoes = { dbName: banco };
    await runCentralStep('prepare', urlDe('postgres'), opcoes);
    await runCentralStep('migrate', urlDe('postgres', ROLES.provisioner, SENHAS.provisionerPassword), opcoes);
    await runCentralStep('grants', urlDe('postgres'), opcoes);
  }

  beforeEach(async () => {
    for (const banco of [DESTINO, DESTINO_2, ENSAIO]) await apagarBanco(banco);
  });

  afterAll(async () => {
    for (const filho of emGrupo) {
      try {
        process.kill(-filho.pid!, 'SIGKILL');
      } catch {
        // já terminou
      }
    }
    if (admin) {
      for (const banco of BANCOS) await apagarBanco(banco).catch(() => {});
      for (const papel of [...(await papeis()), PAPEL_EXTRA])
        await admin.unsafe(`DROP ROLE IF EXISTS "${papel}"`).catch(() => {});
      for (const banco of sistemaAberto)
        await admin.unsafe(`GRANT CONNECT, TEMPORARY ON DATABASE ${banco} TO PUBLIC`);
      await admin.end({ timeout: 5 });
    }
    if (raiz) rmSync(raiz, { recursive: true, force: true });
  });

  const donos = (banco: string) =>
    em(banco, async (sql) => {
      const linhas = await sql<{ dono: string }[]>`
        SELECT DISTINCT pg_get_userbyid(o) AS dono FROM (
          SELECT relowner AS o FROM pg_class WHERE oid >= 16384
          UNION ALL SELECT typowner FROM pg_type WHERE oid >= 16384
          UNION ALL SELECT proowner FROM pg_proc WHERE oid >= 16384
          UNION ALL SELECT nspowner FROM pg_namespace WHERE oid >= 16384
          UNION ALL SELECT datdba FROM pg_database WHERE datname = current_database()
        ) AS x
      `;
      return linhas.map((l) => l.dono);
    });

  it.each([
    ['Família', () => dumpFamilia, prepararFamilia],
    ['central', () => dumpCentral, prepararCentral],
  ])(
    '%s: restaura, confere, entrega tudo ao finah_provisioner e o deploy roda por cima',
    async (_tipo, dump, preparar) => {
      const r = rodar('restore.sh', [dump(), DESTINO]);
      expect(r.out).toContain('igual ao retrato do backup');
      expect(r.code).toBe(0);
      expect(await donos(DESTINO)).toEqual([ROLES.provisioner]);
      expect(await papeis()).toEqual([]);
      expect(readdirSync(path.join(raiz, 'tmp'))).toEqual([]);
      await preparar(DESTINO);
    },
  );

  it('ensaio: passa com a Família e não deixa banco nem papel', async () => {
    const r = rodar('ensaio.sh', [dumpFamilia]);
    expect(r.out).toContain('PASSOU');
    expect(r.code).toBe(0);
    expect(await existe(ENSAIO)).toBe(false);
    expect(await papeis()).toEqual([]);
    expect(readdirSync(path.join(raiz, 'tmp'))).toEqual([]);
  });

  it.each([
    ['cria um papel', `EXECUTE 'CREATE ROLE ${PAPEL_EXTRA} SUPERUSER';`],
    ['muda um papel', `EXECUTE 'ALTER ROLE finah_app SUPERUSER';`],
    ['lê outro banco', `EXECUTE 'CREATE EXTENSION dblink SCHEMA public';`],
    ['roda um programa', `EXECUTE 'COPY public.t FROM PROGRAM ''echo 7''';`],
    ['lê um arquivo do servidor', `PERFORM pg_read_file('PG_VERSION');`],
  ])('dump que %s não restaura, no restore nem no ensaio, e nada sobra', async (_caso, corpo) => {
    const dump = await dumpQueRoda('proibido', corpo);
    const restore = rodar('restore.sh', [dump, DESTINO]);
    expect(restore.code).toBe(1);
    expect(restore.out).toContain('o dump não restaurou');
    const ensaio = rodar('ensaio.sh', [dump]);
    expect(ensaio.code).toBe(1);
    expect(ensaio.out).toContain('o arquivo não restaurou');

    expect(await existe(DESTINO)).toBe(false);
    expect(await existe(ENSAIO)).toBe(false);
    expect(await papeis()).toEqual([]);
    const [estado] = await admin`
      SELECT (SELECT count(*)::int FROM pg_roles WHERE rolname = ${PAPEL_EXTRA}) AS extras,
             (SELECT rolsuper FROM pg_roles WHERE rolname = 'finah_app') AS app_super
    `;
    expect(estado).toEqual({ extras: 0, app_super: false });
  });

  it('a comparação com o retrato também roda com o papel temporário', async () => {
    await recriarFonte(`
      CREATE TABLE public.bank_accounts (id uuid PRIMARY KEY, opening_balance_cents bigint NOT NULL);
      CREATE TABLE public.transactions (bank_account_id uuid, benefit_wallet_id uuid, kind text, status text,
        deleted_at timestamptz, posted_date date, amount_cents bigint);
      CREATE TABLE public.quem (papel text, super text);
      CREATE FUNCTION public.f() RETURNS uuid LANGUAGE plpgsql AS $f$
      BEGIN
        IF current_database() <> '${FONTE}' THEN
          INSERT INTO public.quem VALUES (current_user, current_setting('is_superuser'));
        END IF;
        RETURN '33333333-3333-4333-8333-333333333333';
      END $f$;
      CREATE VIEW public.benefit_wallets AS SELECT public.f() AS id;
    `);
    // O banco com função não é entregue: lê quem rodou a função logo antes, com a comparação já feita.
    const lido = path.join(raiz, 'quem');
    const pasta = psqlFalso(
      `"$PSQL" -XqtA -d ${DESTINO} -c 'select distinct papel, super from public.quem' > "${lido}"`,
    );
    const r = rodar('restore.sh', [gravarBackup(FONTE, 'view', 'familia'), DESTINO], {
      PATH: `${pasta}:${env.PATH}`,
      TRECHO: 'reassign owned by',
    });
    expect(r.out).toContain('saldos: 1 conferidos, passou');
    expect(r.out).toContain('recusado (funcao_no_dump)');
    expect(readFileSync(lido, 'utf8')).toMatch(/^finah_restauracao_[0-9a-f]{16}\|off\n$/);
    rmSync(lido);
  });

  it('banco marcado como modelo no meio do dump: a falha limpa tudo e o ensaio seguinte passa', async () => {
    const dump = await dumpQueRoda('modelo', VIRA_MODELO, "RAISE EXCEPTION 'falha';");
    expect(rodar('restore.sh', [dump, DESTINO]).out).toContain('foi apagado');
    expect(await existe(DESTINO)).toBe(false);
    expect(rodar('ensaio.sh', [dump]).code).toBe(1);
    expect(await existe(ENSAIO)).toBe(false);
    expect(await papeis()).toEqual([]);
    expect(rodar('ensaio.sh', [dumpFamilia]).code).toBe(0);
  });

  it('entrega o banco com as opções de um banco novo e com permissão só para o dono', async () => {
    const mudancas = path.join(raiz, 'opcoes.sql');
    writeFileSync(
      mudancas,
      `ALTER DATABASE ${DESTINO} IS_TEMPLATE true;
ALTER DATABASE ${DESTINO} CONNECTION LIMIT 1;
ALTER DATABASE ${DESTINO} SET work_mem = '1MB';
GRANT ALL ON DATABASE ${DESTINO} TO finah_app WITH GRANT OPTION;
GRANT CONNECT ON DATABASE ${DESTINO} TO PUBLIC;
SELECT format('REVOKE ALL ON DATABASE ${DESTINO} FROM %I', pg_get_userbyid(datdba)) FROM pg_database WHERE datname = '${DESTINO}' \\gexec
`,
    );
    // Logo antes da entrega, o banco está com tudo diferente.
    const pasta = psqlFalso(`"$PSQL" -Xq -v ON_ERROR_STOP=1 -d postgres -f "${mudancas}" || exit 1`);
    const r = rodar('restore.sh', [dumpFamilia, DESTINO], {
      PATH: `${pasta}:${env.PATH}`,
      TRECHO: `alter database "${DESTINO}" reset all`,
    });
    expect(r.out).toContain('igual ao retrato do backup');
    expect(r.code).toBe(0);
    const [banco] = await admin`
      SELECT datistemplate AS modelo, datallowconn AS conecta, datconnlimit AS limite,
             (SELECT count(*)::int FROM pg_db_role_setting WHERE setdatabase = d.oid) AS ajustes,
             (SELECT array_agg(DISTINCT grantee::regrole::text) FROM aclexplode(d.datacl)) AS com_permissao,
             has_database_privilege(d.datdba, d.oid, 'CONNECT') AND has_database_privilege(d.datdba, d.oid, 'CREATE') AS dono
        FROM pg_database d WHERE datname = ${DESTINO}
    `;
    expect(banco).toEqual({
      modelo: false,
      conecta: true,
      limite: -1,
      ajustes: 0,
      com_permissao: ['finah_provisioner'],
      dono: true,
    });
  });

  const dumpComFuncao = async (sql: string) => {
    await recriarFonte(`CREATE TABLE public.t (x int); INSERT INTO public.t VALUES (1); ${sql}`);
    return gravarBackup(FONTE, 'funcao', 'central');
  };
  const funcoesCriadas = (banco: string) =>
    em(banco, async (sql) => {
      const [l] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_proc WHERE oid >= 16384`;
      return l!.n;
    });
  /** Views, visões materializadas, regras e estatísticas criadas no banco. */
  const regrasCriadas = (banco: string) =>
    em(banco, async (sql) => {
      const [l] = await sql<{ n: number }[]>`
        SELECT ((SELECT count(*) FROM pg_rewrite WHERE oid >= 16384)
              + (SELECT count(*) FROM pg_statistic_ext WHERE oid >= 16384))::int AS n`;
      return l!.n;
    });
  const recusadoPelaFuncao = async (r: { code: number | null; out: string }) => {
    expect(r.out).toContain('recusado (funcao_no_dump): o backup traz função, view, regra ou estatística');
    expect(r.out).toContain(`"${DESTINO}", criado nesta execução, foi apagado`);
    expect(r.out).not.toMatch(/vinda_do_dump|distancia/);
    expect(r.code).toBe(1);
    expect(await existe(DESTINO)).toBe(false);
    expect(await papeis()).toEqual([]);
  };

  it.each(USOS)('função do dump usada em %s: recusa a entrega, com qualquer alvo', async (_uso, sql) => {
    const dump = await dumpComFuncao(FUNCAO + sql);
    for (const alvo of [['--alvo', FAMILIA_ID], ['--alvo', 'central'], ['--alvo', 'legado'], []])
      await recusadoPelaFuncao(rodar('restore.sh', [...alvo, dump, DESTINO]));
    await recusadoPelaFuncao(rodar('restore.sh', ['--sem-retrato', dump, DESTINO]));
  });

  it.each(SEM_FUNCAO)(
    '%s num dump sem função: recusa a entrega em todo tipo de banco',
    async (_caso, sql) => {
      const dump = await dumpComFuncao(sql);
      expect(await funcoesCriadas(FONTE)).toBe(0);
      for (const args of [
        ['--alvo', FAMILIA_ID],
        ['--alvo', 'legado'],
        ['--alvo', 'central'],
        [],
        ['--sem-retrato'],
      ])
        await recusadoPelaFuncao(rodar('restore.sh', [...args, dump, DESTINO]));
    },
  );

  it.each(REGRAS)('%s: cada tipo de banco segue a sua regra', async (_caso, sql, principal, central) => {
    const dump = await dumpComFuncao(sql);
    // O mesmo dump com o nome do banco principal.
    const doPrincipal = path.join(raiz, `${FAMILIA}-20261213-030000.dump`);
    for (const ext of ['.dump', '.retrato'])
      copyFileSync(dump.replace('.dump', ext), doPrincipal.replace('.dump', ext));
    const casos: [string[], boolean][] = [
      [['--alvo', FAMILIA_ID, dump], false],
      [['--sem-retrato', '--alvo', FAMILIA_ID, dump], false],
      [['--alvo', FAMILIA_ID, doPrincipal], principal],
      [['--alvo', 'legado', doPrincipal], principal],
      [['--alvo', 'legado', dump], principal],
      [['--sem-retrato', '--alvo', 'legado', dump], principal],
      [['--alvo', 'central', dump], central],
      [[dump], central],
      [[doPrincipal], principal],
    ];
    for (const [args, passa] of casos) {
      const r = rodar('restore.sh', [...args, DESTINO]);
      if (!passa) {
        await recusadoPelaFuncao(r);
        continue;
      }
      expect(r.out).toContain('ok: banco');
      expect(r.code).toBe(0);
      await apagarBanco(DESTINO);
    }
  });

  it.each([
    ['de uma Família', path.join('households', FAMILIA_ID, 'daily'), SOLTA('pgboss')],
    ['do banco principal', 'daily', GATILHO('public')],
  ])('sem --alvo, a pasta do arquivo já diz que o dump é %s', async (_tipo, subpasta, sql) => {
    const dump = await dumpComFuncao(sql);
    const pasta = path.join(raiz, subpasta);
    mkdirSync(pasta, { recursive: true });
    const naPasta = path.join(pasta, path.basename(dump));
    for (const ext of ['.dump', '.retrato'])
      copyFileSync(dump.replace('.dump', ext), naPasta.replace('.dump', ext));
    await recusadoPelaFuncao(rodar('restore.sh', [naPasta, DESTINO]));
    rmSync(path.join(raiz, subpasta.split(path.sep)[0]!), { recursive: true });
  });

  it.each(['sem_funcoes', 'so_fila', 'so_gatilhos'])(
    'a recusa acontece antes de a entrega valer (%s): tudo continua com o papel temporário',
    async (regra) => {
      const dump = await dumpComFuncao(FUNCAO + USOS[0]![1]);
      const arquivo = path.join(raiz, 'entrega.sh');
      writeFileSync(
        arquivo,
        `set -eu
BIN_DIR='${raiz}'
say() { echo "$*"; }
. "$BIN_DIR/banco-novo.sh"
. "$BIN_DIR/restauracao.sh"
abrir_papel
criar_banco_fechado ${DESTINO} "$papel"
restaurar_dump ${DESTINO} '${dump}'
! entregar_banco ${DESTINO} ${regra} || echo entregou
echo "papel $papel"
psql_admin ${DESTINO} -c "select 'dono ' || pg_get_userbyid(datdba) from pg_database where datname = '${DESTINO}'" \\
  -c "select 'dono ' || pg_get_userbyid(relowner) from pg_class where oid = 'public.t'::regclass"
apagar_banco ${DESTINO} "$papel"
descartar_papel
`,
      );
      const r = spawnSync('bash', [arquivo], { env, encoding: 'utf8' });
      const papel = /^papel (.+)$/m.exec(r.stdout)?.[1];
      expect(papel).toMatch(PAPEL);
      expect(r.stdout.match(/^dono .+$/gm)).toEqual([`dono ${papel}`, `dono ${papel}`]);
      expect(r.stdout).not.toContain('entregou');
      expect(r.status).toBe(0);
    },
  );

  it('sem conseguir conferir as funções, não entrega', async () => {
    const arquivo = path.join(raiz, 'restauracao.sh');
    const original = readFileSync(arquivo, 'utf8');
    expect(original.split('pg_catalog.pg_proc p')).toHaveLength(2);
    writeFileSync(arquivo, original.replace('pg_catalog.pg_proc p', 'pg_catalog.pg_proc_que_nao_existe p'));
    try {
      for (const alvo of [['--alvo', FAMILIA_ID], ['--alvo', 'legado'], []]) {
        const r = rodar('restore.sh', [...alvo, dumpFamilia, DESTINO]);
        expect(r.out).toContain('não consegui passar o banco');
        expect(r.out).not.toContain('funcao_no_dump');
        expect(r.code).toBe(1);
        expect(await existe(DESTINO)).toBe(false);
        expect(await papeis()).toEqual([]);
      }
    } finally {
      writeFileSync(arquivo, original);
    }
  });

  /** Uma cópia de `banco` com a fila do worker. */
  const copiaComFila = async (banco: string) => {
    await apagarBanco(FONTE);
    await admin.unsafe(`CREATE DATABASE ${FONTE} TEMPLATE ${banco}`);
    const boss = new PgBoss({ connectionString: urlDe(FONTE), schema: 'pgboss' });
    boss.on('error', () => {});
    await boss.start();
    await boss.stop({ graceful: false });
  };

  it('o esquema de uma Família não tem função, view, regra nem estatística: uma migração que criar uma impede restaurar o backup', async () => {
    await apagarBanco(FONTE);
    await admin.unsafe(`CREATE DATABASE ${FONTE} TEMPLATE template0`);
    await prepararFamilia(FONTE);
    expect(await funcoesCriadas(FONTE)).toBe(0);
    expect(await regrasCriadas(FONTE)).toBe(0);
    const r = rodar('restore.sh', ['--alvo', FAMILIA_ID, dumpFamilia, DESTINO]);
    expect(r.out).toContain('igual ao retrato do backup');
    expect(r.code).toBe(0);
  });

  it('central com a fila do worker: as funções só servem a gatilhos, e o banco é entregue', async () => {
    await copiaComFila(CENTRAL);
    expect(await funcoesCriadas(FONTE)).toBeGreaterThan(await funcoesCriadas(CENTRAL));
    expect(await regrasCriadas(FONTE)).toBe(0);
    const r = rodar('restore.sh', ['--alvo', 'central', gravarBackup(FONTE, 'fila', 'central'), DESTINO]);
    expect(r.out).toContain('igual ao retrato do backup');
    expect(r.code).toBe(0);
  });

  it('banco principal com a fila do worker: é entregue também quando já é o de uma Família', async () => {
    await copiaComFila(FAMILIA);
    expect(await funcoesCriadas(FONTE)).toBeGreaterThan(0);
    expect(await regrasCriadas(FONTE)).toBe(0);
    const principal = gravarBackup(FONTE, FAMILIA, 'familia');
    for (const alvo of [FAMILIA_ID, 'legado']) {
      const r = rodar('restore.sh', ['--alvo', alvo, principal, DESTINO]);
      expect(r.out).toContain('igual ao retrato do backup');
      expect(r.code).toBe(0);
      await apagarBanco(DESTINO);
    }
    // O mesmo conteúdo com o nome do banco de outra Família não passa.
    const outra = gravarBackup(FONTE, `${FAMILIA}_2`, 'familia');
    await recusadoPelaFuncao(rodar('restore.sh', ['--alvo', FAMILIA_ID, outra, DESTINO]));
  });

  /** Roda o backup.sh de verdade, só local, e devolve o dump e o retrato de `banco`. */
  const backupDeVerdade = (banco: string, principal: string, central: string) => {
    for (const pasta of ['daily', 'weekly', 'central', 'offsite'])
      rmSync(path.join(raiz, pasta), { recursive: true, force: true });
    const r = rodar('backup.sh', [], {
      PGDATABASE: principal,
      CENTRAL_DB: central,
      RCLONE_REMOTE: '',
      BACKUP_STATUS_FILE: '',
    });
    expect(r.out).toContain('[backup] ok (');
    expect(r.code).toBe(0);
    const pasta = path.join(raiz, banco === central ? 'central' : '.', 'daily');
    const dump = readdirSync(pasta).find((f) => f.startsWith(`${banco}-`) && f.endsWith('.dump'))!;
    const arquivo = path.join(pasta, dump);
    return { arquivo, retrato: readFileSync(arquivo.replace('.dump', '.retrato'), 'utf8') };
  };
  const semData = (retrato: string) => retrato.replace(/^data .+\n/, '');

  it.each([
    ['principal', FAMILIA, 'familia'],
    ['central', CENTRAL, 'central'],
  ] as const)(
    'backup.sh do banco %s com a fila: o retrato é o mesmo de uma sessão comum, e o restore.sh entrega',
    async (_caso, modelo, tipo) => {
      await copiaComFila(modelo);
      const { arquivo, retrato } =
        tipo === 'central'
          ? backupDeVerdade(FONTE, FAMILIA, FONTE)
          : backupDeVerdade(FONTE, FONTE, 'sem_central');
      const comum = readFileSync(gravarBackup(FONTE, 'comum', tipo).replace('.dump', '.retrato'), 'utf8');
      expect(retrato).toContain('tabela pgboss.');
      expect(semData(retrato)).toBe(semData(comum));
      const r = rodar('restore.sh', [arquivo, DESTINO], { PGDATABASE: tipo === 'central' ? FAMILIA : FONTE });
      expect(r.out).toContain('igual ao retrato do backup');
      expect(r.code).toBe(0);
    },
  );

  it.each(PLANTADAS)('%s criada no banco não roda no retrato do backup.sh', async (caso, sql) => {
    for (const [modelo, tipo] of [
      [FAMILIA, 'familia'],
      [CENTRAL, 'central'],
    ] as const) {
      await apagarBanco(FONTE);
      await admin.unsafe(`CREATE DATABASE ${FONTE} TEMPLATE ${modelo}`);
      await em(FONTE, (db) => db.unsafe(sql));
      const { retrato } =
        tipo === 'central'
          ? backupDeVerdade(FONTE, FAMILIA, FONTE)
          : backupDeVerdade(FONTE, FONTE, 'sem_central');
      expect(retrato).toContain('tabela public.');
      expect(retrato).not.toContain('plantada');
      // O nome completo já basta para a função, mesmo numa sessão sem o ajuste.
      if (caso === 'public.format')
        expect(
          readFileSync(gravarBackup(FONTE, 'plantada', tipo).replace('.dump', '.retrato'), 'utf8'),
        ).not.toContain('plantada');
    }
  });

  it('o login do papel só vale durante o comando, com prazo, e as conexões do superusuário ignoram os ajustes do servidor', async () => {
    const estado = `select rolcanlogin, rolpassword is not null, coalesce(rolvaliduntil between now() + interval '10 minutes' and now() + interval '15 minutes', false) from pg_authid where rolname = '$papel'`;
    const fixos = [
      'idle_session_timeout',
      'log_duration',
      'log_min_duration_statement',
      'log_min_error_statement',
      'log_statement',
      'track_activities',
    ];
    const r = spawnSync(
      'bash',
      [
        '-euc',
        `say() { echo "$*"; }
         BIN_DIR="${raiz}"; . "$BIN_DIR/banco-novo.sh"; . "$BIN_DIR/restauracao.sh"
         ver() { (PGUSER="$dono"; PGPASSWORD="$senha"; psql_admin postgres -c "${estado}"); }
         dono="$PGUSER"; senha="$PGPASSWORD"
         abrir_papel; ver; como_papel ver; ver; descartar_papel
         psql_admin postgres -c "select name, setting from pg_settings where source = 'client' and name in (${fixos.map((f) => `'${f}'`).join(', ')}) order by name"`,
      ],
      { env, encoding: 'utf8' },
    );
    expect(r.stderr).toBe('');
    expect(r.stdout.trim().split('\n')).toEqual([
      'f|f|f',
      't|t|t',
      'f|f|t',
      'idle_session_timeout|0',
      'log_duration|off',
      'log_min_duration_statement|-1',
      'log_min_error_statement|panic',
      'log_statement|none',
      'track_activities|off',
    ]);
    expect(await papeis()).toEqual([]);
  });

  it.each([
    ['restore.sh', DESTINO, 'SIGTERM'],
    ['restore.sh', DESTINO, 'SIGHUP'],
    ['ensaio.sh', ENSAIO, 'SIGTERM'],
    ['ensaio.sh', ENSAIO, 'SIGHUP'],
  ] as const)(
    '%s interrompido (%s, %s): apaga o banco e o papel antes de sair',
    async (script, banco, sinal) => {
      const lenta = await comecarLenta(dumpLento, banco, script);
      expect(lenta.papel).toMatch(PAPEL);
      lenta.matar(sinal);
      expect(await lenta.fim).toBe(130);
      expect(await existe(banco)).toBe(false);
      expect(await papeis()).toEqual([]);
    },
  );

  it.skipIf(!BUSYBOX).each([
    ['restore.sh', DESTINO, 'sinais repetidos'],
    ['restore.sh', DESTINO, 'falha do pg_restore'],
    ['ensaio.sh', ENSAIO, 'sinais repetidos'],
    ['ensaio.sh', ENSAIO, 'falha do pg_restore'],
  ] as const)(
    '%s (%s) com a saída fechada e %s: termina a limpeza mesmo assim',
    async (script, banco, motivo) => {
      const lenta = await comecarLenta(dumpLento, banco, script, ['busybox', 'sh']);
      lenta.fecharSaida();
      if (motivo === 'sinais repetidos') {
        lenta.matar('SIGHUP');
        const repete = setInterval(() => lenta.matar('SIGHUP'), 10);
        void lenta.fim.then(() => clearInterval(repete));
      } else {
        await admin`
          SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${banco} AND wait_event = 'PgSleep'`;
      }
      expect(await lenta.fim).toBe(130);
      expect(await existe(banco)).toBe(false);
      expect(await papeis()).toEqual([]);
    },
  );

  it.skipIf(!BUSYBOX)('saída fechada só na mensagem final: o banco já entregue fica', async () => {
    // Com --sem-retrato, depois do "banco novo" só vem a mensagem final.
    const r = spawnSync(
      'busybox',
      [
        'sh',
        '-c',
        '{ busybox sh "$@"; echo "código $?" >&2; } | grep -q "banco novo"',
        'sh',
        ...argumentos('restore.sh', ['--sem-retrato', dumpCentral, DESTINO]),
      ],
      { env, encoding: 'utf8' },
    );
    expect(r.stderr).toContain('código 130');
    const [banco] =
      await admin`SELECT datdba::regrole::text AS dono FROM pg_database WHERE datname = ${DESTINO}`;
    expect(banco).toEqual({ dono: 'finah_provisioner' });
    expect(await papeis()).toEqual([]);
  });

  it.each(
    SHELLS.flatMap((shell) =>
      ['restore.sh', 'ensaio.sh'].flatMap((script) =>
        MOMENTOS.map((momento) => ({ script, momento, shell })),
      ),
    ),
  )(
    '$script interrompido enquanto abre a vigia ($momento, $shell): sai sem travar e sem sobra',
    ({ script, momento, shell }) => {
      const args = argumentos(script, script === 'ensaio.sh' ? [dumpFamilia] : [dumpFamilia, DESTINO]);
      expect(comSinal(momento, 'kill -TERM $$', shell, args).status).toBe(130);
      expect(readdirSync(path.join(raiz, 'tmp'))).toEqual([]);
      expect(processos()).toEqual([]);
    },
  );

  it.each(SHELLS.flatMap((shell) => MOMENTOS.map((momento) => ({ momento, shell }))))(
    'duas aberturas da vigia, com o sinal na segunda ($momento, $shell): sai sem travar e sem sobra',
    ({ momento, shell }) => {
      const arquivo = path.join(raiz, 'duas-vigias.sh');
      writeFileSync(
        arquivo,
        `set -eu
BIN_DIR='${raiz}'
. "$BIN_DIR/banco-novo.sh"
. "$BIN_DIR/restauracao.sh"
trap 'code=$?; trap - EXIT; descartar_papel; exit "$code"' EXIT
trap 'exit 130' TERM
abrir_papel
descartar_papel
segunda=1
abrir_papel
`,
      );
      const r = comSinal(momento, '[ -z "${segunda:-}" ] || kill -TERM $$', shell, [arquivo]);
      expect(r.stderr.toString()).toBe('');
      expect(r.status).toBe(130);
      expect(readdirSync(path.join(raiz, 'tmp'))).toEqual([]);
      expect(processos()).toEqual([]);
    },
  );

  it.each(SHELLS.flatMap((shell) => ['restore.sh', 'ensaio.sh'].map((script) => ({ script, shell }))))(
    '$script: queda enquanto cria a vigia ($shell): a sobra não segura a saída, a entrada nem a trava',
    ({ script, shell }) => {
      const args = argumentos(script, script === 'ensaio.sh' ? [dumpFamilia] : [dumpFamilia, DESTINO]);
      // O runner do CI passa canais dele a todo processo filho; só conta o que esta execução abriu.
      const herdados = new Set(abertosPor('self'));
      try {
        const r = comSinal(MOMENTOS[0]!, 'kill -KILL $$', shell, args);
        expect(r.error).toBeUndefined();
        expect(r.signal).toBe('SIGKILL');
        const [sobra, ...outras] = processos();
        expect(outras).toEqual([]);
        // O ensaio não lê a entrada padrão: só o restore a troca.
        const abertos = abertosPor(sobra!, script === 'ensaio.sh' ? ['0'] : []).filter(
          (a) => !herdados.has(a),
        );
        expect(abertos.join(' ')).not.toMatch(/pipe:|socket:|\.lock|\.dump/);
        expect(rodar('ensaio.sh', [dumpFamilia]).code).toBe(0);
      } finally {
        for (const pid of processos()) process.kill(pid, 'SIGKILL');
        for (const sobra of readdirSync(path.join(raiz, 'tmp')))
          rmSync(path.join(raiz, 'tmp', sobra), { recursive: true });
      }
    },
  );

  it.each(
    SHELLS.flatMap((shell) =>
      [`create database "${DESTINO}"`, `revoke all on database "${DESTINO}" from public`].map((trecho) => ({
        trecho,
        shell,
      })),
    ),
  )(
    'restore interrompido durante a criação do banco ($trecho, $shell): não sobra nada',
    async ({ trecho, shell }) => {
      const pasta = psqlFalso('"$PSQL" "$@"; kill -TERM $PPID; exit 0');
      const [comando, ...resto] = [...shell.split(' '), ...argumentos('restore.sh', [dumpFamilia, DESTINO])];
      const r = spawnSync(comando!, resto, {
        env: { ...env, PATH: `${pasta}:${env.PATH}`, TRECHO: trecho },
        encoding: 'utf8',
      });
      expect(r.stdout).toContain(`"${DESTINO}", criado nesta execução, foi apagado`);
      expect(r.status).toBe(130);
      expect(await existe(DESTINO)).toBe(false);
      expect(await papeis()).toEqual([]);
    },
  );

  it.each(
    SHELLS.flatMap((shell) => [
      { shell, script: 'restore.sh', banco: DESTINO },
      { shell, script: 'ensaio.sh', banco: ENSAIO },
    ]),
  )(
    '$script interrompido com o banco ainda em criação no servidor ($shell): não sobra nada',
    async ({ shell, script, banco }) => {
      // O banco só aparece quando o papel já está sendo apagado, e por isso esse drop falha.
      const criou = path.join(raiz, 'criou');
      const pasta = psqlFalso(`case "$*" in
  *"create database"*) kill -TERM $PPID; exit 1 ;;
  *"drop role if exists"*) [ -e "${criou}" ] || {
    : > "${criou}"
    "$PSQL" -Xq -d postgres -c "create database ${banco} owner \\"$(printf '%s' "$*" | grep -o 'finah_restauracao_[0-9a-f]*' | head -n 1)\\""
  } ;;
esac`);
      const args = script === 'ensaio.sh' ? [dumpFamilia] : [dumpFamilia, DESTINO];
      const [comando, ...resto] = [...shell.split(' '), ...argumentos(script, args)];
      const r = spawnSync(comando!, resto, {
        env: { ...env, PATH: `${pasta}:${env.PATH}`, TRECHO: '' },
        encoding: 'utf8',
      });
      const tentou = existsSync(criou);
      rmSync(criou, { force: true });
      expect(tentou).toBe(true);
      // No ensaio, o sinal chega com a saída da criação do banco descartada.
      if (script === 'restore.sh')
        expect(r.stdout).toContain(`"${banco}", criado nesta execução, foi apagado`);
      expect(r.status).toBe(130);
      expect(await existe(banco)).toBe(false);
      expect(await papeis()).toEqual([]);
    },
  );

  it.each(SHELLS)(
    'a limpeza tenta o papel de novo (%s), mas nunca apaga o banco que outra pessoa criou',
    async (shell) => {
      const falhou = path.join(raiz, 'falhou');
      const pasta = psqlFalso(`case "$*" in
  *"create database"*) "$PSQL" -Xq -d postgres -c 'create database ${DESTINO}' ;;
  *"drop role if exists"*) [ -e "${falhou}" ] || { : > "${falhou}"; exit 1; } ;;
esac`);
      const [comando, ...resto] = [...shell.split(' '), ...argumentos('restore.sh', [dumpFamilia, DESTINO])];
      const r = spawnSync(comando!, resto, {
        env: { ...env, PATH: `${pasta}:${env.PATH}`, TRECHO: '' },
        encoding: 'utf8',
      });
      const tentou = existsSync(falhou);
      rmSync(falhou, { force: true });
      expect(tentou).toBe(true);
      expect(r.stdout).toContain(`não consegui criar o banco "${DESTINO}"`);
      expect(r.stdout).not.toContain('foi apagado');
      expect(r.status).toBe(1);
      expect(await existe(DESTINO)).toBe(true);
      expect(await papeis()).toEqual([]);
    },
  );

  it.each(SHELLS.flatMap((shell) => ['TERM', 'KILL'].map((sinal) => ({ shell, sinal }))))(
    'restore interrompido ($sinal, $shell) enquanto cria o processo da soma: a sobra não segura nada',
    async ({ shell, sinal }) => {
      const arquivo = path.join(raiz, 'restore.sh');
      const original = readFileSync(arquivo, 'utf8');
      const anotar = '    soma_pid=$!\n';
      expect(original.split(anotar)).toHaveLength(2);
      writeFileSync(
        arquivo,
        original.replace(anotar, () => `    kill -${sinal} $$\n${anotar}`),
      );
      const herdados = new Set(abertosPor('self'));
      const trava = path.join(raiz, 'familia.lock');
      const args = ['--alvo', 'central', '--dump', path.basename(dumpCentral), '--sem-retrato'];
      const soma = createHash('sha256').update(readFileSync(dumpCentral)).digest('hex');
      try {
        // Como o familia-restaurar.sh chama: com a trava no descritor 9.
        const r = spawnSync(
          'bash',
          [
            '-c',
            `exec 9> "${trava}"; flock -n 9; exec ${shell} "$@"`,
            'sh',
            ...argumentos('restore.sh', [...args, '--sha256', soma, '-', DESTINO]),
          ],
          { env, input: readFileSync(dumpCentral), timeout: 15_000, killSignal: 'SIGKILL' },
        );
        expect(r.error).toBeUndefined();
        expect(spawnSync('flock', ['-n', trava, 'true']).status).toBe(0);
        if (sinal === 'TERM') {
          expect(r.status).toBe(130);
          expect(processos()).toEqual([]);
          expect(readdirSync(path.join(raiz, 'tmp'))).toEqual([]);
        } else {
          expect(r.signal).toBe('SIGKILL');
          const abertos = processos()
            .flatMap((pid) => abertosPor(pid))
            .filter((a) => !herdados.has(a));
          expect(abertos.join(' ')).not.toMatch(/pipe:|socket:|\.lock|\.dump/);
          // Com a vigia encerrada, a execução seguinte apaga o que sobrou.
          const vigias = () =>
            admin`SELECT 1 FROM pg_stat_activity WHERE application_name ~ '^finah_restauracao_'`;
          await expect.poll(async () => (await vigias()).length, { timeout: 10_000 }).toBe(0);
          writeFileSync(arquivo, original);
          expect(rodar('restore.sh', [dumpFamilia, DESTINO_2]).code).toBe(0);
        }
        expect(await existe(DESTINO)).toBe(false);
        expect(await papeis()).toEqual([]);
      } finally {
        writeFileSync(arquivo, original);
        for (const pid of processos()) process.kill(pid, 'SIGKILL');
        for (const sobra of readdirSync(path.join(raiz, 'tmp')))
          rmSync(path.join(raiz, 'tmp', sobra), { recursive: true });
      }
    },
  );

  it('um banco que outra pessoa criou com o nome do destino nunca é apagado', async () => {
    const pasta = psqlFalso(`"$PSQL" -Xq -d postgres -c 'create database ${DESTINO}'; exec "$PSQL" "$@"`);
    const r = rodar('restore.sh', [dumpFamilia, DESTINO], {
      PATH: `${pasta}:${env.PATH}`,
      TRECHO: `create database "${DESTINO}"`,
    });
    expect(r.out).toContain(`não consegui criar o banco "${DESTINO}"`);
    expect(r.code).toBe(1);
    expect(await existe(DESTINO)).toBe(true);
    expect(await papeis()).toEqual([]);
  });

  it.each([
    ['a entrega', 'reassign owned by', 'não consegui passar o banco'],
    ['a conferência de acesso', `has_database_privilege('public', '${DESTINO}'`, 'ficou aberto para'],
  ])('se %s falhar, o banco e o papel somem', async (_passo, trecho, mensagem) => {
    const pasta = psqlFalso('exit 1');
    const r = rodar('restore.sh', [dumpFamilia, DESTINO], { PATH: `${pasta}:${env.PATH}`, TRECHO: trecho });
    expect(r.out).toContain('saldos: 1 conferidos, passou');
    expect(r.out).toContain(mensagem);
    expect(r.code).not.toBe(0);
    expect(await existe(DESTINO)).toBe(false);
    expect(await papeis()).toEqual([]);
  });

  it.each([
    ['restore.sh', () => [dumpFamilia, DESTINO]],
    ['ensaio.sh', () => [dumpFamilia]],
  ])('sobra de uma queda: o próximo %s limpa e passa', async (script, args) => {
    const lenta = await comecarLenta(dumpLento, DESTINO);
    lenta.matar('SIGKILL');
    await lenta.fim;
    expect(await papeis()).toEqual([lenta.papel]);
    expect(await existe(DESTINO)).toBe(true);
    await expect
      .poll(
        async () =>
          (
            await admin`
              SELECT 1 FROM pg_stat_activity WHERE application_name = ${lenta.papel} AND usename <> ${lenta.papel}`
          ).length,
      )
      .toBe(0);

    const r = rodar(script, args());
    expect(r.out).toContain(`"${DESTINO}", de uma execução interrompida, foi apagado`);
    expect(r.code).toBe(0);
    expect(await papeis()).toEqual([]);
  });

  it('não mexe numa execução em andamento, e restore e ensaio rodam ao mesmo tempo', async () => {
    const lenta = await comecarLenta(dumpLento, DESTINO);
    expect(rodar('ensaio.sh', [dumpFamilia]).code).toBe(0);
    expect(rodar('restore.sh', [dumpCentral, DESTINO_2]).code).toBe(0);
    expect(await papeis()).toEqual([lenta.papel]);
    expect(await existe(DESTINO)).toBe(true);
    lenta.matar('SIGTERM');
    expect(await lenta.fim).toBe(130);
  });

  it('a limpeza nunca apaga um banco em uso', async () => {
    const papel = 'finah_restauracao_0123456789abcdef';
    await admin.unsafe(`CREATE ROLE ${papel}`);
    await admin.unsafe(`CREATE DATABASE ${DESTINO_2} TEMPLATE template0 OWNER ${papel}`);
    const r = rodar('restore.sh', [dumpCentral, DESTINO], { PGDATABASE: DESTINO_2 });
    expect(r.out).toContain('AVISO: não consegui limpar a sobra');
    expect(r.code).toBe(0);
    expect(await existe(DESTINO_2)).toBe(true);
    await admin.unsafe(`DROP DATABASE ${DESTINO_2}`);
    await admin.unsafe(`DROP ROLE ${papel}`);
  });
});
