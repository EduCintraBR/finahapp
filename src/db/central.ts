/**
 * Banco central `finah_central` (EDU-80, Famílias F1-1): criação e permissões da condição C1 da Cibersecurity.
 *
 * Ordem no deploy (igual à do banco da Família): papéis (`roles.mjs`) → `ensureCentralDatabase` →
 * `applyCentralGrants` → migrações de `drizzle-central/` como `finah_provisioner` → `applyCentralGrants` de novo
 * (as tabelas que acabaram de nascer recebem os GRANTs).
 *
 * Diferente do banco da Família, aqui não há privilégio padrão para o app: cada tabela nova do central fica
 * fechada até entrar em `CENTRAL_GRANTS`, com revisão.
 */
import type postgres from 'postgres';
import { quoteIdent, ROLES, transferSchemaObjectsOwner, type SqlExecutor } from './roles';

export const CENTRAL_DB = 'finah_central';

const DB_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;

export function assertDatabaseName(name: string): string {
  if (!DB_NAME_RE.test(name)) {
    throw new Error('Nome de banco inválido.');
  }
  return name;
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

type Privilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

export interface CentralGrant {
  table: string;
  role: string;
  privilege: Privilege;
  /** Sem colunas = a tabela inteira. */
  columns?: readonly string[];
}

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
  'status',
  'last_seen_at',
  'updated_at',
] as const;

/** Colunas de `accounts` sem segredo (o painel nunca vê hash de senha, 2FA nem códigos). */
const ACCOUNT_PUBLIC_COLUMNS = ['id', 'email', 'name', 'status', 'created_at', 'last_seen_at'] as const;

/** `invites` sem o hash do token. */
const INVITE_PUBLIC_COLUMNS = [
  'id',
  'kind',
  'household_id',
  'created_by_account_id',
  'created_by_admin_id',
  'expires_at',
  'used_at',
  'revoked_at',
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
 * - `finah_admin` só faz INSERT em `admin_audit` (sem SELECT, UPDATE nem DELETE) e não lê segredos de `accounts`.
 */
export const CENTRAL_GRANTS: readonly CentralGrant[] = [
  { table: 'accounts', role: app, privilege: 'SELECT' },
  { table: 'accounts', role: app, privilege: 'INSERT' },
  { table: 'accounts', role: app, privilege: 'UPDATE', columns: ACCOUNT_LOGIN_UPDATE },
  { table: 'accounts', role: app, privilege: 'DELETE' },
  { table: 'households', role: app, privilege: 'SELECT' },
  { table: 'memberships', role: app, privilege: 'SELECT' },
  { table: 'memberships', role: app, privilege: 'INSERT' },
  { table: 'memberships', role: app, privilege: 'UPDATE', columns: ['left_at'] },
  { table: 'memberships', role: app, privilege: 'DELETE' },
  { table: 'invites', role: app, privilege: 'SELECT' },
  { table: 'invites', role: app, privilege: 'INSERT' },
  { table: 'invites', role: app, privilege: 'UPDATE', columns: ['used_at', 'revoked_at'] },
  { table: 'deletion_requests', role: app, privilege: 'SELECT' },
  { table: 'deletion_requests', role: app, privilege: 'INSERT' },
  { table: 'deletion_requests', role: app, privilege: 'UPDATE', columns: ['status', 'done_at', 'proof'] },

  { table: 'accounts', role: admin, privilege: 'SELECT', columns: ACCOUNT_PUBLIC_COLUMNS },
  { table: 'accounts', role: admin, privilege: 'UPDATE', columns: ['status'] },
  { table: 'households', role: admin, privilege: 'SELECT' },
  { table: 'memberships', role: admin, privilege: 'SELECT' },
  { table: 'invites', role: admin, privilege: 'SELECT', columns: INVITE_PUBLIC_COLUMNS },
  { table: 'invites', role: admin, privilege: 'INSERT' },
  { table: 'invites', role: admin, privilege: 'UPDATE', columns: ['revoked_at'] },
  { table: 'deletion_requests', role: admin, privilege: 'SELECT' },
  { table: 'deletion_requests', role: admin, privilege: 'UPDATE', columns: ['status'] },
  { table: 'admin_users', role: admin, privilege: 'SELECT' },
  { table: 'admin_users', role: admin, privilege: 'UPDATE', columns: ADMIN_LOGIN_UPDATE },
  { table: 'admin_audit', role: admin, privilege: 'INSERT' },
];

export function grantStatement(g: CentralGrant): string {
  const cols = g.columns ? ` (${g.columns.map(quoteIdent).join(', ')})` : '';
  return `GRANT ${g.privilege}${cols} ON TABLE "public".${quoteIdent(g.table)} TO ${quoteIdent(g.role)}`;
}

/** Aplica de forma idempotente donos e privilégios do central. Conexão de superusuário no próprio banco central. */
export async function applyCentralGrants(sql: postgres.Sql): Promise<void> {
  await sql.begin(async (tx) => {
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
    await tx.unsafe(`REVOKE ALL ON SCHEMA "drizzle" FROM ${everyone}`);
    await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "drizzle" FROM ${everyone}`);
    await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "drizzle" FROM ${everyone}`);

    // Tabela nova do provisioner nasce fechada (sem DML padrão para app ou painel).
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" REVOKE ALL ON TABLES FROM ${everyone}`,
    );
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM ${everyone}`,
    );

    // Antes da 1ª migração as tabelas ainda não existem: os GRANTs entram na 2ª passada.
    const existing = await tx.unsafe<{ relname: string }[]>(
      `SELECT c.relname
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
    );
    const tables = new Set(existing.map((r) => r.relname));
    for (const grant of CENTRAL_GRANTS) {
      if (tables.has(grant.table)) {
        await tx.unsafe(grantStatement(grant));
      }
    }
  });
}
