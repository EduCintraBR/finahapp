/**
 * Migrate em N bancos (EDU-86a, Famílias F1-7a): aplica `drizzle/` no banco de cada Família, uma de cada vez,
 * reaplica os privilégios mínimos, confere o catálogo fechado e grava a versão aplicada em
 * `households.schema_version` no central.
 *
 * Docker: últimos dois passos do serviço one-shot `migrate`, cada um em subshell com só a credencial que precisa:
 *
 *   node dist/households.mjs migrate   finah_provisioner (nunca superusuário): aplica `drizzle/` em cada Família
 *   node dist/households.mjs grants    superusuário: reaplica donos/GRANTs, confere fechado e grava `schema_version`
 *
 * `DATABASE_URL` aponta para qualquer banco do cluster; o script troca só o nome do banco com a API `URL`.
 *
 * Uma Família que falha não para as outras. Ela fica com a versão antiga e o app mostra "Em manutenção" só para
 * ela (`householdNeedsMaintenance`, ligado na EDU-86b). Cada Família migra numa transação só, então uma falha volta
 * o esquema inteiro. No fim, se alguma falhou, o processo sai com 1 e a publicação para.
 *
 * Entram só as Famílias `active` e `blocked` (contrato da fase 1, seção 8). `provisioning` é do job do provisioner
 * (EDU-87); `deleting` e `deleted` ficam de fora.
 */
import { getTableName, isTable } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import {
  applySqlMigrations,
  hasAppliedMigrationWhen,
  MigrationStepError,
  readExpectedMigration,
} from './apply-migrations';
import {
  type CatalogAuditSpec,
  DEFAULT_ALLOWED_EXTENSIONS,
  HOUSEHOLD_ALLOWED_SCHEMAS,
  HOUSEHOLD_ALLOWED_TRIGGERS,
  type ExpectedTrigger,
  HOUSEHOLD_DEFAULT_ACL_GRANTS,
  normalizeFunctionSignature,
  tableGrantKey,
  verifyDatabaseCatalog,
} from './catalog-audit';
import { assertDatabaseName, CENTRAL_DB } from './central';
import { centralDatabaseUrl } from './central-setup';
import { quoteIdent, ROLES, sanitizeErrorMessage, transferSchemaObjectsOwner } from './roles';
import * as householdSchema from './schema';
import { readSchemaVersion } from './schema-version';

export { MigrationStepError };

export const HOUSEHOLD_STEPS = ['migrate', 'grants'] as const;
export type HouseholdStep = (typeof HOUSEHOLD_STEPS)[number];

export function isHouseholdStep(value: string | undefined): value is HouseholdStep {
  return (HOUSEHOLD_STEPS as readonly string[]).includes(value ?? '');
}

export const MIGRATED_HOUSEHOLD_STATUSES = ['active', 'blocked'] as const;

/** Par de int32 fixo para `pg_try_advisory_lock` no central (evita dois migrates paralelos, E4). */
export const HOUSEHOLD_MIGRATE_LOCK_KEY = [0x66696e61, 0x686d6967] as const;

/** Todas as tabelas do esquema da Família em `src/db/schema.ts`, para conferência fechada em `grants` (E2). */
export const HOUSEHOLD_SCHEMA_TABLES: readonly string[] = Object.values(householdSchema)
  .filter((value) => isTable(value))
  .map((table) => getTableName(table))
  .sort();

/** Valida `db_name` de uma Família (E1 / C3): formato seguro e nunca bancos do sistema nem o central. */
export function assertHouseholdDatabaseName(name: string, centralDb: string = CENTRAL_DB): string {
  assertDatabaseName(name);
  if (name === CENTRAL_DB || name === centralDb) {
    throw new Error('Nome de banco inválido.');
  }
  return name;
}

export class HouseholdMigrationLockError extends Error {
  readonly code = 'LOCK_BUSY';
  constructor() {
    super('Outro migrate de Famílias já está em andamento.');
    this.name = 'HouseholdMigrationLockError';
  }
}

export interface FormattedHouseholdError {
  migration: string;
  code: string;
  message: string;
}

function readErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return undefined;
}

