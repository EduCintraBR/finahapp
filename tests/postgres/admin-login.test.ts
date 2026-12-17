/**
 * Provas em Postgres real do login do painel, `finah_admin_login` (EDU-97, Famílias F4-1): nasce como `finah_admin`,
 * não tem permissão própria, só entra no central, e a partida do painel recusa um login diferente do esperado.
 * Usa `DATABASE_URL` (superusuário) e bancos temporários próprios, apagados ao terminar.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminLoginProblems, hasAdminIdentity } from '@/db/admin-login';
import { restrictSystemDatabases, SYSTEM_DATABASES } from '@/db/central';
import { runCentralStep } from '@/db/central-setup';
import { applyRoles, ROLES } from '@/db/roles';

if (existsSync('.env')) process.loadEnvFile('.env');

const BASE_URL = process.env.DATABASE_URL;
if (!BASE_URL) {
  throw new Error('test:roles precisa de DATABASE_URL apontando para um Postgres real (superusuário).');
}

const ROOT = join(import.meta.dirname, '../..');
const CENTRAL = 'finah_panel_central_test';
const FAMILY = 'finah_panel_family_test';
const LOGIN = ROLES.adminLogin;
const PASSWORDS = {
  appPassword: randomBytes(16).toString('hex'),
  provisionerPassword: randomBytes(16).toString('hex'),
};
const LOGIN_PASS = randomBytes(16).toString('hex');

function urlFor(dbName: string, user?: string, password?: string): string {
  const u = new URL(BASE_URL!);
  u.pathname = `/${dbName}`;
  if (user !== undefined) u.username = user;
  if (password !== undefined) u.password = password;
  return u.toString();
}

const openSuper = (dbName: string) => postgres(urlFor(dbName), { max: 1, onnotice: () => {} });

/** Abre uma conexão nova como o login do painel: o papel da sessão é decidido na entrada. */
async function asPanel<T>(
  fn: (sql: postgres.Sql) => Promise<T>,
  { db = CENTRAL, password = LOGIN_PASS, options = '' } = {},
): Promise<T> {
  const sql = postgres(urlFor(db, LOGIN, password), {
    max: 1,
    onnotice: () => {},
    connection: options ? { options } : {},
  });
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const errorCode = (fn: () => Promise<unknown>) =>
  fn().then(
    () => 'sem erro',
    (err: { code?: string }) => err.code,
  );

/** O `migrate` do Compose: papéis no banco da Família e os 3 passos do central. */
async function deploy(adminLoginPassword?: string): Promise<void> {
  const family = openSuper(FAMILY);
  try {
    await applyRoles(family, { ...PASSWORDS, adminLoginPassword });
  } finally {
    await family.end();
  }
  await runCentralStep('prepare', urlFor(FAMILY), { dbName: CENTRAL });
  await runCentralStep('migrate', urlFor(FAMILY, ROLES.provisioner, PASSWORDS.provisionerPassword), {
    dbName: CENTRAL,
  });
  await runCentralStep('grants', urlFor(FAMILY), { dbName: CENTRAL });
}

/** A partida de verdade do painel, até onde dá sem o build: com o login certo ela só para na falta do build. */
function startPanel(): string {
  const url = new URL(BASE_URL!);
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'admin/server/start.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      ADMIN_HOST: 'painel.exemplo.invalid',
      ADMIN_EDGE_SUBNET: '172.31.97.0/24',
      ADMIN_AUTH_SECRET: 'x'.repeat(32),
      ADMIN_DB_HOST: url.hostname,
      ADMIN_DB_PORT: url.port || '5432',
      ADMIN_DB_NAME: CENTRAL,
      FINAH_ADMIN_DB_PASSWORD: LOGIN_PASS,
    },
  });
  expect(r.status).toBe(1);
  expect(r.stdout + r.stderr).not.toContain(LOGIN_PASS);
  return r.stderr;
}

