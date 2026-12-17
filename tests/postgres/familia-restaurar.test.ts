/**
 * familia-restaurar.sh e familia-conferir.sh de verdade, com psql, pg_dump e pg_restore 16, contra um Postgres real
 * (EDU-143, parte A). O rclone é de mentira e as esperas são curtas. Nos testes da troca, o catalogo.sh entregue, que só
 * sabe recusar, é substituído por um que aprova: o entregue é testado em tests/acceptance/familia-exclusoes.test.ts.
 * Usa `DATABASE_URL` (superusuário), dados fictícios e bancos próprios, apagados ao terminar.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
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
/** O shell do contêiner de backup. Os scripts se chamam pelo `#!`, então ele vale para a corrente inteira. */
const busybox = spawnSync('sh', ['-c', 'command -v busybox'], { encoding: 'utf8' }).stdout.trim();
if (!busybox && process.env.CI) throw new Error('falta o busybox para este teste.');
const SHEBANG = busybox ? `#!${busybox} sh` : '#!/usr/bin/env bash';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const BANCO_A = 'hh_restaurar_a_test';
const BANCO_B = 'hh_restaurar_b_test';
const NOVO = `${BANCO_A}_r`;
const PRINCIPAL = 'restaurar_principal_test';
const CENTRAL = 'restaurar_central_test';
const DE_TODOS = [BANCO_A, BANCO_B, PRINCIPAL, CENTRAL];
const VERSAO_A = '0001_versao_de_a';
const VERSAO_NOVA = '0002_versao_nova';
const SENHAS = {
  appPassword: randomBytes(16).toString('hex'),
  provisionerPassword: randomBytes(16).toString('hex'),
};
const PESSOAS = {
  [BANCO_A]: ['Anastácia', 'Bartolomeu'],
  [BANCO_B]: ['Clementina', 'Deodoro'],
} as Record<string, [string, string]>;
/** Nada disso pode aparecer numa mensagem. */
const PROIBIDO =
  /Anast|Bartolomeu|Clementina|Deodoro|fulana|@example|1234567|12\.345,67|senha-ficticia|\bargon2/i;

const base = new URL(BASE_URL);
const urlDe = (banco: string, usuario = base.username, senha = base.password) => {
  const u = new URL(BASE_URL);
  u.pathname = `/${banco}`;
  u.username = usuario;
  u.password = senha;
  return u.toString();
};