function readErrorCause(err: unknown): unknown {
  if (typeof err === 'object' && err !== null && 'cause' in err) {
    return (err as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Extrai nome da migração, código e mensagem segura para log (E5): nunca lê `detail`/`where`/`query`,
 * remove URLs completas `postgres(ql)://...`, senhas e segredos informados.
 */
export function formatHouseholdError(err: unknown, secrets: readonly string[] = []): FormattedHouseholdError {
  const migration = err instanceof MigrationStepError ? err.migration : '-';
  const unwrapped = err instanceof MigrationStepError ? err.cause : err;
  const cause = readErrorCause(unwrapped);
  const root =
    readErrorCode(unwrapped) !== undefined
      ? unwrapped
      : readErrorCode(cause) !== undefined
        ? cause
        : unwrapped;
  const code = readErrorCode(root) ?? 'UNKNOWN';

  // Só `message` (nunca `detail`, `hint`, `where` ou SQL). Passa por `sanitizeErrorMessage` e apaga qualquer URL.
  let message = sanitizeErrorMessage(root, secrets);
  message = message.replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED_URL]');
  message = message.replace(/\bKey\s*\([^)]*\)\s*=\s*\([^)]*\)/gi, 'Key ([REDACTED])');
  message = message.replace(/\s+/g, ' ').trim();
  return { migration, code, message };
}

export interface HouseholdTarget {
  id: string;
  dbName: string;
  schemaVersion: string | null;
}

export interface HouseholdRef {
  householdId: string;
  dbName: string;
}

export interface HouseholdMigrationFailure {
  householdId: string;
  dbName: string;
  migration: string;
  code: string;
  error: string;
}

export interface HouseholdMigrationDeps {
  /** Famílias a migrar, na ordem em que serão migradas. */
  listHouseholds(): Promise<HouseholdTarget[]>;
  /** Aplica as migrações no banco da Família. Lança se falhar. */
  migrateHousehold(household: HouseholdTarget): Promise<void>;
  /** Opcional: no fluxo real a versão é gravada no passo `grants`, depois da conferência do catálogo. */
  recordSchemaVersion?: (householdId: string, version: string) => Promise<void>;
  centralDb?: string;
  log?: (line: string) => void;
}

export interface HouseholdMigrationReport {
  version: string;
  migrated: HouseholdRef[];
  failed: HouseholdMigrationFailure[];
}

/** Uma Família por vez; um erro numa delas é anotado pelo id e o laço continua. */
export async function migrateHouseholds(
  deps: HouseholdMigrationDeps,
  version: string,
  formatError: (err: unknown, household: HouseholdTarget) => FormattedHouseholdError = (err, h) =>
    formatHouseholdError(err, [h.dbName]),
): Promise<HouseholdMigrationReport> {
  const log = deps.log ?? (() => {});
  const centralDb = deps.centralDb ?? CENTRAL_DB;
  const report: HouseholdMigrationReport = { version, migrated: [], failed: [] };

  for (const household of await deps.listHouseholds()) {
    try {
      assertHouseholdDatabaseName(household.dbName, centralDb);
      await deps.migrateHousehold(household);
      if (deps.recordSchemaVersion) {
        await deps.recordSchemaVersion(household.id, version);
      }
      report.migrated.push({ householdId: household.id, dbName: household.dbName });
      log(`[households] migrate ok household=${household.id} version=${version}.`);
    } catch (err) {
      const formatted = formatError(err, household);
      report.failed.push({
        householdId: household.id,
        dbName: household.dbName,
        migration: formatted.migration,
        code: formatted.code,
        error: formatted.message,
      });
      log(
        `[households] migrate falhou household=${household.id} migration=${formatted.migration} code=${formatted.code} (${formatted.message}).`,
      );
    }
  }
  return report;
}

/**
 * Aplica as migrações pendentes de `migrationsFolder` no mesmo formato e transação única do Drizzle
 * (`drizzle.__drizzle_migrations`, hash SHA-256, `created_at = when`), guardando o `tag` da migração se falhar (E5).
 */
