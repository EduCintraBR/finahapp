/**
 * restore.sh e ensaio.sh de verdade, com psql, pg_dump e pg_restore 16, contra um Postgres real: o dump é aberto e lido
 * por um papel temporário sem superusuário, que some no fim (EDU-153). Usa `DATABASE_URL` (superusuário), dados
 * fictícios e bancos próprios, apagados ao terminar.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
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
  /** Dump que roda `corpo` (plpgsql) no meio da restauração: a view materializada é calculada de novo no destino. */
  const dumpQueRoda = async (nome: string, corpo: string) => {
    await recriarFonte(`
      CREATE TABLE public.t (x int);
      INSERT INTO public.t VALUES (1);
      CREATE FUNCTION public.f() RETURNS int LANGUAGE plpgsql AS $f$
      BEGIN
        IF current_database() <> '${FONTE}' THEN ${corpo} END IF;
        RETURN 1;
      END $f$;
      CREATE MATERIALIZED VIEW public.m AS SELECT public.f() AS x;
    `);
    return gravarBackup(FONTE, nome, 'central');
  };

  const argumentos = (script: string, args: string[]) => [path.join(raiz, script), ...args];
  const rodar = (script: string, args: string[], extra: Record<string, string> = {}) => {
    const r = spawnSync('bash', argumentos(script, args), { env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const emGrupo: ChildProcess[] = [];
  /** Começa uma restauração que para no meio e devolve quando o dump já está rodando. */
  const comecarLenta = async (arquivo: string, destino: string) => {
    const filho = spawn('bash', argumentos('restore.sh', [arquivo, destino]), {
      env,
      detached: true,
      stdio: 'ignore',
    });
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
    return { papel: papel!.usename, fim, matar: (sinal: NodeJS.Signals) => process.kill(-filho.pid!, sinal) };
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

    for (const banco of BANCOS) await admin.unsafe(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`);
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
    dumpLento = await dumpQueRoda('lento', 'PERFORM pg_sleep(60);');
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
    for (const banco of [DESTINO, DESTINO_2, ENSAIO])
      await admin.unsafe(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`);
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
      for (const banco of BANCOS)
        await admin.unsafe(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`).catch(() => {});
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
    const r = rodar('restore.sh', [gravarBackup(FONTE, 'view', 'familia'), DESTINO]);
    expect(r.out).toContain('igual ao retrato do backup');
    expect(r.code).toBe(0);
    const quem = await em(
      DESTINO,
      (sql) => sql<{ papel: string; super: string }[]>`SELECT DISTINCT * FROM public.quem`,
    );
    expect(quem).toHaveLength(1);
    expect(quem[0]!.papel).toMatch(PAPEL);
    expect(quem[0]!.super).toBe('off');
  });

  it('interrompida: apaga o banco e o papel antes de sair', async () => {
    const lenta = await comecarLenta(dumpLento, DESTINO);
    expect(lenta.papel).toMatch(PAPEL);
    lenta.matar('SIGTERM');
    expect(await lenta.fim).toBe(130);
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
          (await admin`SELECT 1 FROM pg_stat_activity WHERE application_name = ${lenta.papel}`).length,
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