describe.skipIf(!PG_BIN)('restaurar uma Família sozinha, em Postgres real (EDU-143)', () => {
  let raiz: string;
  let backups: string;
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let env: NodeJS.ProcessEnv;
  let sistemaAberto: string[] = [];
  let contas: Record<string, string[]>;
  let dumpA: string;
  let dumpB: string;
  const saidas: string[] = [];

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
  const existe = async (banco: string) =>
    (await admin`SELECT 1 FROM pg_database WHERE datname = ${banco}`).length === 1;
  const restaurados = async () =>
    (
      await admin<
        { datname: string }[]
      >`SELECT datname FROM pg_database WHERE datname ~ '^hh_restaurar_._test_r[0-9]*$' ORDER BY 1`
    ).map((l) => l.datname);
  const aberto = async (banco: string) =>
    (await admin`SELECT datallowconn AS a FROM pg_database WHERE datname = ${banco}`)[0]!.a as boolean;
  const apagarBanco = (banco: string) => admin.unsafe(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`);
  const copiarBanco = async (de: string, para: string) => {
    await admin.unsafe(`CREATE DATABASE ${para} TEMPLATE ${de} OWNER ${ROLES.provisioner}`);
    await admin.unsafe(`REVOKE ALL ON DATABASE ${para} FROM PUBLIC`);
  };
  /** O que o "preparar" entrega, sem passar pelo dump. */
  const prontoParaTrocar = (para = NOVO) => copiarBanco(BANCO_A, para);

  type Mudancas = Record<string, (texto: string) => string>;
  const APROVA: Mudancas = {
    'catalogo.sh': () => `conferir_catalogo() { catalogo_versao=${VERSAO_NOVA}; }\n`,
  };
  let pasta = 0;
  /** Copia os scripts para uma pasta nova, com os caminhos do teste, esperas curtas e `mudancas` por arquivo. */
  const instalar = (mudancas: Mudancas = {}, { esperaCache = 0, esperaConexoes = 0 } = {}) => {
    const dir = path.join(raiz, `scripts-${++pasta}`);
    mkdirSync(dir);
    for (const arquivo of readdirSync('docker/backup').filter((f) => /\.(sh|sql)$/.test(f))) {
      let texto = readFileSync(path.join('docker/backup', arquivo), 'utf8');
      const antes = texto;
      texto = mudancas[arquivo]?.(texto) ?? texto;
      if (mudancas[arquivo]) expect(texto).not.toBe(antes);
      writeFileSync(
        path.join(dir, arquivo),
        texto
          .replace(/^#!\/bin\/sh/, SHEBANG)
          .replace(/^ESPERA_CONEXOES=\d+/m, `ESPERA_CONEXOES=${esperaConexoes}`)
          .replace(/^LIMITE_CONEXOES=\d+/m, 'LIMITE_CONEXOES=2')
          .replace(/^ESPERA_CACHE=\d+/m, `ESPERA_CACHE=${esperaCache}`)
          .replaceAll(/\/tmp\/(ensaio|familia-restaurar)\.lock/g, path.join(raiz, '$1.lock'))
          .replaceAll('/backups', backups),
      );
      chmodSync(path.join(dir, arquivo), 0o755);
    }
    return dir;
  };
  const BACKUP_FALSO = `#!/bin/sh
echo "$(psql -XqtA -d "$CENTRAL_DB" -c "select status || ' ' || db_name from households where id = '${A}'")" >> "$RAIZ/feitos"
[ -z "\${NO_BACKUP:-}" ] || psql -Xq -d "$CENTRAL_DB" -c "$NO_BACKUP"
exit "\${CODIGO_BACKUP:-0}"
`;
  const COM_TROCA: Mudancas = { ...APROVA, 'backup.sh': () => BACKUP_FALSO };
  let entregue: string;
  let comTroca: string;

  const rodar = (
    dir: string,
    args: string[],
    { input = '', script = 'familia-restaurar.sh', ...extra }: Record<string, string | Buffer> = {},
  ) => {
    const r = spawnSync(path.join(dir, script as string), args, {
      env: { ...env, ...(extra as Record<string, string>) },
      input,
      encoding: 'utf8',
    });
    const out = r.stdout + r.stderr;
    saidas.push(out);
    return { code: r.status, out, sinal: r.signal };
  };
  const recusado = (r: { code: number | null; out: string }, motivo: string) => {
    expect(r.out).toContain(`recusado (${motivo})`);
    expect(r.code).toBe(1);
  };

  const registro = () => path.join(backups, 'restauracoes', A);
  const linhasDoRegistro = () =>
    existsSync(registro())
      ? readFileSync(registro(), 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((l) => l.split(' ').slice(1).join(' '))
      : [];
  const backupsFeitos = () => {
    const arquivo = path.join(raiz, 'feitos');
    return existsSync(arquivo) ? readFileSync(arquivo, 'utf8').trim().split('\n') : [];
  };
  const listas = (local: string[], drive = local) => {
    const texto = (ids: string[]) =>
      ['# finah-exclusoes v1', ...ids.map((id) => `${id} 2026-12-01`), ''].join('\n');
    writeFileSync(path.join(backups, 'exclusoes.txt'), texto(local));
    writeFileSync(path.join(raiz, 'drive/exclusoes.txt'), texto(drive));
  };
  const familia = async (id = A) =>
    (await central`SELECT status, db_name, schema_version FROM households WHERE id = ${id}`)[0];
  const auditoria = () =>
    central<
      { action: string; household_id: string; detail: unknown }[]
    >`SELECT action, household_id, detail FROM admin_audit ORDER BY id`;

  /** Grava <banco>-<data>.dump e o .retrato na pasta de uma Família, como o backup.sh faz. */
  const gravarBackup = (
    banco: string,
    id: string,
    { nome = banco, data = '20261213-030000' }: { nome?: string; data?: string } = {},
  ) => {
    const dir = path.join(backups, 'households', id, 'daily');
    mkdirSync(dir, { recursive: true });
    const arquivo = path.join(dir, `${nome}-${data}.dump`);
    const cliente = (comando: string, args: string[]) => {
      const r = spawnSync(path.join(PG_BIN!, comando), args, { env, encoding: 'utf8' });
      expect(r.stderr).toBe('');
      return r.stdout;
    };
    const linhas = cliente('psql', [
      ...['-XqtA', '-v', 'ON_ERROR_STOP=1', '-v', 'data=2026-12-13', '-d', banco],
      ...['-f', path.join(entregue, 'retrato.sql')],
    ]);
    writeFileSync(arquivo.replace('.dump', '.retrato'), `data 2026-12-13\ntipo familia\n${linhas}`);
    cliente('pg_dump', ['-Fc', '-d', banco, '-f', arquivo]);
    return arquivo;
  };
  const soma = (arquivo: string) => createHash('sha256').update(readFileSync(arquivo)).digest('hex');
  /** Um dump com a pasta e o nome da Família A, feito de uma cópia do banco dela depois de rodar `sql`. */
  const dumpAlterado = async (sql: string, data: string) => {
    const copia = 'restaurar_copia_test';
    await apagarBanco(copia);
    await copiarBanco(BANCO_A, copia);
    await em(copia, (db) => db.unsafe(sql));
    const arquivo = gravarBackup(copia, A, { nome: BANCO_A, data });
    await apagarBanco(copia);
    return arquivo;
  };

  beforeAll(async () => {
    raiz = mkdtempSync(path.join(tmpdir(), 'familia-real-'));
    backups = path.join(raiz, 'backups');
    for (const d of ['tmp', 'bin', 'drive', 'backups']) mkdirSync(path.join(raiz, d));
    writeFileSync(
      path.join(raiz, 'bin/rclone'),
      `#!/bin/sh\n[ -z "$DRIVE_FORA" ] || exit 1\nshift 2\ncase "$1" in\n  lsf) ls "${raiz}/drive" ;;\n  cat) cat "${raiz}/drive/exclusoes.txt" ;;\n  *) exit 9 ;;\nesac\n`,
    );
    chmodSync(path.join(raiz, 'bin/rclone'), 0o755);
    env = {
      ...process.env,
      PATH: `${raiz}/bin:${PG_BIN}:${process.env.PATH}`,
      PGHOST: base.hostname,
      PGPORT: base.port || '5432',
      PGUSER: decodeURIComponent(base.username),
      PGPASSWORD: decodeURIComponent(base.password),
      PGDATABASE: PRINCIPAL,
      CENTRAL_DB: CENTRAL,
      RCLONE_REMOTE: 'drive:finah',
      TMPDIR: path.join(raiz, 'tmp'),
      RAIZ: raiz,
    };
    entregue = instalar();
    comTroca = instalar(COM_TROCA);

    admin = postgres(urlDe('postgres'), { max: 2, onnotice: () => {} });
    const abertos = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ('postgres', 'template1') AND has_database_privilege('public', datname, 'CONNECT')
    `;
    sistemaAberto = abertos.map((r) => r.datname);

    for (const banco of [...DE_TODOS, ...(await restaurados())]) await apagarBanco(banco);
    await admin.unsafe(`CREATE DATABASE ${PRINCIPAL} TEMPLATE template0`);
    await em(PRINCIPAL, (sql) => applyRoles(sql, SENHAS));
    await em(
      PRINCIPAL,
      (sql) => migrate(drizzle(sql), { migrationsFolder: 'drizzle' }),
      urlDe(PRINCIPAL, ROLES.provisioner, SENHAS.provisionerPassword),
    );
    await em(PRINCIPAL, (sql) => applyRoles(sql, SENHAS));
    const opcoes = { dbName: CENTRAL };
    await runCentralStep('prepare', urlDe('postgres'), opcoes);
    await runCentralStep('migrate', urlDe('postgres', ROLES.provisioner, SENHAS.provisionerPassword), opcoes);
    await runCentralStep('grants', urlDe('postgres'), opcoes);
    central = postgres(urlDe(CENTRAL), { max: 2, onnotice: () => {} });

    contas = {};
    for (const [banco, id] of [
      [BANCO_A, A],
      [BANCO_B, B],
    ] as const) {
      await copiarBanco(PRINCIPAL, banco);
      const [um, dois] = PESSOAS[banco]!;
      contas[id] = await em(banco, async (sql) => {
        await seed(
          drizzle(sql) as unknown as Parameters<typeof seed>[0],
          seedConfigFromEnv({
            SEED_USER1_NAME: um,
            SEED_USER1_EMAIL: `${um.normalize('NFD').replace(/\W/g, '').toLowerCase()}@example.com`,
            SEED_USER1_PASSWORD: 'senha-ficticia-1',
            SEED_USER2_NAME: dois,
            SEED_USER2_EMAIL: `${dois.toLowerCase()}@example.com`,
            SEED_USER2_PASSWORD: 'senha-ficticia-2',
            SEED_OPENING_BALANCE: '12.345,67',
            SEED_OPENING_BALANCE_DATE: '2026-12-01',
          }),
        );
        return (await sql<{ id: string }[]>`SELECT id FROM users ORDER BY id`).map((l) => l.id);
      });
      await central`INSERT INTO households (id, db_name, status) VALUES (${id}, ${banco}, 'active')`;
      for (const conta of contas[id]!)
        await central`INSERT INTO accounts (id, email, name, password_hash) VALUES (${conta}, ${`fulana-${conta}@example.com`}, 'Fulana', 'x')`;
    }
    dumpA = gravarBackup(BANCO_A, A);
    dumpB = gravarBackup(BANCO_B, B);
  }, 180_000);

  beforeEach(async () => {
    for (const banco of await restaurados()) await apagarBanco(banco);
    for (const banco of [BANCO_A, BANCO_B])
      await admin.unsafe(`ALTER DATABASE ${banco} ALLOW_CONNECTIONS true`);
    for (const f of ['feitos', 'backups/restauracoes'])
      rmSync(path.join(raiz, f), { recursive: true, force: true });
    listas([]);
    await central`TRUNCATE memberships, deletion_requests, admin_audit`;
    await central`DELETE FROM households WHERE id NOT IN (${A}, ${B})`;
    await central`DELETE FROM accounts WHERE id NOT IN ${central([...contas[A]!, ...contas[B]!])}`;
    for (const [id, banco] of [
      [A, BANCO_A],
      [B, BANCO_B],
    ] as const) {
      await central`UPDATE households SET db_name = ${banco}, status = 'active', schema_version = ${VERSAO_A} WHERE id = ${id}`;
      for (const conta of contas[id]!)
        await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${conta}, ${id}, 'titular')`;
    }
  });

  afterAll(async () => {
    if (central) await central.end({ timeout: 5 });
    if (admin) {
      for (const banco of [...DE_TODOS, ...(await restaurados())]) await apagarBanco(banco).catch(() => {});
      for (const banco of sistemaAberto)
        await admin.unsafe(`GRANT CONNECT, TEMPORARY ON DATABASE ${banco} TO PUBLIC`);
      await admin.end({ timeout: 5 });
    }
    if (raiz) rmSync(raiz, { recursive: true, force: true });
  });

  /** Tudo o que existe de uma Família: conteúdo das tabelas, pasta de backup e linhas do central. */
  const impressao = async (id: string, banco: string) => {
    const dados = await em(banco, async (sql) => {
      const tabelas = await sql<
        { nome: string }[]
      >`SELECT format('%I.%I', schemaname, tablename) AS nome FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`;
      const somas: string[] = [];
      for (const { nome } of tabelas) {
        const [l] = await sql.unsafe(
          `SELECT coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '-') AS s FROM ${nome} t`,
        );
        somas.push(`${nome} ${l!.s}`);
      }
      return somas;
    });
    expect(dados.length).toBeGreaterThan(10);
    const dir = path.join(backups, 'households', id, 'daily');
    return {
      dados,
      arquivos: readdirSync(dir).map((f) => `${f} ${soma(path.join(dir, f))}`),
      central: await central`
        SELECT h::text AS familia, (SELECT string_agg(m::text, '|' ORDER BY m.account_id) FROM memberships m WHERE m.household_id = h.id) AS vinculos
          FROM households h WHERE h.id = ${id}`,
    };
  };
  const contagens = async () =>
    (
      await central`SELECT (SELECT count(*) FROM accounts) AS contas, (SELECT count(*) FROM memberships) AS vinculos, (SELECT count(*) FROM households) AS familias`
    )[0];

  describe('preparar', () => {
    it('restaura num banco novo e fechado, mostra o relatório e não muda mais nada', async () => {
      const antes = [await impressao(A, BANCO_A), await impressao(B, BANCO_B)];
      const r = rodar(entregue, ['preparar', A, 'latest']);
      expect(r.out).toContain(`ok: banco "${NOVO}" criado`);
      expect(r.out).toContain('igual ao retrato do backup');
      expect(r.out).toContain('pessoas no banco: 2; vínculos ativos no central: 2');
      expect(r.out).toContain('tudo o que foi lançado depois de 13/12/2026 às 03:00 não estará no banco');
      expect(r.out).not.toContain('AVISO: as pessoas');
      expect(r.code).toBe(0);
      expect([await impressao(A, BANCO_A), await impressao(B, BANCO_B)]).toEqual(antes);
      expect((await impressao(A, NOVO)).dados).toEqual(antes[0]!.dados);
      const [banco] = await admin`
        SELECT pg_get_userbyid(datdba) AS dono, has_database_privilege('public', oid, 'CONNECT') AS publico,
               has_database_privilege('finah_admin', oid, 'CONNECT') AS painel,
               (SELECT array_agg(DISTINCT grantee::regrole::text) FROM aclexplode(datacl)) AS com_permissao
          FROM pg_database WHERE datname = ${NOVO}`;
      expect(banco).toEqual({
        dono: ROLES.provisioner,
        publico: false,
        painel: false,
        com_permissao: [ROLES.provisioner],
      });
      expect(linhasDoRegistro()).toEqual([]);
      expect(readdirSync(path.join(raiz, 'tmp'))).toEqual([]);
    });

    it('usa o primeiro nome livre, e não repete um que já entrou numa troca', async () => {
      await prontoParaTrocar();
      mkdirSync(path.dirname(registro()));
      writeFileSync(registro(), `1 concluida trocar active ${BANCO_A} ${NOVO}2 - -\n`);
      const r = rodar(entregue, ['preparar', A, dumpA]);
      expect(r.out).toContain(`ok: banco "${NOVO}3" criado`);
      expect(await restaurados()).toEqual([NOVO, `${NOVO}3`]);
    });

    it('recebe o dump pela entrada padrão e confere a soma', async () => {
      const nome = path.basename(dumpA);
      const errada = rodar(entregue, ['preparar', '--dump', nome, '--sha256', 'a'.repeat(64), A, '-'], {
        input: readFileSync(dumpA),
      });
      expect(errada.code).toBe(1);
      expect(await restaurados()).toEqual([]);
      const certa = rodar(
        entregue,
        ['preparar', '--dump', nome, '--sha256', soma(dumpA), '--sem-retrato', A, '-'],
        { input: readFileSync(dumpA) },
      );
      expect(certa.out).toContain('SEM comparar com o retrato');
      expect(certa.code).toBe(0);
      expect(await restaurados()).toEqual([NOVO]);
    });

    it.each<[string, (arquivo: string) => [string[], Buffer | string]]>([
      ['arquivo', (arquivo) => [[A, arquivo], '']],
      ['arquivo, --sem-retrato', (arquivo) => [['--sem-retrato', A, arquivo], '']],
      ['-', (arquivo) => [['--dump', path.basename(arquivo), A, '-'], readFileSync(arquivo)]],
      [
        '-, --sem-retrato',
        (arquivo) => [
          ['--sem-retrato', '--dump', path.basename(arquivo), '--sha256', soma(arquivo), A, '-'],
          readFileSync(arquivo),
        ],
      ],
    ])('dados de outra Família são recusados, com qualquer nome (%s)', async (_caso, montar) => {
      const antes = await contagens();
      const [args, input] = montar(dumpB);
      recusado(rodar(entregue, ['preparar', ...args], { input }), 'dump_de_outro_banco');

      // Com o nome e a pasta da Família A, quem percebe é a conferência das pessoas.
      const renomeado = gravarBackup(BANCO_B, A, { nome: BANCO_A, data: '20261201-030000' });
      const [args2, input2] = montar(renomeado);
      const r = rodar(entregue, ['preparar', ...args2], { input: input2 });
      recusado(r, 'dump_de_outra_familia');
      expect(r.out).toContain('foi apagado');
      expect(await restaurados()).toEqual([]);
      expect(await contagens()).toEqual(antes);
      for (const f of [renomeado, renomeado.replace('.dump', '.retrato')]) rmSync(f);
    });

    it('interrompido durante o relatório de pessoas: não sobra banco nem papel', async () => {
      const dir = instalar({
        'familia.sh': (t) =>
          t.replace(/^relatar_pessoas\(\) \{.*\n/m, '$&  grep() { kill -TERM $$$$; return 143; }\n'),
      });
      const r = rodar(dir, ['preparar', A, dumpA]);
      expect(r.code).toBe(130);
      expect(await restaurados()).toEqual([]);
      expect(await admin`SELECT 1 FROM pg_roles WHERE rolname ~ '^finah_restauracao_'`).toHaveLength(0);
    });

    it('uma pessoa de outra Família no meio já basta para recusar', async () => {
      await central`UPDATE memberships SET household_id = ${B} WHERE account_id = ${contas[A]![0]!}`;
      recusado(rodar(entregue, ['preparar', A, dumpA]), 'dump_de_outra_familia');
      expect(await restaurados()).toEqual([]);
    });

    it('nenhuma pessoa da Família no dump: recusa', async () => {
      await central`DELETE FROM memberships WHERE household_id = ${A}`;
      recusado(rodar(entregue, ['preparar', A, dumpA]), 'dump_sem_membro');
      expect(await restaurados()).toEqual([]);
    });

    it('nenhum vínculo ativo: recusa', async () => {
      await central`UPDATE memberships SET left_at = now() WHERE household_id = ${A}`;
      recusado(rodar(entregue, ['preparar', A, dumpA]), 'sem_membro_ativo');
      expect(await restaurados()).toEqual([]);
    });

    it.each([
      [
        'uma view',
        'ALTER TABLE public.users RENAME TO u; CREATE VIEW public.users AS SELECT * FROM public.u;',
      ],
      ['uma tabela com regra por linha', 'ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;'],
    ])('public.users que não é uma tabela comum (%s): recusa', async (_caso, sql) => {
      const dump = await dumpAlterado(sql, '20261202-030000');
      const r = rodar(entregue, ['preparar', '--sem-retrato', A, dump]);
      recusado(r, 'dump_estrutura');
      expect(await restaurados()).toEqual([]);
    });

    it.each<[string, () => Promise<unknown>, (ids: string[]) => string]>([
      [
        'falta alguém no banco',
        async () => {
          const [nova] = await central<
            { id: string }[]
          >`INSERT INTO accounts (id, email, name, password_hash) VALUES ('33333333-3333-4333-8333-333333333333', 'fulana-3@example.com', 'Fulana', 'x') RETURNING id`;
          await central`INSERT INTO memberships (account_id, household_id, role) VALUES (${nova!.id}, ${A}, 'conjuge')`;
        },
        () => 'com vínculo ativo no central, mas fora do banco: 33333333-3333-4333-8333-333333333333',
      ],
      [
        'alguém já saiu da Família',
        () => central`UPDATE memberships SET left_at = now() WHERE account_id = ${contas[A]![1]!}`,
        (ids) => `no banco, mas sem vínculo ativo no central: ${ids[1]}`,
      ],
      [
        'alguém não tem registro no central',
        () => central`DELETE FROM memberships WHERE account_id = ${contas[A]![1]!}`,
        (ids) => `no banco, mas sem registro no central: ${ids[1]}`,
      ],
    ])('diferença de pessoas (%s): avisa e não cria nada; a troca recusa', async (_caso, mudar, texto) => {
      await mudar();
      const antes = await contagens();
      const r = rodar(entregue, ['preparar', A, dumpA]);
      expect(r.out).toContain(`1 pessoa(s) ${texto(contas[A]!)}`);
      expect(r.out).toContain('AVISO: as pessoas do backup e do central são diferentes');
      expect(r.code).toBe(0);
      expect(await contagens()).toEqual(antes);

      const conferir = rodar(entregue, [A], { script: 'familia-conferir.sh' });
      expect(conferir.out).toContain(`1 pessoa(s) ${texto(contas[A]!)}`);
      expect(conferir.code).toBe(1);
      recusado(rodar(comTroca, ['trocar', A, NOVO], { input: `${NOVO}\n` }), 'pessoas_diferentes');
      expect(await familia()).toMatchObject({ status: 'active', db_name: BANCO_A });
    });
  });

  it.each(['postgres', 'template1', CENTRAL])(
    'conferidor: a Família não pode apontar para %s',
    async (banco) => {
      await central`UPDATE households SET db_name = ${banco} WHERE id = ${A}`;
      const r = rodar(entregue, [A], { script: 'familia-conferir.sh' });
      expect(r.out).toContain('não achei esta Família no central ou não consegui ler');
      expect(r.code).toBe(1);
    },
  );

  it('conferidor: passa quando as pessoas são as mesmas', () => {
    const r = rodar(entregue, [A], { script: 'familia-conferir.sh' });
    expect(r.out).toContain('ok: as pessoas do banco são as mesmas do central');
    expect(r.code).toBe(0);
  });

  describe('recusas', () => {
    const pedido = (kind: string, status: string) =>
      central`INSERT INTO deletion_requests (kind, household_id, status, execute_after) VALUES (${kind}, ${A}, ${status}, now() + interval '7 days')`;
    const situacaoRecusada: [string, string, () => unknown][] = [
      [
        'Família sendo criada',
        'status',
        () => central`UPDATE households SET status = 'provisioning' WHERE id = ${A}`,
      ],
      [
        'Família sendo apagada',
        'status',
        () => central`UPDATE households SET status = 'deleting' WHERE id = ${A}`,
      ],
      ['Família apagada', 'status', () => central`UPDATE households SET status = 'deleted' WHERE id = ${A}`],
      ['pedido de exclusão novo', 'pedido_de_exclusao', () => pedido('household', 'pending')],
      ['pedido de exclusão aprovado', 'pedido_de_exclusao', () => pedido('household', 'approved')],
      ['pedido esperando a cópia', 'pedido_de_exclusao', () => pedido('household', 'waiting_exports')],
      ['só na lista local', 'familia_excluida', () => listas([A], [])],
      ['só na lista do Drive', 'familia_excluida', () => listas([], [A])],
      ['nas duas listas', 'familia_excluida', () => listas([A])],
      [
        'exclusão do central fora da lista',
        'lista_incompleta',
        () => central`UPDATE households SET status = 'deleted' WHERE id = ${B}`,
      ],
      [
        'sem lista',
        'sem_lista',
        () => ['backups', 'drive'].forEach((d) => rmSync(path.join(raiz, d, 'exclusoes.txt'))),
      ],
      [
        'nome de banco fora do padrão',
        'dado_invalido',
        () => central`UPDATE households SET db_name = 'qualquer' WHERE id = ${A}`,
      ],
    ];

    it.each(situacaoRecusada)('%s: preparar, trocar e voltar recusam (%s)', async (_caso, motivo, mudar) => {
      await prontoParaTrocar();
      mkdirSync(path.dirname(registro()));
      await mudar();
      const antes = await familia();
      recusado(rodar(entregue, ['preparar', A, dumpA]), motivo);
      recusado(rodar(comTroca, ['trocar', A, NOVO], { input: `${NOVO}\n` }), motivo);
      // Uma troca já feita: a volta passa pelas mesmas recusas.
      if (motivo !== 'dado_invalido') {
        writeFileSync(registro(), `1 concluida trocar active ${NOVO}2 ${BANCO_A} - -\n`);
        recusado(rodar(comTroca, ['voltar', A], { input: `${NOVO}2\n` }), motivo);
      }
      expect(await familia()).toEqual(antes);
      expect(await restaurados()).toEqual([NOVO]);
      expect(backupsFeitos()).toEqual([]);
    });

    it.each(['cancelled', 'done'])('pedido de exclusão encerrado (%s) não impede', async (status) => {
      await pedido('household', status);
      await pedido('saida', 'pending');
      expect(rodar(entregue, ['preparar', A, dumpA]).code).toBe(0);
    });

    it('Família que não existe, id inválido e Família principal', async () => {
      const fora = '99999999-9999-4999-8999-999999999999';
      for (const args of [
        ['preparar', fora, dumpA],
        ['descartar', fora, NOVO],
        ['voltar', fora],
      ])
        recusado(rodar(entregue, args), 'familia_inexistente');
      recusado(rodar(entregue, ['preparar', "x' or '1'='1", dumpA]), 'id_invalido');
      for (const args of [
        ['preparar', A, dumpA],
        ['descartar', A, NOVO],
        ['voltar', A],
      ])
        recusado(rodar(entregue, args, { PGDATABASE: BANCO_A }), 'familia_principal');
      recusado(rodar(comTroca, ['trocar', A, NOVO], { PGDATABASE: BANCO_A }), 'familia_principal');
      expect(await restaurados()).toEqual([]);
    });

    it('banco atual que não existe, disco cheio e nome longo demais', async () => {
      const discoCheio = instalar({
        'familia-restaurar.sh': (t) =>
          t.replace('df -Pk /backups', "printf 'cabeçalho\\nx 1 1 1024 1%% /\\n'"),
      });
      recusado(rodar(discoCheio, ['preparar', A, dumpA]), 'sem_espaco');
      await central`UPDATE households SET db_name = 'hh_nao_existe_test' WHERE id = ${A}`;
      const sumido = gravarBackup(BANCO_A, A, { nome: 'hh_nao_existe_test' });
      const semBanco = rodar(entregue, ['preparar', A, sumido]);
      recusado(semBanco, 'banco_atual_ausente');
      expect(semBanco.out).toContain('ainda não há roteiro');
      expect(semBanco.out).toContain('Não use os comandos de "Restaurar"');
      for (const f of [sumido, sumido.replace('.dump', '.retrato')]) rmSync(f);

      const longo = `hh_${'x'.repeat(59)}`;
      await copiarBanco(BANCO_A, longo);
      try {
        await central`UPDATE households SET db_name = ${longo} WHERE id = ${A}`;
        const dump = gravarBackup(BANCO_A, A, { nome: longo });
        recusado(rodar(entregue, ['preparar', A, dump]), 'nome_longo');
        for (const f of [dump, dump.replace('.dump', '.retrato')]) rmSync(f);
      } finally {
        await apagarBanco(longo);
      }
    });

    it('uma execução por vez', async () => {
      const trava = spawn('flock', [path.join(raiz, 'familia-restaurar.lock'), 'sleep', '30'], {
        detached: true,
        stdio: 'ignore',
      });
      try {
        await expect
          .poll(() => spawnSync('flock', ['-n', path.join(raiz, 'familia-restaurar.lock'), 'true']).status)
          .toBe(1);
        const r = rodar(entregue, ['preparar', A, dumpA]);
        expect(r.out).toContain('já existe uma restauração de Família em andamento');
        expect(r.code).toBe(1);
      } finally {
        process.kill(-trava.pid!, 'SIGKILL');
      }
    });

    it('trocar: banco que não serve', async () => {
      const trocar = (banco: string) => rodar(comTroca, ['trocar', A, banco], { input: `${banco}\n` });
      recusado(trocar(NOVO), 'banco_inexistente');
      recusado(trocar(BANCO_B), 'banco_de_outra_familia');
      recusado(trocar(`${BANCO_B}_r`), 'banco_de_outra_familia');
      recusado(trocar(BANCO_A), 'banco_de_outra_familia');
      recusado(trocar(CENTRAL), 'banco_de_outra_familia');
      await prontoParaTrocar();
      await admin.unsafe(`GRANT CONNECT ON DATABASE ${NOVO} TO PUBLIC`);
      recusado(trocar(NOVO), 'banco_aberto');
      await admin.unsafe(`REVOKE ALL ON DATABASE ${NOVO} FROM PUBLIC`);
      const semConfirmar = rodar(comTroca, ['trocar', A, NOVO], { input: 'sim\n' });
      expect(semConfirmar.out).toContain('não confirmado: nada mudou');
      expect(semConfirmar.out).toContain('avise antes, fora do app, as duas pessoas');
      expect(semConfirmar.code).toBe(1);
      mkdirSync(path.dirname(registro()));
      writeFileSync(registro(), `1 concluida voltar active ${NOVO} ${BANCO_A} - -\n`);
      recusado(trocar(NOVO), 'banco_ja_usado');
      expect(await familia()).toMatchObject({ status: 'active', db_name: BANCO_A });
      expect(backupsFeitos()).toEqual([]);
    });
  });

  it('trocar, como é entregue, recusa mesmo com tudo pronto', async () => {
    await prontoParaTrocar();
    const antes = await familia();
    recusado(
      rodar(entregue, ['trocar', A, NOVO], { input: `${NOVO}\n`, catalogo_versao: VERSAO_NOVA }),
      'catalogo',
    );
    expect(await familia()).toEqual(antes);
    expect(existsSync(registro())).toBe(false);
  });

  describe.each(['active', 'blocked'])('troca de uma Família que estava "%s"', (anterior) => {
    beforeEach(async () => {
      await central`UPDATE households SET status = ${anterior} WHERE id = ${A}`;
      await prontoParaTrocar();
    });
    const trocar = (dir = comTroca, extra = {}) =>
      rodar(dir, ['trocar', A, NOVO], { input: `${NOVO}\n`, ...extra });
    const voltar = (dir = comTroca, extra = {}) =>
      rodar(dir, ['voltar', A], { input: `${BANCO_A}\n`, ...extra });
    const trocada = { status: anterior, db_name: NOVO, schema_version: VERSAO_NOVA };
    const original = { status: anterior, db_name: BANCO_A, schema_version: VERSAO_A };
    const TROCA = `concluida trocar ${anterior} ${BANCO_A} ${NOVO} ${VERSAO_A} ${VERSAO_NOVA}`;
    const VOLTA = `concluida voltar ${anterior} ${NOVO} ${BANCO_A} ${VERSAO_NOVA} ${VERSAO_A}`;
    const estadoDosBancos = async () => ({ antigo: await aberto(BANCO_A), novo: await aberto(NOVO) });

    it('troca com a Família bloqueada, devolve o status e volta', async () => {
      const deB = await impressao(B, BANCO_B);
      const ida = trocar();
      expect(ida.out).toContain(`ok: a Família usa o banco "${NOVO}"`);
      expect(ida.code).toBe(0);
      expect(await familia()).toEqual(trocada);
      expect(await estadoDosBancos()).toEqual({ antigo: false, novo: true });
      expect(backupsFeitos()).toEqual([`blocked ${BANCO_A}`, `${anterior} ${NOVO}`]);
      expect(linhasDoRegistro()).toEqual([TROCA]);

      const volta = voltar();
      expect(volta.out).toContain(`ok: a Família usa o banco "${BANCO_A}"`);
      expect(volta.code).toBe(0);
      expect(await familia()).toEqual(original);
      expect(await estadoDosBancos()).toEqual({ antigo: true, novo: false });
      expect(linhasDoRegistro()).toEqual([TROCA, VOLTA]);
      expect(await auditoria()).toEqual([
        {
          action: 'household_database_switched',
          household_id: A,
          detail: { action: 'trocar', from: BANCO_A, to: NOVO },
        },
        {
          action: 'household_database_switched',
          household_id: A,
          detail: { action: 'voltar', from: NOVO, to: BANCO_A },
        },
      ]);
      expect(await impressao(B, BANCO_B)).toEqual(deB);
    });

    it('repetir uma ação concluída só refaz o backup', async () => {
      trocar();
      expect(trocar().code).toBe(0);
      expect(linhasDoRegistro()).toEqual([TROCA]);
      voltar();
      expect(voltar().code).toBe(0);
      expect(linhasDoRegistro()).toEqual([TROCA, VOLTA]);
      expect(backupsFeitos()).toHaveLength(6);
      expect(await familia()).toEqual(original);
    });

    // Queda (kill -9) logo antes de cada linha marcada.
    const quedas: [string, string, boolean][] = [
      ['antes de anotar', '# passo 1:', false],
      ['antes de bloquear', '# passo 2:', false],
      ['com a Família bloqueada', '# passo 3:', false],
      ['antes do backup', '# passo 4:', false],
      ['com o banco antigo fechado', 'permitir_conexoes "$para" true ||', false],
      ['antes da troca no central', '# passo 5:', false],
      ['logo depois da troca', '# passo 6:', true],
      ['antes de devolver o status', '# passo 7:', true],
      ['com o status devolvido', 'anotar concluida ||', true],
      ['antes do último backup', '# passo 8:', true],
    ];
    const queda = (marca: string) =>
      instalar({
        ...COM_TROCA,
        'familia-restaurar.sh': (t) => {
          expect(t.split(marca)).toHaveLength(2);
          return t.replace(marca, () => `kill -9 $$\n${marca}`);
        },
      });

    it.each(quedas)('queda %s: trocar de novo termina, e voltar resolve', async (_caso, marca, valeu) => {
      const quebrado = queda(marca);
      expect(trocar(quebrado).sinal).toBe('SIGKILL');
      expect(await familia()).toMatchObject({ db_name: valeu ? NOVO : BANCO_A });
      expect(await existe(NOVO)).toBe(true);
      const semNada = linhasDoRegistro().length === 0;
      expect(semNada).toBe(marca === '# passo 1:');

      expect(trocar().code).toBe(0);
      expect(await familia()).toEqual(trocada);
      expect(await estadoDosBancos()).toEqual({ antigo: false, novo: true });
      expect(linhasDoRegistro()).toEqual([TROCA]);
      expect(await auditoria()).toHaveLength(1);

      // A mesma queda, agora resolvida só com "voltar".
      await central`UPDATE households SET db_name = ${BANCO_A}, schema_version = ${VERSAO_A}, status = ${anterior} WHERE id = ${A}`;
      await admin.unsafe(`ALTER DATABASE ${BANCO_A} ALLOW_CONNECTIONS true`);
      rmSync(registro());
      expect(trocar(quebrado).sinal).toBe('SIGKILL');
      const volta = voltar();
      if (semNada) recusado(volta, 'sem_troca');
      else expect(volta.code).toBe(0);
      expect(await familia()).toEqual(original);
      expect(await aberto(BANCO_A)).toBe(true);
      const ultima = linhasDoRegistro().at(-1);
      expect(ultima).toBe(valeu ? VOLTA : undefined);
    });

    it.each(quedas)('queda %s da volta: voltar de novo termina', async (_caso, marca) => {
      expect(trocar().code).toBe(0);
      expect(voltar(queda(marca)).sinal).toBe('SIGKILL');
      const r = voltar();
      expect(r.code).toBe(0);
      expect(await familia()).toEqual(original);
      expect(await estadoDosBancos()).toEqual({ antigo: true, novo: false });
      expect(linhasDoRegistro()).toEqual([TROCA, VOLTA]);
    });

    it.each(quedas.filter(([, , valeu]) => valeu))(
      'queda %s, com o Drive fora do ar: a mesma ação termina e a Família volta',
      async (_caso, marca) => {
        const semDrive = { DRIVE_FORA: '1' };
        expect(trocar(queda(marca)).sinal).toBe('SIGKILL');
        // Uma volta nova continua exigindo a lista; terminar a troca que já valeu, não.
        recusado(voltar(comTroca, semDrive), 'drive_indisponivel');
        const ida = trocar(comTroca, semDrive);
        expect(ida.code).toBe(0);
        if (marca !== '# passo 8:') expect(ida.out).toContain('não está confiável (drive_indisponivel)');
        expect(await familia()).toEqual(trocada);
        expect(linhasDoRegistro()).toEqual([TROCA]);

        expect(voltar(queda(marca)).sinal).toBe('SIGKILL');
        expect(voltar(comTroca, semDrive).code).toBe(0);
        expect(await familia()).toEqual(original);
        expect(await estadoDosBancos()).toEqual({ antigo: true, novo: false });
        expect(linhasDoRegistro()).toEqual([TROCA, VOLTA]);
        expect(await auditoria()).toHaveLength(2);
      },
    );

    it('queda antes de a troca valer, com o Drive fora do ar: trocar recusa, e voltar desfaz', async () => {
      const semDrive = { DRIVE_FORA: '1' };
      expect(trocar(queda('# passo 5:')).sinal).toBe('SIGKILL');
      recusado(trocar(comTroca, semDrive), 'drive_indisponivel');
      expect(await familia()).toEqual({ ...original, status: 'blocked' });
      expect(voltar(comTroca, semDrive).code).toBe(0);
      expect(await familia()).toEqual(original);
    });

    it.each<[string, [string[], string[]], object]>([
      ['nas duas listas', [[A], [A]], {}],
      ['só na do Drive', [[], [A]], {}],
      ['na local, com o Drive fora do ar', [[A], []], { DRIVE_FORA: '1' }],
    ])('Família excluída (%s): a troca que já valeu não termina', async (_caso, [local, drive], extra) => {
      expect(trocar(queda('# passo 6:')).sinal).toBe('SIGKILL');
      listas(local, drive);
      recusado(trocar(comTroca, extra), 'familia_excluida');
      expect(await familia()).toEqual({ ...trocada, status: 'blocked' });
      listas([]);
      expect(trocar().code).toBe(0);

      expect(voltar(queda('# passo 6:')).sinal).toBe('SIGKILL');
      listas(local, drive);
      recusado(voltar(comTroca, extra), 'familia_excluida');
      expect(await familia()).toEqual({ ...original, status: 'blocked' });
    });

    const mudarStatus = (status: string) => central`UPDATE households SET status = ${status} WHERE id = ${A}`;

    it.each([
      ['deleted', 'familia_excluida'],
      ['deleting', 'status'],
      ['provisioning', 'status'],
    ])('com a Família "%s", nem terminar nem repetir uma troca que já valeu (%s)', async (status, motivo) => {
      const recusa = async (acao: typeof trocar, depois: object) => {
        const antes = { registro: linhasDoRegistro(), backups: backupsFeitos() };
        await mudarStatus(status);
        recusado(acao(), motivo);
        expect(await familia()).toEqual({ ...depois, status });
        expect({ registro: linhasDoRegistro(), backups: backupsFeitos() }).toEqual(antes);
      };

      expect(trocar(queda('# passo 6:')).sinal).toBe('SIGKILL');
      await recusa(trocar, trocada);
      await mudarStatus('blocked');
      expect(trocar().code).toBe(0);
      await recusa(trocar, trocada);

      await mudarStatus(anterior);
      expect(voltar(queda('# passo 6:')).sinal).toBe('SIGKILL');
      await recusa(voltar, original);
      await mudarStatus('blocked');
      expect(voltar().code).toBe(0);
      await recusa(voltar, original);
    });

    it.each(['active', 'blocked', 'deleting', 'deleted', 'provisioning'].filter((s) => s !== anterior))(
      'o status vira "%s" no fim da troca: avisa e não mexe nele',
      async (status) => {
        // Com a Família "blocked" e um status anterior "active", quem segura é o pedido de exclusão.
        const sql =
          status === 'blocked'
            ? `insert into public.deletion_requests (kind, household_id, execute_after) values ('household', '$id', now() + interval '7 days')`
            : `update public.households set status = '${status}' where id = '$id'`;
        const dir = instalar({
          ...COM_TROCA,
          'familia-restaurar.sh': (t) =>
            t.replace('  # passo 7:', () => `  central -c "${sql}"\n  # passo 7:`),
        });
        const r = trocar(dir);
        expect(r.out).toContain(`AVISO: o status da Família não voltou para "${anterior}", está "${status}"`);
        expect(r.code).toBe(0);
        expect(await familia()).toEqual({ ...trocada, status });
      },
    );

    it('troca pela metade com o central em outro banco da Família: trocar e voltar recusam', async () => {
      const outro = `${BANCO_A}_r9`;
      const recusa = async (acao: typeof trocar) => {
        await central`UPDATE households SET db_name = ${outro} WHERE id = ${A}`;
        const antes = { familia: await familia(), registro: linhasDoRegistro() };
        recusado(acao(), 'dado_invalido');
        expect({ familia: await familia(), registro: linhasDoRegistro() }).toEqual(antes);
      };
      expect(trocar(queda('# passo 5:')).sinal).toBe('SIGKILL');
      await recusa(trocar);
      await recusa(voltar);

      await central`UPDATE households SET db_name = ${BANCO_A} WHERE id = ${A}`;
      expect(trocar().code).toBe(0);
      expect(voltar(queda('# passo 5:')).sinal).toBe('SIGKILL');
      await recusa(voltar);
    });

    it('sinal ao terminar uma troca que já valeu: termina', async () => {
      const comSinal = instalar({
        ...COM_TROCA,
        'familia-restaurar.sh': (t) => t.replace('  # passo 7:', '  kill -TERM $$$$; kill -INT $$$$\n$&'),
      });
      expect(trocar(queda('# passo 6:')).sinal).toBe('SIGKILL');
      expect(trocar(comSinal).code).toBe(0);
      expect(await familia()).toEqual(trocada);
      expect(linhasDoRegistro()).toEqual([TROCA]);

      expect(voltar(queda('# passo 6:')).sinal).toBe('SIGKILL');
      expect(voltar(comSinal).code).toBe(0);
      expect(await familia()).toEqual(original);
      expect(linhasDoRegistro()).toEqual([TROCA, VOLTA]);
    });

    it('sinal logo depois da troca no central: termina', async () => {
      const dir = instalar({
        ...COM_TROCA,
        'familia-restaurar.sh': (t) => t.replace('  # passo 6:', '  kill -TERM $$$$; kill -INT $$$$\n$&'),
      });
      expect(trocar(dir).code).toBe(0);
      expect(await familia()).toEqual(trocada);
      expect(linhasDoRegistro()).toEqual([TROCA]);
    });

    it('terminar uma troca que já valeu não reabre a Família com pedido de exclusão', async () => {
      expect(trocar(queda('# passo 7:')).sinal).toBe('SIGKILL');
      await central`INSERT INTO deletion_requests (kind, household_id, execute_after) VALUES ('household', ${A}, now() + interval '7 days')`;
      const r = trocar();
      expect(r.code).toBe(0);
      if (anterior === 'active') expect(r.out).toContain('AVISO: o status da Família não voltou');
      expect(await familia()).toEqual({ ...trocada, status: 'blocked' });
    });

    it('na volta, o backup que falha só avisa: o banco que sai fica fechado e guardado', async () => {
      expect(trocar().code).toBe(0);
      const r = voltar(comTroca, { CODIGO_BACKUP: '1' });
      expect(r.out).toContain('AVISO: o backup falhou, mas a volta segue');
      // O backup do fim também falha, e isso continua sendo erro.
      expect(r.out).toContain('mas o backup dele falhou');
      expect(r.code).toBe(1);
      expect(await familia()).toEqual(original);
      expect(await estadoDosBancos()).toEqual({ antigo: true, novo: false });
      expect(linhasDoRegistro()).toEqual([TROCA, VOLTA]);
    });

    it('o backup falha: nada é trocado. Só o envio para fora falha: segue com aviso', async () => {
      const falhou = trocar(comTroca, { CODIGO_BACKUP: '1' });
      expect(falhou.out).toContain('o backup falhou');
      expect(falhou.out).toContain(`nada foi trocado: a Família continua no banco "${BANCO_A}"`);
      expect(falhou.code).toBe(1);
      expect(await familia()).toEqual(original);
      expect(await estadoDosBancos()).toEqual({ antigo: true, novo: true });
      expect(linhasDoRegistro()).toEqual([]);

      const aviso = trocar(comTroca, { CODIGO_BACKUP: '75' });
      expect(aviso.out).toContain('AVISO: o backup local está certo');
      expect(aviso.code).toBe(0);
      expect(await familia()).toEqual(trocada);
    });

    it('alguém ainda usa o banco: desiste e desfaz', async () => {
      const uso = postgres(urlDe(BANCO_A), { max: 1, onnotice: () => {} });
      try {
        await uso`SELECT 1`;
        const r = trocar();
        expect(r.out).toContain('continua em uso');
        expect(r.code).toBe(1);
      } finally {
        await uso.end({ timeout: 5 });
      }
      expect(await familia()).toEqual(original);
      expect(backupsFeitos()).toEqual([]);
    });

    it('interrupção antes da troca: desfaz', async () => {
      const lenta = instalar(COM_TROCA, { esperaConexoes: 20 });
      const filho = spawn(path.join(lenta, 'familia-restaurar.sh'), ['trocar', A, NOVO], {
        env,
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      const fim = new Promise<number | null>((ok) => filho.on('exit', ok));
      filho.stdin.end(`${NOVO}\n`);
      await expect
        .poll(async () => linhasDoRegistro().length && (await familia())!.status, { timeout: 15_000 })
        .toBe('blocked');
      filho.kill('SIGTERM');
      expect(await fim).toBe(130);
      expect(await familia()).toEqual(original);
      expect(linhasDoRegistro()).toEqual([]);
      expect(await existe(NOVO)).toBe(true);
    });

    it.each([
      ['de anotar', /( {4}\[ "\$retomando" = 1 \] \|\| anotar iniciada .*\n)/],
      ['de bloquear', /( {4}\[ "\$_m" = 1 \] \|\| \{ bloqueada=.*\n)/],
    ])('interrupção logo depois %s: desfaz', async (_passo, linha) => {
      // No segundo caso o sinal chega antes de o script ler a resposta do central.
      const partes = _passo === 'de anotar' ? '$1    kill -TERM $$$$\n' : '    kill -TERM $$$$\n$1';
      const dir = instalar({ ...COM_TROCA, 'familia-restaurar.sh': (t) => t.replace(linha, partes) });
      const r = trocar(dir);
      expect(r.out).toContain('nada foi trocado');
      expect(r.code).toBe(130);
      expect(await familia()).toEqual(original);
      expect(linhasDoRegistro()).toEqual([]);
      expect(await estadoDosBancos()).toEqual({ antigo: true, novo: true });
    });

    it('interrupção no fim da volta: desfaz e fecha de novo o banco antigo', async () => {
      expect(trocar().code).toBe(0);
      const dir = instalar({
        ...COM_TROCA,
        'familia-restaurar.sh': (t) => t.replace('# passo 5:', 'kill -TERM $$$$\n$&'),
      });
      const r = voltar(dir);
      expect(r.out).toContain(`nada foi trocado: a Família continua no banco "${NOVO}"`);
      expect(r.code).toBe(130);
      expect(await familia()).toEqual(trocada);
      expect(await estadoDosBancos()).toEqual({ antigo: false, novo: true });
      expect(linhasDoRegistro()).toEqual([TROCA]);
    });

    it('interrupção antes de anotar: o registro das trocas anteriores fica como estava', async () => {
      const antes = `1 ${VOLTA}\n`;
      mkdirSync(path.dirname(registro()));
      writeFileSync(registro(), antes);
      await copiarBanco(BANCO_A, `${NOVO}2`);
      const dir = instalar({
        ...COM_TROCA,
        'familia-restaurar.sh': (t) =>
          t.replace('    [ "$retomando" = 1 ] || anotar', '    kill -TERM $$$$\n$&'),
      });
      const r = rodar(dir, ['trocar', A, `${NOVO}2`], { input: `${NOVO}2\n` });
      expect(r.out).toContain('nada foi trocado');
      expect(r.code).toBe(130);
      expect(readFileSync(registro(), 'utf8')).toBe(antes);
      expect(await familia()).toEqual(original);
    });

    it('alguém muda o status no painel quando a troca começa: desiste e não mexe no que mudou', async () => {
      const outro = anterior === 'active' ? 'blocked' : 'active';
      const dir = instalar({
        ...COM_TROCA,
        'familia-restaurar.sh': (t) =>
          t.replace(
            '    bloqueada=1 #',
            `    central -c "update public.households set status = '${outro}' where id = '$id'"\n$&`,
          ),
      });
      const r = trocar(dir);
      expect(r.out).toContain('mudou no central enquanto a troca começava');
      expect(r.code).toBe(1);
      expect(await familia()).toEqual({ ...original, status: outro });
      expect(linhasDoRegistro()).toEqual([]);
    });

    it('saída fechada e sinais depois da troca: termina, e o banco novo continua lá', async () => {
      const lenta = instalar(COM_TROCA, { esperaCache: 3 });
      const filho = spawn(path.join(lenta, 'familia-restaurar.sh'), ['trocar', A, NOVO], {
        env,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      filho.stdout.resume();
      filho.stderr.resume();
      const fim = new Promise<number | null>((ok) => filho.on('exit', ok));
      filho.stdin.end(`${NOVO}\n`);
      await expect.poll(async () => (await familia())!.db_name, { timeout: 20_000 }).toBe(NOVO);
      filho.stdout.destroy();
      filho.stderr.destroy();
      for (const sinal of ['SIGHUP', 'SIGTERM', 'SIGINT', 'SIGPIPE'] as const) filho.kill(sinal);
      expect(await fim).toBe(0);
      expect(await existe(NOVO)).toBe(true);
      expect(await familia()).toEqual(trocada);
      expect(linhasDoRegistro()).toEqual([TROCA]);
      expect(backupsFeitos()).toHaveLength(2);
    });

    it('saída fechada e backup final com falha: o banco novo continua em uso', async () => {
      const lenta = instalar(
        {
          ...COM_TROCA,
          'backup.sh': () =>
            BACKUP_FALSO.replace('exit "', '! [ "$(wc -l < "$RAIZ/feitos")" = 2 ] || exit 1\nexit "'),
        },
        { esperaCache: 2 },
      );
      const filho = spawn(path.join(lenta, 'familia-restaurar.sh'), ['trocar', A, NOVO], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      filho.stdout.resume();
      filho.stderr.resume();
      const fim = new Promise<number | null>((ok) => filho.on('exit', ok));
      filho.stdin.end(`${NOVO}\n`);
      await expect.poll(async () => (await familia())!.db_name, { timeout: 20_000 }).toBe(NOVO);
      filho.stdout.destroy();
      filho.stderr.destroy();
      expect(await fim).toBe(1);
      expect(await existe(NOVO)).toBe(true);
      expect(await familia()).toEqual(trocada);
    });

    it.each<[string, string, object, RegExp]>([
      [
        'alguém desbloqueia a Família',
        `update households set status = 'active' where id = '${A}'`,
        { status: 'active', db_name: BANCO_A },
        /nada foi trocado/,
      ],
      [
        'chega um pedido de exclusão',
        `insert into deletion_requests (kind, household_id, execute_after) values ('household', '${A}', now() + interval '7 days')`,
        { status: 'blocked', db_name: BANCO_A },
        /nada foi trocado/,
      ],
      [
        'o banco da Família muda',
        `update households set db_name = 'hh_outro_test' where id = '${A}'`,
        { status: 'blocked', db_name: 'hh_outro_test' },
        /o central passou a apontar para outro banco/,
      ],
    ])('%s no meio: o central recusa a troca', async (_caso, sql, esperado, mensagem) => {
      const r = trocar(comTroca, { NO_BACKUP: sql });
      expect(r.out).toContain('a Família mudou no central durante a troca');
      expect(r.out).toMatch(mensagem);
      expect(r.code).toBe(1);
      expect(await familia()).toMatchObject(esperado);
      expect(await auditoria()).toEqual([]);
      expect(await existe(NOVO)).toBe(true);
    });

    it('com uma troca pela metade, outra troca e o descarte recusam', async () => {
      trocar(queda('# passo 5:'));
      await prontoParaTrocar(`${NOVO}2`);
      recusado(rodar(comTroca, ['trocar', A, `${NOVO}2`], { input: `${NOVO}2\n` }), 'troca_pendente');
      recusado(rodar(comTroca, ['descartar', A, `${NOVO}2`], { input: `${NOVO}2\n` }), 'troca_pendente');
      expect(await restaurados()).toEqual([NOVO, `${NOVO}2`]);
    });
  });

  describe('descartar', () => {
    const descartar = (banco: string, input = `${banco}\n`) =>
      rodar(comTroca, ['descartar', A, banco], { input });

    it('apaga o banco que nunca entrou em uso, só com a confirmação', async () => {
      await prontoParaTrocar();
      expect(descartar(NOVO, 'sim\n').code).toBe(1);
      expect(await existe(NOVO)).toBe(true);
      const r = descartar(NOVO);
      expect(r.out).toContain(`ok: o banco "${NOVO}" foi apagado`);
      expect(r.code).toBe(0);
      expect(await existe(NOVO)).toBe(false);
      recusado(descartar(NOVO), 'banco_inexistente');
    });

    it('nunca apaga o banco em uso, o de outra Família nem o que não tem registro', async () => {
      recusado(descartar(BANCO_A), 'banco_em_uso');
      recusado(descartar(BANCO_B), 'banco_de_outra_familia');
      recusado(descartar(CENTRAL), 'banco_de_outra_familia');
      recusado(descartar('postgres'), 'banco_de_outra_familia');
      await prontoParaTrocar();
      await central`UPDATE households SET db_name = ${NOVO} WHERE id = ${A}`;
      recusado(descartar(BANCO_A), 'sem_registro');
      // Mesmo que quem aponte para o banco seja outra Família, e já apagada.
      await central`UPDATE households SET db_name = ${BANCO_A} WHERE id = ${A}`;
      await central`UPDATE households SET db_name = ${NOVO}, status = 'deleted' WHERE id = ${B}`;
      recusado(descartar(NOVO), 'banco_em_uso');
      for (const banco of [BANCO_A, BANCO_B, NOVO]) expect(await existe(banco)).toBe(true);
    });

    it('guarda por 7 dias o banco que saiu de uso', async () => {
      await copiarBanco(BANCO_A, NOVO);
      await copiarBanco(BANCO_A, `${NOVO}2`);
      await central`UPDATE households SET db_name = ${`${NOVO}2`} WHERE id = ${A}`;
      const gravar = (dias: number) => {
        const hora = Math.floor(Date.now() / 1000 - dias * 86_400);
        mkdirSync(path.dirname(registro()), { recursive: true });
        writeFileSync(
          registro(),
          `1 concluida trocar active ${NOVO} ${BANCO_A} - -\n2 concluida trocar active ${BANCO_A} ${NOVO} - -\n${hora} concluida trocar active ${NOVO} ${NOVO}2 - -\n`,
        );
      };
      gravar(6.9);
      recusado(descartar(NOVO), 'prazo');
      expect(await existe(NOVO)).toBe(true);
      gravar(7.1);
      expect(descartar(NOVO).code).toBe(0);
      expect(await existe(NOVO)).toBe(false);
    });
  });

  describe('aviso do banco antigo guardado há mais de 7 dias (EDU-155)', () => {
    const arquivo = () => path.join(raiz, 'ops/old-databases.json');
    const conferir = (extra: Record<string, string> = {}) =>
      rodar(entregue, [], { script: 'banco-antigo.sh', OLD_DATABASES_STATUS_FILE: arquivo(), ...extra });
    const estado = () => {
      const texto = readFileSync(arquivo(), 'utf8');
      // Só resultado, horário e quantidade: nenhum id nem nome de banco.
      expect(texto).toMatch(/^\{"timestamp":\d+,"status":("ok","count":\d+|"error")\}\n$/);
      const { status, count } = JSON.parse(texto);
      return status === 'ok' ? count : status;
    };
    /** Grava o registro de uma Família. Cada linha: dias atrás, fase, ação, banco de saída e banco de entrada. */
    const gravar = (linhas: [number, string, string, string, string][], id = A) => {
      mkdirSync(path.dirname(registro()), { recursive: true });
      writeFileSync(
        path.join(path.dirname(registro()), id),
        linhas
          .map(([dias, fase, acao, de, para]) => {
            const hora = Math.floor(Date.now() / 1000 - dias * 86_400);
            return `${hora} ${fase} ${acao} active ${de} ${para} - -\n`;
          })
          .join(''),
      );
    };
    const quantos = (extra?: Record<string, string>) => {
      const r = conferir(extra);
      expect(r.out).not.toContain('ERRO');
      expect(r.code).toBe(0);
      return estado();
    };
    beforeEach(() => rmSync(path.join(raiz, 'ops'), { recursive: true, force: true }));

    it('sem nenhuma troca: nada a avisar', () => {
      expect(quantos()).toBe(0);
    });

    it('avisa depois de 7 dias, não apaga nada, e o aviso some depois do "descartar"', async () => {
      await prontoParaTrocar();
      expect(rodar(comTroca, ['trocar', A, NOVO], { input: `${NOVO}\n` }).code).toBe(0);
      expect(quantos()).toBe(0);
      const envelhecer = (dias: number) => gravar([[dias, 'concluida', 'trocar', BANCO_A, NOVO]]);
      envelhecer(6.99);
      expect(quantos()).toBe(0);
      envelhecer(7.01);
      const antes = { familia: await familia(), registro: readFileSync(registro(), 'utf8') };
      expect(quantos()).toBe(1);
      expect(await existe(BANCO_A)).toBe(true);
      expect({ familia: await familia(), registro: readFileSync(registro(), 'utf8') }).toEqual(antes);

      // O banco de saída aqui é o novo: o BANCO_A é usado pelos outros testes.
      await central`UPDATE households SET db_name = ${BANCO_A} WHERE id = ${A}`;
      gravar([
        [20, 'concluida', 'trocar', BANCO_A, NOVO],
        [8, 'concluida', 'voltar', NOVO, BANCO_A],
      ]);
      expect(quantos()).toBe(1);
      expect(rodar(comTroca, ['descartar', A, NOVO], { input: `${NOVO}\n` }).code).toBe(0);
      expect(quantos()).toBe(0);
    });

    it('depois de uma volta, conta o banco que saiu nela, a partir dela', async () => {
      await prontoParaTrocar();
      const volta = (dias: number) =>
        gravar([
          [30, 'concluida', 'trocar', BANCO_A, NOVO],
          [dias, 'concluida', 'voltar', NOVO, BANCO_A],
        ]);
      volta(6);
      expect(quantos()).toBe(0);
      volta(8);
      const r = conferir();
      expect(r.out).toContain(`1 banco(s) antigo(s) guardado(s) há mais de 7 dias: ${NOVO}.`);
      expect(estado()).toBe(1);
    });

    it('vale a última saída de um banco que entrou e saiu duas vezes', async () => {
      await prontoParaTrocar();
      await central`UPDATE households SET db_name = ${NOVO} WHERE id = ${A}`;
      const linhas = (dias: number): Parameters<typeof gravar>[0] => [
        [40, 'concluida', 'trocar', BANCO_A, NOVO],
        [30, 'concluida', 'voltar', NOVO, BANCO_A],
        [dias, 'concluida', 'trocar', BANCO_A, NOVO],
      ];
      gravar(linhas(2));
      expect(quantos()).toBe(0);
      gravar(linhas(9));
      expect(quantos()).toBe(1);
    });

    it('soma as Famílias; troca não terminada, banco apagado e sobra de gravação não contam', async () => {
      await prontoParaTrocar();
      await copiarBanco(BANCO_A, `${BANCO_B}_r`);
      gravar([[9, 'iniciada', 'trocar', NOVO, BANCO_A]]);
      expect(quantos()).toBe(0);
      gravar([
        [12, 'concluida', 'trocar', `${NOVO}7`, NOVO],
        [9, 'concluida', 'voltar', NOVO, BANCO_A],
      ]);
      gravar([[9, 'concluida', 'trocar', `${BANCO_B}_r`, BANCO_B]], B);
      writeFileSync(`${registro()}.tmp`, 'pela metade');
      expect(quantos()).toBe(2);
    });

    it.each<[string, () => void, Record<string, string>]>([
      ['linha cortada', () => writeFileSync(registro(), '1 concluida trocar active\n'), {}],
      ['hora no futuro', () => gravar([[-2, 'concluida', 'trocar', NOVO, BANCO_A]]), {}],
      ['pasta no lugar do arquivo', () => (rmSync(registro()), mkdirSync(registro())), {}],
      ['arquivo que não é de uma Família', () => writeFileSync(`${registro()}x`, ''), {}],
      [
        'arquivo no lugar da pasta',
        () => {
          rmSync(path.dirname(registro()), { recursive: true });
          writeFileSync(path.dirname(registro()), '');
        },
        {},
      ],
      // Com o root (nunca é o caso no CI) a pasta segue legível: o arquivo fora do lugar cobre a falha.
      [
        'pasta sem permissão de leitura',
        () => {
          if (process.getuid?.() === 0) writeFileSync(`${registro()}x`, '');
          chmodSync(path.dirname(registro()), 0o300);
        },
        {},
      ],
      [
        'lista de bancos que não abre',
        () => {
          const falso = path.join(raiz, 'bin-sem-lista');
          mkdirSync(falso, { recursive: true });
          writeFileSync(
            path.join(falso, 'psql'),
            `#!/bin/sh\ncase " $* " in *" -d postgres "*) exit 2 ;; esac\nexec "${PG_BIN}/psql" "$@"\n`,
          );
          chmodSync(path.join(falso, 'psql'), 0o755);
        },
        { PATH: 'bin-sem-lista' },
      ],
      ['servidor fora do ar', () => {}, { PGPORT: '1' }],
      ['central que não abre', () => {}, { CENTRAL_DB: 'restaurar_nao_existe_test' }],
    ])('o que não deu para ler é falha, nunca zero: %s', async (_nome, estragar, extra) => {
      await prontoParaTrocar();
      gravar([[9, 'concluida', 'voltar', NOVO, BANCO_A]]);
      estragar();
      const r = conferir(extra.PATH ? { PATH: `${path.join(raiz, extra.PATH)}:${env.PATH}` } : extra);
      if (existsSync(path.dirname(registro()))) chmodSync(path.dirname(registro()), 0o700);
      expect(r.out).toContain('[banco-antigo] ERRO: ');
      expect(r.code).toBe(1);
      expect(estado()).toBe('error');
      expect(readdirSync(path.dirname(arquivo()))).toEqual(['old-databases.json']);
    });
  });

  it('ciclo completo, com o backup.sh de verdade', async () => {
    const comBackup = instalar(APROVA);
    const semDrive = { RCLONE_REMOTE: '' };
    // O backup.sh só envia com remoto e chave: aqui ele só grava local, e a lista de exclusões usa o rclone de mentira.
    const soLocal = instalar({
      ...APROVA,
      'backup.sh': (t) => t.replace('set -eu\n', 'set -eu\nRCLONE_REMOTE=""\n'),
    });
    expect(rodar(comBackup, [], { script: 'backup.sh', ...semDrive }).code).toBe(0);
    expect(rodar(soLocal, ['preparar', A, 'latest']).code).toBe(0);
    await em(
      BANCO_A,
      (sql) => sql`UPDATE bank_accounts SET opening_balance_cents = opening_balance_cents + 1`,
    );
    const ida = rodar(soLocal, ['trocar', A, NOVO], { input: `${NOVO}\n` });
    expect(ida.code).toBe(0);
    expect(await familia()).toMatchObject({ status: 'active', db_name: NOVO });
    const daily = () => readdirSync(path.join(backups, 'households', A, 'daily'));
    expect(daily().filter((f) => f.startsWith(`${NOVO}-`) && f.endsWith('.dump'))).toHaveLength(1);

    const volta = rodar(soLocal, ['voltar', A], { input: `${BANCO_A}\n` });
    expect(volta.code).toBe(0);
    expect(await familia()).toMatchObject({ status: 'active', db_name: BANCO_A });
    recusado(rodar(soLocal, ['descartar', A, NOVO], { input: `${NOVO}\n` }), 'prazo');
    writeFileSync(
      registro(),
      readFileSync(registro(), 'utf8').replace(/^\d+ (concluida voltar)/m, '1000 $1'),
    );
    expect(rodar(soLocal, ['descartar', A, NOVO], { input: `${NOVO}\n` }).code).toBe(0);
    expect(await restaurados()).toEqual([]);
    expect(rodar(entregue, [A], { script: 'familia-conferir.sh' }).code).toBe(0);
  });

  it('nenhuma mensagem dos testes acima traz nome, e-mail ou valor', () => {
    expect(saidas.length).toBeGreaterThan(50);
    expect(saidas.filter((s) => PROIBIDO.test(s))).toEqual([]);
  });
});