export function applyHouseholdMigrations(sql: postgres.Sql, migrationsFolder: string): Promise<void> {
  return applySqlMigrations(sql, migrationsFolder);
}

async function withCentralAdvisoryLock<T>(
  central: postgres.Sql,
  fn: (conn: postgres.ReservedSql) => Promise<T>,
): Promise<T> {
  const conn = await central.reserve();
  let locked = false;
  try {
    const [row] = await conn.unsafe<{ locked: boolean }[]>(
      `SELECT pg_try_advisory_lock($1::int4, $2::int4) AS locked`,
      [HOUSEHOLD_MIGRATE_LOCK_KEY[0], HOUSEHOLD_MIGRATE_LOCK_KEY[1]],
    );
    if (!row?.locked) {
      throw new HouseholdMigrationLockError();
    }
    locked = true;
    return await fn(conn);
  } finally {
    if (locked) {
      await conn
        .unsafe(`SELECT pg_advisory_unlock($1::int4, $2::int4)`, [
          HOUSEHOLD_MIGRATE_LOCK_KEY[0],
          HOUSEHOLD_MIGRATE_LOCK_KEY[1],
        ])
        .catch(() => {});
    }
    conn.release();
  }
}

async function listHouseholdsFromCentral(conn: postgres.ReservedSql): Promise<HouseholdTarget[]> {
  const rows = await conn.unsafe<{ id: string; db_name: string; schema_version: string | null }[]>(
    `SELECT id, db_name, schema_version FROM "public"."households"
      WHERE status = ANY($1::household_status[])
      ORDER BY created_at, id`,
    [[...MIGRATED_HOUSEHOLD_STATUSES]],
  );
  return rows.map((r) => ({ id: r.id, dbName: r.db_name, schemaVersion: r.schema_version }));
}

export interface HouseholdMigrationOptions {
  centralDb?: string;
  migrationsFolder?: string;
  log?: (line: string) => void;
}

/**
 * Passo `migrate`: roda como `finah_provisioner` (nunca superusuário), segura a trava global no central
 * e aplica `drizzle/` em cada Família. `schema_version` só avança no passo `grants`, após a conferência.
 */
export async function migrateAllHouseholds(
  databaseUrl: string,
  options: HouseholdMigrationOptions = {},
): Promise<HouseholdMigrationReport> {
  const migrationsFolder = options.migrationsFolder ?? process.env.MIGRATIONS_DIR ?? 'drizzle';
  const centralDb = options.centralDb ?? CENTRAL_DB;
  const version = readSchemaVersion(migrationsFolder);
  const open = (dbName: string) =>
    postgres(centralDatabaseUrl(databaseUrl, dbName), { max: 1, onnotice: () => {} });
  const password = URL.canParse(databaseUrl) ? new URL(databaseUrl).password : '';

  const central = open(centralDb);
  try {
    return await withCentralAdvisoryLock(central, async (conn) => {
      const [ctx] = await conn.unsafe<{ is_superuser: boolean; role_name: string }[]>(
        `SELECT current_setting('is_superuser') = 'on' AS is_superuser, current_user AS role_name`,
      );
      if (ctx?.is_superuser) {
        throw new Error('Passo migrate das Famílias não pode rodar como superusuário.');
      }
      if (ctx?.role_name !== ROLES.provisioner) {
        throw new Error(`Passo migrate das Famílias precisa rodar como ${ROLES.provisioner}.`);
      }

      return await migrateHouseholds(
        {
          centralDb,
          listHouseholds: () => listHouseholdsFromCentral(conn),
          migrateHousehold: async (household) => {
            const hhConn = open(household.dbName);
            try {
              const [hhCtx] = await hhConn.unsafe<{ db_name: string; is_superuser: boolean }[]>(
                `SELECT current_database() AS db_name, current_setting('is_superuser') = 'on' AS is_superuser`,
              );
              if (hhCtx?.is_superuser) {
                throw new Error('Conexão da Família não pode ser superusuário.');
              }
              if (hhCtx?.db_name !== household.dbName) {
                throw new Error('Banco conectado difere do esperado.');
              }
              await applyHouseholdMigrations(hhConn, migrationsFolder);
            } finally {
              await hhConn.end();
            }
          },
          log: options.log,
        },
        version,
        (err, household) => formatHouseholdError(err, [password, household.dbName]),
      );
    });
  } finally {
    await central.end();
  }
}

