/**
 * Banco central `finah_central` (EDU-80, Famílias F1-1): criação e permissões da condição C1 da Cibersecurity.
 *
 * Ordem no deploy (igual à do banco da Família): papéis (`roles.mjs`) → `restrictSystemDatabases` →
 * `ensureCentralDatabase` → `applyCentralGrants` → migrações de `drizzle-central/` como `finah_provisioner` →
 * `applyCentralGrants({ requireAllTables: true })` (as tabelas que acabaram de nascer recebem os GRANTs).
 *
 * Diferente do banco da Família, aqui não há privilégio padrão para o app: cada tabela nova do central fica
 * fechada até entrar em `CENTRAL_GRANTS`, com revisão.
 */
import type postgres from 'postgres';
import {
  type CatalogAuditSpec,
  CENTRAL_ALLOWED_SCHEMAS,
  CENTRAL_ALLOWED_TRIGGERS,
  CENTRAL_DEFAULT_ACL_GRANTS,
  CENTRAL_OPTIONAL_TRIGGERS,
  columnGrantKey,
  DEFAULT_ALLOWED_EXTENSIONS,
  type ExpectedTrigger,
  tableGrantKey,
  verifyDatabaseCatalog,
} from './catalog-audit';
import { quoteIdent, ROLES, transferSchemaObjectsOwner, type SqlExecutor } from './roles';

export const CENTRAL_DB = 'finah_central';

const DB_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** Bancos do próprio Postgres: ficam fora de `createRestrictedDatabase` (ver `restrictSystemDatabases`). */
export const SYSTEM_DATABASES = ['postgres', 'template1'] as const;
const RESERVED_DB_NAMES = new Set<string>([...SYSTEM_DATABASES, 'template0']);

export function assertDatabaseName(name: string): string {
  if (!DB_NAME_RE.test(name) || RESERVED_DB_NAMES.has(name)) {
    throw new Error('Nome de banco inválido.');
  }
  return name;
}

/** Banco aceito para uma Família: formato do central, sem banco do sistema nem o próprio central (C3). */
export function isHouseholdDatabaseName(name: unknown): name is string {
  if (typeof name !== 'string' || name === CENTRAL_DB) return false;
  try {
    assertDatabaseName(name);
    return true;
  } catch {
    return false;
  }
}

/** Parâmetros de query aceitos numa URL de conexão Postgres (transporte apenas). */
const ALLOWED_DB_QUERY_PARAMS = new Set(['sslmode', 'connect_timeout']);
/** Parâmetros de query que podem sobrescrever banco, credencial, destino ou sessão no driver (postgres.js). */
const FORBIDDEN_DB_QUERY_PARAMS = new Set([
  'database',
  'dbname',
  'db',
  'user',
  'username',
  'password',
  'pass',
  'host',
  'hostname',
  'port',
  'options',
  'role',
  'search_path',
]);

/**
 * Monta e valida uma URL de conexão Postgres:
 * - aceita só `postgres:` / `postgresql:`;
 * - recusa query params que podem sobrescrever path, credencial, host ou opções de sessão (`?dbname`, `?user`,
 *   `?password`, `?options`, etc. — postgres 4.3.0 #1389);
 * - remove qualquer outro parâmetro fora da lista segura (`sslmode`, `connect_timeout`) e o `#hash`;
 * - quando `dbName` é informado, troca só o caminho (`url.pathname = '/' + dbName`).
 */
export function sanitizeDatabaseUrl(rawUrl: string, dbName?: string): string {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error('URL de banco inválida.');
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    throw new Error('Protocolo de URL de banco inválido.');
  }
  const kept = new URLSearchParams();
  for (const [k, v] of u.searchParams.entries()) {
    const lower = k.toLowerCase();
    if (FORBIDDEN_DB_QUERY_PARAMS.has(lower)) {
      throw new Error('Parâmetro de conexão não permitido na URL do banco.');
    }
    if (ALLOWED_DB_QUERY_PARAMS.has(lower)) {
      kept.set(lower, v);
    }
  }
  u.search = kept.toString();
  u.hash = '';
  if (dbName !== undefined) {
    u.pathname = `/${assertDatabaseName(dbName)}`;
  }
  return u.toString();
}

/**
 * Cria um banco a partir do `template0` e tira o CONNECT de PUBLIC logo em seguida (C3). Vale para o central e
 * para todo banco novo (Família, restauração e ensaio). Se o banco já existe, só reaplica o REVOKE.
 * `CREATE DATABASE` não roda dentro de transação, por isso são dois comandos na mesma conexão.
 */