describe('login do painel no central (EDU-97)', () => {
  let admin: postgres.Sql;
  let central: postgres.Sql;
  let existedBefore = false;
  let systemDbsToRestore: string[] = [];

  const loginRow = async () =>
    (
      await admin<{ rolcanlogin: boolean; has_password: boolean }[]>`
        SELECT rolcanlogin, rolpassword IS NOT NULL AS has_password FROM pg_authid WHERE rolname = ${LOGIN}
      `
    )[0];

  beforeAll(async () => {
    admin = openSuper('postgres');
    for (const db of [CENTRAL, FAMILY]) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    existedBefore = (await loginRow()) !== undefined;
    const open = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN ${admin([...SYSTEM_DATABASES])} AND has_database_privilege('public', datname, 'CONNECT')
    `;
    systemDbsToRestore = open.map((r) => r.datname);
    await restrictSystemDatabases(admin);
    await admin.unsafe(`CREATE DATABASE ${FAMILY}`);
  });

  afterAll(async () => {
    await central?.end({ timeout: 5 }).catch(() => {});
    if (!admin) return;
    for (const db of [CENTRAL, FAMILY]) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
    }
    if (!existedBefore) await admin.unsafe(`DROP ROLE IF EXISTS ${LOGIN}`).catch(() => {});
    for (const db of systemDbsToRestore) {
      await admin.unsafe(`GRANT CONNECT, TEMPORARY ON DATABASE "${db}" TO PUBLIC`).catch(() => {});
    }
    await admin.end({ timeout: 5 }).catch(() => {});
  });

  it('sem FINAH_ADMIN_DB_PASSWORD o login não é criado', async () => {
    if (existedBefore) return; // o cluster de quem roda já usa o painel: não dá para provar sem apagar o papel dele
    await deploy();
    expect(await loginRow()).toBeUndefined();
  });

  it('com a senha, entra já como finah_admin; repetir o deploy não muda nada', async () => {
    await deploy(LOGIN_PASS);
    const before = await admin`SELECT * FROM pg_authid WHERE rolname = ${LOGIN}`;
    await deploy(LOGIN_PASS);
    expect(await admin`SELECT * FROM pg_authid WHERE rolname = ${LOGIN}`).toEqual(before);
    central = openSuper(CENTRAL);

    await asPanel(async (sql) => {
      const [who] = await sql`
        SELECT current_user::text AS cur, session_user::text AS ses, current_setting('statement_timeout') AS t
      `;
      expect(who).toEqual({ cur: ROLES.admin, ses: LOGIN, t: '15s' });
      expect(await hasAdminIdentity(sql)).toBe(true);
      // A conferência da partida roda como o próprio painel, sem privilégio nenhum a mais.
      expect(await adminLoginProblems(sql)).toEqual([]);
      expect(await sql`SELECT id FROM households`).toEqual([]);
    });
    expect(startPanel()).toContain('required-server-files.json');
  });

  it('o login em si não lê tabela nenhuma', async () => {
    const read = (sql: postgres.Sql | postgres.ReservedSql) => sql`SELECT id FROM public.households`;
    for (const change of ['SET ROLE NONE', `SET ROLE ${LOGIN}`]) {
      const code = await errorCode(() =>
        asPanel(async (sql) => {
          await sql.unsafe(change);
          await read(sql);
        }),
      );
      expect(code, change).toBe('42501');
    }
    expect(await errorCode(() => asPanel(read, { options: '-c role=none' }))).toBe('42501');
    const direct = await central`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'drizzle') AND c.relkind = 'r'
         AND has_table_privilege(${LOGIN}, c.oid, 'SELECT, INSERT, UPDATE, DELETE')
    `;
    expect(direct).toEqual([]);
  });

  it('só entra no central: banco de Família, postgres e template1 recusam', async () => {
    const rows = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database
       WHERE datname IN (${CENTRAL}, ${FAMILY}, 'postgres', 'template1')
         AND has_database_privilege(${LOGIN}, datname, 'CONNECT')
    `;
    expect(rows.map((r) => r.datname)).toEqual([CENTRAL]);
    for (const db of [FAMILY, 'postgres', 'template1']) {
      expect(await errorCode(() => asPanel((sql) => sql`SELECT 1`, { db })), db).toBe('42501');
    }
  });

  it('a trava do pedido de exclusão reconhece o painel e segue barrando o app', async () => {
    const [hh] = await central<{ id: string }[]>`
      INSERT INTO households (db_name, status) VALUES (${FAMILY}, 'active') RETURNING id
    `;
    const [req] = await central<{ id: string }[]>`
      INSERT INTO deletion_requests (kind, household_id, execute_after)
      VALUES ('household', ${hh!.id}, now() + interval '30 days') RETURNING id
    `;
    const approve = (sql: postgres.Sql) =>
      sql`UPDATE deletion_requests SET status = 'approved' WHERE id = ${req!.id} RETURNING status`;

    const app = postgres(urlFor(CENTRAL, ROLES.app, PASSWORDS.appPassword), { max: 1, onnotice: () => {} });
    try {
      expect(await errorCode(() => approve(app))).toBe('42501');
    } finally {
      await app.end({ timeout: 5 });
    }
    expect(await asPanel(approve)).toEqual([{ status: 'approved' }]);
  });

  // Cada mudança é feita à mão, como num engano. `fixedByDeploy`: o próximo deploy conserta sozinho; nos outros casos
  // ele para (ninguém sabe por que a permissão foi dada).
  it.each([
    {
      name: 'sem a troca de papel',
      change: (): string => `ALTER ROLE ${LOGIN} IN DATABASE ${CENTRAL} RESET role`,
      problem: 'configuração do login',
      start: `a conexão não entrou como ${ROLES.admin}`,
      fixedByDeploy: true,
    },
    {
      name: 'set_option = f',
      change: (): string => `GRANT ${ROLES.admin} TO ${LOGIN} WITH SET FALSE`,
      problem: 'participação em papéis',
      start: `a conexão não entrou como ${ROLES.admin}`,
      fixedByDeploy: true,
    },
    {
      name: 'rolinherit = true',
      change: (): string => `ALTER ROLE ${LOGIN} INHERIT`,
      problem: 'atributo rolinherit',
      fixedByDeploy: true,
    },
    {
      name: 'permissão em tabela',
      change: (): string => `GRANT SELECT ON households TO ${LOGIN}`,
      problem: 'acesso a households',
      fixedByDeploy: true,
    },
    {
      name: 'permissão em uma coluna',
      change: (): string => `GRANT SELECT (email) ON accounts TO ${LOGIN}`,
      problem: 'acesso a accounts',
      fixedByDeploy: true,
    },
    {
      name: 'entrada no banco de uma Família',
      change: (): string => `GRANT CONNECT ON DATABASE ${FAMILY} TO ${LOGIN}`,
      problem: 'permissão direta',
      fixedByDeploy: true,
    },
    {
      name: 'participação extra',
      change: (): string => `GRANT pg_monitor TO ${LOGIN}`,
      problem: 'participação em papéis',
      undo: (): string => `REVOKE pg_monitor FROM ${LOGIN}`,
    },
    {
      name: 'função com os poderes do dono aberta a todos',
      change: (): string =>
        `CREATE FUNCTION public.aberta() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'; GRANT EXECUTE ON FUNCTION public.aberta() TO PUBLIC`,
      problem: 'acesso a aberta()',
      fixedByDeploy: true,
      undo: (): string => `DROP FUNCTION IF EXISTS public.aberta()`,
    },
  ])('login fora do esperado: $name', async ({ change, problem, start, fixedByDeploy, undo }) => {
    try {
      await central.unsafe(change());
      expect((await adminLoginProblems(central)).join('; ')).toContain(problem);
      expect(startPanel()).toContain(`partida recusada: ${start ?? `${LOGIN} fora do esperado: `}`);
      if (fixedByDeploy) await deploy(LOGIN_PASS);
      else await expect(deploy(LOGIN_PASS)).rejects.toThrow(problem);
    } finally {
      if (undo) await central.unsafe(undo());
    }
    expect(await adminLoginProblems(central)).toEqual([]);
  });

  it('tirar a senha do ambiente corta a entrada no próximo deploy', async () => {
    await deploy();
    expect(await loginRow()).toEqual({ rolcanlogin: false, has_password: false });
    expect(await errorCode(() => asPanel((sql) => sql`SELECT 1`))).toMatch(/^28/);
  });
});