export interface HouseholdDatabasePrivilegesOptions {
  /** Exige que todas as tabelas esperadas existam em `public` (falha fechado, como `requireAllTables` do central). */
  requireAllTables?: boolean;
  /** Lista de tabelas exigidas quando `requireAllTables` é verdadeiro. Padrão: `HOUSEHOLD_SCHEMA_TABLES`. */
  expectedTables?: readonly string[];
  /** Funções `SECURITY DEFINER` aceitas, por assinatura (`schema.nome(tipos)` ou `nome(tipos)` em `public`). */
  securityDefinerFunctions?: ReadonlySet<string>;
  /** Funções em `public` com `EXECUTE` permitido a `finah_app`, por assinatura. Padrão: vazio. */
  appExecuteFunctions?: ReadonlySet<string>;
  /** Extensões permitidas. Padrão: `DEFAULT_ALLOWED_EXTENSIONS`. */
  allowedExtensions?: ReadonlySet<string>;
  /** Gatilhos não-internos permitidos. Padrão: `HOUSEHOLD_ALLOWED_TRIGGERS`. */
  allowedTriggers?: ReadonlyMap<string, ExpectedTrigger>;
  /** Confere o catálogo inteiro depois de aplicar (padrão: sim). Um passo antes das migrações passa `false`. */
  verifyCatalog?: boolean;
}

/**
 * Funções `SECURITY DEFINER` revisadas pela Cibersecurity, por assinatura (`schema.nome(tipos)`), para uma
 * sobrecarga não herdar a revisão de outra. Fora desta lista, o passo `grants` falha fechado. Hoje vazia: as
 * migrações das Famílias não criam funções.
 */
export const SECURITY_DEFINER_REVIEWED_FUNCTIONS: ReadonlySet<string> = new Set<string>();

/** Funções em `public` com `EXECUTE` permitido a `finah_app`. Hoje vazia. */
export const HOUSEHOLD_APP_EXECUTE_FUNCTIONS: ReadonlySet<string> = new Set<string>();