export async function createRestrictedDatabase(
  sql: SqlExecutor,
  name: string,
): Promise<{ created: boolean }> {
  const ident = quoteIdent(assertDatabaseName(name));
  const rows = await sql.unsafe<{ exists: boolean }[]>(
    'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
    [name],
  );
  const created = !rows[0]?.exists;
  if (created) {
    await sql.unsafe(`CREATE DATABASE ${ident} TEMPLATE template0`);
  }
  await sql.unsafe(`REVOKE ALL ON DATABASE ${ident} FROM PUBLIC`);
  return { created };
}

export function ensureCentralDatabase(sql: SqlExecutor, name: string = CENTRAL_DB) {
  return createRestrictedDatabase(sql, name);
}

/**
 * Tira o CONNECT e o TEMPORARY de PUBLIC nos bancos do próprio Postgres (`postgres` e `template1`), para que
 * nenhum papel do Finah entre neles. O superusuário (migrate e backup) continua entrando. O `template0` já não
 * aceita conexão. Idempotente; roda com superusuário, de qualquer banco do cluster.
 */
export async function restrictSystemDatabases(sql: SqlExecutor): Promise<void> {
  for (const name of SYSTEM_DATABASES) {
    await sql.unsafe(`REVOKE CONNECT, TEMPORARY ON DATABASE ${quoteIdent(name)} FROM PUBLIC`);
  }
}

type Privilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

export interface CentralGrant {
  table: string;
  role: string;
  privilege: Privilege;
  /** Sem colunas = a tabela inteira. */
  columns?: readonly string[];
}

/** Colunas de login que o app atualiza. `status` fica só com o painel (`finah_admin`), EDU-134. */
const ACCOUNT_LOGIN_UPDATE = [
  'name',
  'password_hash',
  'totp_secret',
  'totp_pending_secret',
  'totp_enabled_at',
  'totp_last_step',
  'recovery_code_hashes',
  'pending_recovery_code_hashes',
  'session_version',
  'last_seen_at',
  'updated_at',
] as const;

/** Colunas de `accounts` sem segredo (o painel nunca vê hash de senha, 2FA nem códigos). */
const ACCOUNT_PUBLIC_COLUMNS = [
  'id',
  'email',
  'name',
  'status',
  'totp_enabled_at', // só a data
  'created_at',
  'last_seen_at',
] as const;

/** `invites` sem o hash do token. */
const INVITE_PUBLIC_COLUMNS = [
  'id',
  'kind',
  'household_id',
  'created_by_account_id',
  'created_by_admin_id',
  'expires_at',
  'used_at',
  'used_by_account_id',
  'revoked_at',
  'signup_deleted_at',
  'created_at',
] as const;

const ADMIN_LOGIN_UPDATE = [
  'password_hash',
  'totp_secret',
  'totp_pending_secret',
  'totp_enabled_at',
  'totp_last_step',
  'recovery_code_hashes',
  'session_version',
  'updated_at',
] as const;

const app = ROLES.app;
const admin = ROLES.admin;

/**
 * Lista fechada de privilégios no central (condição C1). Tudo o que não está aqui fica sem acesso:
 * - `finah_app` não toca em `admin_users` nem `admin_audit`, e só lê `households` (não troca o `db_name`);
 * - `finah_app` não apaga conta nem vínculo: sair da Família é `left_at`, e o vínculo só some junto com a conta, pela FK;
 * - `finah_admin` só faz INSERT em `admin_audit` (sem SELECT, UPDATE nem DELETE) e não lê segredos de `accounts`.
 */