/** Monta a especificação esperada do catálogo de uma Família a partir das tabelas presentes em `public`. */
export function buildHouseholdCatalogSpec(
  existingPublicTables: ReadonlySet<string>,
  options: Pick<
    HouseholdDatabasePrivilegesOptions,
    'securityDefinerFunctions' | 'appExecuteFunctions' | 'allowedExtensions' | 'allowedTriggers'
  > = {},
): CatalogAuditSpec {
  const expectedTableAndColumnGrants = new Set<string>();
  for (const table of existingPublicTables) {
    const privs =
      table === 'audit_log'
        ? (['SELECT', 'INSERT'] as const)
        : (['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const);
    for (const priv of privs) {
      expectedTableAndColumnGrants.add(tableGrantKey('public', table, ROLES.app, priv));
    }
  }
  return {
    allowedSchemas: HOUSEHOLD_ALLOWED_SCHEMAS,
    schemaOwners: {
      public: ROLES.provisioner,
      drizzle: ROLES.provisioner,
      pgboss: ROLES.app,
    },
    largeObjectOwner: ROLES.provisioner,
    databaseGrants: {
      [ROLES.app]: ['CONNECT'],
      [ROLES.provisioner]: ['CONNECT', 'CREATE'],
    },
    schemaGrants: {
      public: { [ROLES.app]: ['USAGE'] },
      drizzle: {},
      pgboss: {},
    },
    expectedTableAndColumnGrants,
    sequenceGrantsBySchema: {
      public: { [ROLES.app]: ['SELECT', 'USAGE'] },
      drizzle: {},
      pgboss: {},
    },
    appExecuteFunctions: options.appExecuteFunctions ?? HOUSEHOLD_APP_EXECUTE_FUNCTIONS,
    securityDefinerFunctions: options.securityDefinerFunctions ?? SECURITY_DEFINER_REVIEWED_FUNCTIONS,
    allowedExtensions: options.allowedExtensions ?? DEFAULT_ALLOWED_EXTENSIONS,
    allowedTriggers: options.allowedTriggers ?? HOUSEHOLD_ALLOWED_TRIGGERS,
    allowedDefaultAclGrants: HOUSEHOLD_DEFAULT_ACL_GRANTS,
  };
}

/**
 * Reaplica donos e privilégios mínimos num banco de Família (E2), sem criar/alterar papéis nem ler senhas.
 * Exige superusuário e confere fechado todo o catálogo (schemas, donos, ACLs explícitas, funções, extensões,
 * regras, gatilhos, privilégios padrão e large objects).
 */
export async function applyHouseholdDatabasePrivileges(
  sql: postgres.Sql,
  options: HouseholdDatabasePrivilegesOptions = {},
): Promise<void> {
  const requireAllTables = options.requireAllTables ?? true;
  const expectedTables = options.expectedTables ?? HOUSEHOLD_SCHEMA_TABLES;
  const appExecuteFunctions = options.appExecuteFunctions ?? HOUSEHOLD_APP_EXECUTE_FUNCTIONS;
  const normalizedAppExec = new Set([...appExecuteFunctions].map(normalizeFunctionSignature));

  // 1) Zera e reaplica a lista fechada e faz commit: o passo só aperta, então gravar antes da conferência é seguro
  //    e garante que uma conferência reprovada não devolva o que ele zerou.
  const existing = await sql.begin(async (tx) => {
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

    await tx.unsafe(
      `REVOKE ALL ON DATABASE ${dbIdent} FROM PUBLIC, ${appIdent}, ${provIdent}, ${adminIdent}`,
    );
    await tx.unsafe(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${appIdent}`);
    await tx.unsafe(`GRANT CONNECT, CREATE ON DATABASE ${dbIdent} TO ${provIdent}`);

    await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS "drizzle" AUTHORIZATION ${provIdent}`);
    await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS "pgboss" AUTHORIZATION ${appIdent}`);
    await tx.unsafe(`ALTER SCHEMA "public" OWNER TO ${provIdent}`);
    await tx.unsafe(`ALTER SCHEMA "drizzle" OWNER TO ${provIdent}`);
    await tx.unsafe(`ALTER SCHEMA "pgboss" OWNER TO ${appIdent}`);

    await transferSchemaObjectsOwner(tx, 'public', ROLES.provisioner);
    await transferSchemaObjectsOwner(tx, 'drizzle', ROLES.provisioner);
    await transferSchemaObjectsOwner(tx, 'pgboss', ROLES.app);

    await tx.unsafe(`REVOKE ALL ON SCHEMA "public" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
    await tx.unsafe(`GRANT USAGE ON SCHEMA "public" TO ${appIdent}`);

    await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
    await tx.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO ${appIdent}`);

    await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "public" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
    await tx.unsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO ${appIdent}`);

    // Funções: zera PUBLIC, finah_app e finah_admin em public e drizzle; reaplica só a lista fechada em public.
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "public" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
    if (normalizedAppExec.size > 0) {
      const publicRoutines = await tx.unsafe<{ regproc: string; signature: string }[]>(
        `SELECT p.oid::regprocedure::text AS regproc,
                n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
          ORDER BY signature`,
      );
      for (const r of publicRoutines) {
        if (normalizedAppExec.has(r.signature)) {
          await tx.unsafe(`GRANT EXECUTE ON ROUTINE ${r.regproc} TO ${appIdent}`);
        }
      }
    }
    // Sem IN SCHEMA: o EXECUTE de PUBLIC é padrão global e não sai com ALTER DEFAULT PRIVILEGES de um esquema.
    await tx.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`);
    await tx.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE ${appIdent} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`);

    const existingRows = await tx.unsafe<{ relname: string }[]>(
      `SELECT c.relname
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        ORDER BY c.relname`,
    );
    const existing = new Set(existingRows.map((r) => r.relname));

    if (existing.has('audit_log')) {
      await tx.unsafe(`REVOKE ALL ON TABLE "public"."audit_log" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
      await tx.unsafe(`GRANT SELECT, INSERT ON TABLE "public"."audit_log" TO ${appIdent}`);
    }

    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" REVOKE ALL ON TABLES FROM PUBLIC, ${appIdent}, ${adminIdent}`,
    );
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${appIdent}`,
    );
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM PUBLIC, ${appIdent}, ${adminIdent}`,
    );
    await tx.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${provIdent} IN SCHEMA "public" GRANT USAGE, SELECT ON SEQUENCES TO ${appIdent}`,
    );

    await tx.unsafe(`REVOKE ALL ON SCHEMA "drizzle" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
    await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "drizzle" FROM PUBLIC, ${appIdent}, ${adminIdent}`);
    await tx.unsafe(
      `REVOKE ALL ON ALL SEQUENCES IN SCHEMA "drizzle" FROM PUBLIC, ${appIdent}, ${adminIdent}`,
    );
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "drizzle" FROM PUBLIC, ${appIdent}, ${adminIdent}`);

    await tx.unsafe(`REVOKE ALL ON SCHEMA "pgboss" FROM PUBLIC, ${adminIdent}`);
    await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA "pgboss" FROM PUBLIC, ${adminIdent}`);
    await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "pgboss" FROM PUBLIC, ${adminIdent}`);
    await tx.unsafe(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "pgboss" FROM PUBLIC, ${adminIdent}`);

    return existing;
  });

  // 2) Conferência fechada em transação própria, só de leitura: tabelas esperadas e catálogo completo do Postgres.
  if (requireAllTables) {
    const missing = expectedTables.filter((t) => !existing.has(t));
    if (missing.length > 0) {
      throw new Error(`Tabelas da Família ausentes: ${missing.join(', ')}.`);
    }
  }
  if (options.verifyCatalog === false) return;
  await sql.begin('read only', async (tx) => {
    await verifyDatabaseCatalog(tx, buildHouseholdCatalogSpec(existing, options));
  });
}

export interface HouseholdGrantsOptions {
  centralDb?: string;
  migrationsFolder?: string;
  requireAllTables?: boolean;
  expectedTables?: readonly string[];
  securityDefinerFunctions?: ReadonlySet<string>;
  appExecuteFunctions?: ReadonlySet<string>;
  allowedExtensions?: ReadonlySet<string>;
  allowedTriggers?: ReadonlyMap<string, ExpectedTrigger>;
  log?: (line: string) => void;
}

export interface HouseholdGrantsReport {
  applied: HouseholdRef[];
  failed: HouseholdMigrationFailure[];
}

/**
 * Passo `grants`: roda como superusuário em subshell própria, segura a mesma trava do central, reaplica
 * `applyHouseholdDatabasePrivileges` em cada Família `active`/`blocked` e só avança `schema_version` no
 * central depois que a conferência do catálogo passa.
 */
export async function applyAllHouseholdGrants(
  databaseUrl: string,
  options: HouseholdGrantsOptions = {},
): Promise<HouseholdGrantsReport> {
  const migrationsFolder = options.migrationsFolder ?? process.env.MIGRATIONS_DIR ?? 'drizzle';
  const centralDb = options.centralDb ?? CENTRAL_DB;
  const expected = readExpectedMigration(migrationsFolder);
  const log = options.log ?? (() => {});
  const open = (dbName: string) =>
    postgres(centralDatabaseUrl(databaseUrl, dbName), { max: 1, onnotice: () => {} });
  const password = URL.canParse(databaseUrl) ? new URL(databaseUrl).password : '';

  const central = open(centralDb);
  try {
    return await withCentralAdvisoryLock(central, async (conn) => {
      const [ctx] = await conn.unsafe<{ is_superuser: boolean }[]>(
        `SELECT current_setting('is_superuser') = 'on' AS is_superuser`,
      );
      if (!ctx?.is_superuser) {
        throw new Error('Passo grants das Famílias precisa rodar como superusuário.');
      }

      const report: HouseholdGrantsReport = { applied: [], failed: [] };
      for (const household of await listHouseholdsFromCentral(conn)) {
        try {
          assertHouseholdDatabaseName(household.dbName, centralDb);
          const hhConn = open(household.dbName);
          let hasMigrations = false;
          try {
            const [hhCtx] = await hhConn.unsafe<{ db_name: string }[]>(
              `SELECT current_database() AS db_name`,
            );
            if (hhCtx?.db_name !== household.dbName) {
              throw new Error('Banco conectado difere do esperado.');
            }
            hasMigrations = await hasAppliedMigrationWhen(hhConn, expected.when);
            const requireAllTables = options.requireAllTables ?? hasMigrations;
            await applyHouseholdDatabasePrivileges(hhConn, {
              requireAllTables,
              expectedTables: options.expectedTables,
              securityDefinerFunctions: options.securityDefinerFunctions,
              appExecuteFunctions: options.appExecuteFunctions,
              allowedExtensions: options.allowedExtensions,
              allowedTriggers: options.allowedTriggers,
            });
          } finally {
            await hhConn.end();
          }
          if (hasMigrations) {
            await conn.unsafe(
              `UPDATE "public"."households"
                  SET schema_version = $1, updated_at = now()
                WHERE id = $2 AND schema_version IS DISTINCT FROM $1`,
              [expected.version, household.id],
            );
          }
          report.applied.push({ householdId: household.id, dbName: household.dbName });
          log(`[households] grants ok household=${household.id}.`);
        } catch (err) {
          const formatted = formatHouseholdError(err, [password, household.dbName]);
          report.failed.push({
            householdId: household.id,
            dbName: household.dbName,
            migration: formatted.migration,
            code: formatted.code,
            error: formatted.message,
          });
          log(
            `[households] grants falhou household=${household.id} code=${formatted.code} (${formatted.message}).`,
          );
        }
      }
      return report;
    });
  } finally {
    await central.end();
  }
}

export interface HouseholdsCliRunners {
  migrate?: typeof migrateAllHouseholds;
  grants?: typeof applyAllHouseholdGrants;
}

/** Ponto de entrada do CLI (`migrate` | `grants`); devolve o código de saída. */
export async function runHouseholdsCli(
  step: string | undefined = process.argv[2],
  env: Record<string, string | undefined> = process.env,
  runners: HouseholdsCliRunners = {},
): Promise<number> {
  if (!isHouseholdStep(step)) {
    console.error(`[households] passo inválido. Use: ${HOUSEHOLD_STEPS.join(' | ')}.`);
    return 64;
  }
  const url = env.DATABASE_URL;
  if (!url) {
    console.error('[households] DATABASE_URL não definida.');
    return 1;
  }
  const password = URL.canParse(url) ? new URL(url).password : '';
  try {
    if (step === 'migrate') {
      const report = await (runners.migrate ?? migrateAllHouseholds)(url, {
        log: (line) => console.log(line),
      });
      if (report.failed.length > 0) {
        console.error(
          `[households] ${report.failed.length} Família(s) em manutenção: ${report.failed.map((f) => f.householdId).join(', ')}.`,
        );
        return 1;
      }
      console.log(`[households] ${report.migrated.length} Família(s) em ${report.version}.`);
      return 0;
    }

    const report = await (runners.grants ?? applyAllHouseholdGrants)(url, {
      log: (line) => console.log(line),
    });
    if (report.failed.length > 0) {
      console.error(
        `[households] grants falhou em ${report.failed.length} Família(s): ${report.failed.map((f) => f.householdId).join(', ')}.`,
      );
      return 1;
    }
    console.log(`[households] grants aplicados em ${report.applied.length} Família(s).`);
    return 0;
  } catch (err) {
    const formatted = formatHouseholdError(err, [password]);
    console.error(`[households] ${step} falhou code=${formatted.code}: ${formatted.message}`);
    return 1;
  }
}

// Mesmo cuidado do central-setup.ts: só roda como entrada, nunca empacotado dentro de outro script.
const entry = process.argv[1];
const isMain =
  entry !== undefined &&
  import.meta.url === pathToFileURL(entry).href &&
  /(^|[\\/])(household-migrate\.ts|households\.mjs)$/.test(entry);
if (isMain) {
  process.exitCode = await runHouseholdsCli();
}