export const CENTRAL_GRANTS: readonly CentralGrant[] = [
  { table: 'accounts', role: app, privilege: 'SELECT' },
  { table: 'accounts', role: app, privilege: 'INSERT' },
  { table: 'accounts', role: app, privilege: 'UPDATE', columns: ACCOUNT_LOGIN_UPDATE },
  // Só de acréscimo (sem id/created_at e sem UPDATE/DELETE); finah_admin e PUBLIC sem acesso nesta fase (EDU-82).
  { table: 'account_audit', role: app, privilege: 'SELECT' },
  {
    table: 'account_audit',
    role: app,
    privilege: 'INSERT',
    columns: ['account_id', 'action', 'after'],
  },
  { table: 'households', role: app, privilege: 'SELECT' },
  { table: 'central_meta', role: app, privilege: 'SELECT' },
  { table: 'memberships', role: app, privilege: 'SELECT' },
  { table: 'memberships', role: app, privilege: 'INSERT' },
  { table: 'memberships', role: app, privilege: 'UPDATE', columns: ['left_at'] },
  { table: 'invites', role: app, privilege: 'SELECT' },
  { table: 'invites', role: app, privilege: 'INSERT' },
  {
    table: 'invites',
    role: app,
    privilege: 'UPDATE',
    columns: ['used_at', 'used_by_account_id', 'revoked_at'],
  },
  // Só de acréscimo, sem escolher a hora. O gatilho `provision_retries_guard` confere quem pede.
  { table: 'provision_retries', role: app, privilege: 'SELECT' },
  {
    table: 'provision_retries',
    role: app,
    privilege: 'INSERT',
    columns: ['household_id', 'requested_by_account_id'],
  },
  { table: 'deletion_requests', role: app, privilege: 'SELECT' },
  // Pedido nasce `pending` (default): o app não grava status, datas de conclusão nem prova. O trigger
  // `deletion_requests_guard` só deixa o app ir de pending a cancelled; aprovar e concluir é do painel e do job.
  {
    table: 'deletion_requests',
    role: app,
    privilege: 'INSERT',
    columns: ['kind', 'household_id', 'requested_by_account_id', 'execute_after'],
  },
  { table: 'deletion_requests', role: app, privilege: 'UPDATE', columns: ['status'] },

  { table: 'accounts', role: admin, privilege: 'SELECT', columns: ACCOUNT_PUBLIC_COLUMNS },
  { table: 'accounts', role: admin, privilege: 'UPDATE', columns: ['status'] },
  { table: 'households', role: admin, privilege: 'SELECT' },
  { table: 'memberships', role: admin, privilege: 'SELECT' },
  { table: 'invites', role: admin, privilege: 'SELECT', columns: INVITE_PUBLIC_COLUMNS },
  { table: 'invites', role: admin, privilege: 'INSERT' },
  { table: 'invites', role: admin, privilege: 'UPDATE', columns: ['revoked_at'] },
  { table: 'provision_retries', role: admin, privilege: 'SELECT' },
  {
    table: 'provision_retries',
    role: admin,
    privilege: 'INSERT',
    columns: ['household_id', 'requested_by_admin_id'],
  },
  { table: 'deletion_requests', role: admin, privilege: 'SELECT' },
  { table: 'deletion_requests', role: admin, privilege: 'UPDATE', columns: ['status'] },
  { table: 'admin_users', role: admin, privilege: 'SELECT' },
  { table: 'admin_users', role: admin, privilege: 'UPDATE', columns: ADMIN_LOGIN_UPDATE },
  // Sem `id` nem `created_at`: a hora do registro é sempre a do banco.
  {
    table: 'admin_audit',
    role: admin,
    privilege: 'INSERT',
    columns: ['admin_user_id', 'action', 'household_id', 'target_account_id', 'detail'],
  },
];

export function grantStatement(g: CentralGrant): string {
  const cols = g.columns ? ` (${g.columns.map(quoteIdent).join(', ')})` : '';
  return `GRANT ${g.privilege}${cols} ON TABLE "public".${quoteIdent(g.table)} TO ${quoteIdent(g.role)}`;
}

export interface ApplyCentralGrantsOptions {
  /**
   * Depois das migrações (2ª passada no deploy): falha se uma tabela de `CENTRAL_GRANTS` não existir, em vez de
   * pular em silêncio. Na 1ª passada, antes da 1ª migração, as tabelas ainda não existem.
   */
  requireAllTables?: boolean;
  /** Lista a aplicar. Padrão: `CENTRAL_GRANTS` (os testes simulam a lista de uma release futura). */
  grants?: readonly CentralGrant[];
  /** Funções `SECURITY DEFINER` revisadas aceitas no central. Padrão: vazio. */
  securityDefinerFunctions?: ReadonlySet<string>;
  /** Extensões permitidas no central. Padrão: `DEFAULT_ALLOWED_EXTENSIONS`. */
  allowedExtensions?: ReadonlySet<string>;
  /** Gatilhos não-internos permitidos no central. Padrão: `CENTRAL_ALLOWED_TRIGGERS`. */
  allowedTriggers?: ReadonlyMap<string, ExpectedTrigger>;
  /**
   * Confere o catálogo inteiro depois de aplicar (padrão: sim). O passo `prepare`, antes das migrações, só zera e
   * reaplica: o banco ainda é o da versão anterior, e a conferência completa fica com o `grants`.
   */
  verifyCatalog?: boolean;
}

export const CENTRAL_SECURITY_DEFINER_FUNCTIONS: ReadonlySet<string> = new Set<string>();

/** Monta a especificação esperada do catálogo do central a partir das tabelas/colunas presentes e da lista `grants`. */
export function buildCentralCatalogSpec(
  columnsOf: ReadonlyMap<string, ReadonlySet<string>>,
  options: Pick<
    ApplyCentralGrantsOptions,
    'grants' | 'securityDefinerFunctions' | 'allowedExtensions' | 'allowedTriggers'
  > = {},
): CatalogAuditSpec {
  const grants = options.grants ?? CENTRAL_GRANTS;
  const expectedTableAndColumnGrants = new Set<string>();
  for (const grant of grants) {
    const cols = columnsOf.get(grant.table);
    if (!cols) continue;
    if (!grant.columns) {
      expectedTableAndColumnGrants.add(tableGrantKey('public', grant.table, grant.role, grant.privilege));
    } else {
      for (const col of grant.columns) {
        if (cols.has(col)) {
          expectedTableAndColumnGrants.add(
            columnGrantKey('public', grant.table, col, grant.role, grant.privilege),
          );
        }
      }
    }
  }
  return {
    allowedSchemas: CENTRAL_ALLOWED_SCHEMAS,
    schemaOwners: {
      public: ROLES.provisioner,
      drizzle: ROLES.provisioner,
      // Fila do worker (EDU-85): aceita quando existe, nunca exigida na conferência. Só o dono tem acesso.
      pgboss: ROLES.app,
    },
    largeObjectOwner: ROLES.provisioner,
    databaseGrants: {
      [ROLES.app]: ['CONNECT'],
      [ROLES.admin]: ['CONNECT'],
      [ROLES.provisioner]: ['CONNECT', 'CREATE'],
    },
    schemaGrants: {
      public: {
        [ROLES.app]: ['USAGE'],
        [ROLES.admin]: ['USAGE'],
      },
      drizzle: {},
      pgboss: {},
    },
    expectedTableAndColumnGrants,
    sequenceGrantsBySchema: {
      public: {},
      drizzle: {},
      pgboss: {},
    },
    securityDefinerFunctions: options.securityDefinerFunctions ?? CENTRAL_SECURITY_DEFINER_FUNCTIONS,
    allowedExtensions: options.allowedExtensions ?? DEFAULT_ALLOWED_EXTENSIONS,
    allowedTriggers: options.allowedTriggers ?? CENTRAL_ALLOWED_TRIGGERS,
    optionalTriggers: CENTRAL_OPTIONAL_TRIGGERS,
    allowedDefaultAclGrants: CENTRAL_DEFAULT_ACL_GRANTS,
  };
}

/** Aplica de forma idempotente donos e privilégios do central. Conexão de superusuário no próprio banco central. */
export async function applyCentralGrants(
  sql: postgres.Sql,
  options: ApplyCentralGrantsOptions = {},
): Promise<void> {
  // 1) Zera e reaplica a lista fechada e faz commit: o passo só aperta, então gravar antes da conferência é seguro
  //    e garante que uma conferência reprovada não devolva o que ele zerou.
  const { columnsOf, missing } = await sql.begin(async (tx) => {
    const [ctx] = await tx.unsafe<{ is_superuser: boolean; db_name: string }[]>(
      `SELECT current_setting('is_superuser') = 'on' AS is_superuser, current_database() AS db_name`,
    );
    if (!ctx?.is_superuser) {
      throw new Error('Conexão precisa ser superusuário.');
    }

    const dbIdent = quoteIdent(ctx.db_name);
    const appIdent = quoteIdent(ROLES.app);
    const provIdent = quoteIdent(ROLES.provisioner);
    const adminIdent = quoteIdent(ROLES.admin);
    const everyone = `PUBLIC, ${appIdent}, ${adminIdent}`;

    // CONNECT: app, provisioner e painel. PUBLIC nunca.
    await tx.unsafe(
      `REVOKE ALL ON DATABASE ${dbIdent} FROM PUBLIC, ${appIdent}, ${provIdent}, ${adminIdent}`,
    );
    await tx.unsafe(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${appIdent}, ${adminIdent}`);
    await tx.unsafe(`GRANT CONNECT, CREATE ON DATABASE ${dbIdent} TO ${provIdent}`);

    // Donos: `finah_provisioner` em public e drizzle (só ele faz DDL).
    await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS "drizzle" AUTHORIZATION ${provIdent}`);
    await tx.unsafe(`ALTER SCHEMA "public" OWNER TO ${provIdent}`);
    await tx.unsafe(`ALTER SCHEMA "drizzle" OWNER TO ${provIdent}`);
    await transferSchemaObjectsOwner(tx, 'public', ROLES.provisioner);
    await transferSchemaObjectsOwner(tx, 'drizzle', ROLES.provisioner);

    // Zera tudo e reaplica só a lista fechada. REVOKE na tabela também tira os privilégios de coluna.
    await tx.unsafe(`REVOKE ALL ON SCHEMA "public" FROM ${everyone}`);
    await tx.unsafe(`GRANT USAGE ON SCHEMA "public" TO ${appIdent}, ${adminIdent}`);
    await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM ${everyone}`);
    await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "public" FROM ${everyone}`);
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "public" FROM ${everyone}`);
    await tx.unsafe(`REVOKE ALL ON SCHEMA "drizzle" FROM ${everyone}`);
    await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "drizzle" FROM ${everyone}`);
    await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "drizzle" FROM ${everyone}`);
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "drizzle" FROM ${everyone}`);

    // Tabela nova do provisioner nasce fechada (sem DML padrão para app ou painel).
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" REVOKE ALL ON TABLES FROM ${everyone}`,
    );
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM ${everyone}`,
    );
    // Função nova também nasce fechada. O EXECUTE de PUBLIC é um padrão global: só sai sem `IN SCHEMA`.
    // Trigger não precisa de EXECUTE de quem grava (o Postgres confere só ao criar o trigger).
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} REVOKE ALL ON FUNCTIONS FROM ${everyone}`,
    );

    // Fila do worker (pg-boss, EDU-85): schema `pgboss` com `finah_app` como dono, criado aqui porque o app não tem
    // CREATE no banco (o PgBoss sobe com `createSchema: false`). Painel, provisioner e PUBLIC ficam de fora,
    // inclusive do que o pg-boss criar depois.
    const others = `PUBLIC, ${adminIdent}, ${provIdent}`;
    await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS "pgboss" AUTHORIZATION ${appIdent}`);
    await tx.unsafe(`ALTER SCHEMA "pgboss" OWNER TO ${appIdent}`);
    await transferSchemaObjectsOwner(tx, 'pgboss', ROLES.app);
    await tx.unsafe(`REVOKE ALL ON SCHEMA "pgboss" FROM ${others}`);
    await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "pgboss" FROM ${others}`);
    await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "pgboss" FROM ${others}`);
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "pgboss" FROM ${others}`);
    for (const kind of ['TABLES', 'SEQUENCES', 'ROUTINES', 'TYPES']) {
      await tx.unsafe(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${appIdent} IN SCHEMA "pgboss" REVOKE ALL ON ${kind} FROM ${others}`,
      );
    }
    // O EXECUTE de PUBLIC em função nova é padrão global: só sai sem `IN SCHEMA`.
    await tx.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE ${appIdent} REVOKE ALL ON FUNCTIONS FROM ${others}`);

    // A 1ª passada roda antes das migrações: tabela ou coluna que a release nova cria ainda não existe. Ela concede
    // só o que já existe (nunca mais que a lista); a 2ª, depois das migrações, exige tudo.
    const grants = options.grants ?? CENTRAL_GRANTS;
    const existing = await tx.unsafe<{ relname: string; attname: string | null }[]>(
      `SELECT c.relname, a.attname
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
    );
    const columnsOf = new Map<string, Set<string>>();
    for (const r of existing) {
      const cols = columnsOf.get(r.relname) ?? new Set<string>();
      if (r.attname !== null) cols.add(r.attname);
      columnsOf.set(r.relname, cols);
    }
    const missing = new Set<string>();
    for (const g of grants) {
      const cols = columnsOf.get(g.table);
      if (!cols) missing.add(g.table);
      else for (const c of g.columns ?? []) if (!cols.has(c)) missing.add(`${g.table}.${c}`);
    }
    for (const grant of grants) {
      const cols = columnsOf.get(grant.table);
      if (!cols) continue;
      if (!grant.columns) {
        await tx.unsafe(grantStatement(grant));
        continue;
      }
      const present = grant.columns.filter((c) => cols.has(c));
      if (present.length > 0) {
        await tx.unsafe(grantStatement({ ...grant, columns: present }));
      }
    }
    return { columnsOf, missing };
  });

  // 2) Conferência fechada em transação própria, só de leitura.
  if (options.requireAllTables && missing.size > 0) {
    throw new Error(`Tabelas ou colunas do central ausentes: ${[...missing].sort().join(', ')}.`);
  }
  if (options.verifyCatalog === false) return;
  await sql.begin('read only', async (tx) => {
    await verifyDatabaseCatalog(tx, buildCentralCatalogSpec(columnsOf, options));
  });
}
