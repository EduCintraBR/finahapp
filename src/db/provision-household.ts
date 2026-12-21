/**
 * Cria o banco de uma Família nova (EDU-87, fatia F1-8a): só a biblioteca, sem serviço no Compose e sem job.
 *
 * Roda como `finah_provisioner` (CREATEDB, nunca superusuário), com a mesma trava global do migrate das Famílias
 * no central. O central limita a espera por trava a 5 s. A Família usa o mesmo `lock_timeout` do migrate:
 *
 *   1. valida o nome do banco;
 *   2. `CREATE DATABASE ... TEMPLATE template0` (dono: `finah_provisioner`);
 *   3. tira o CONNECT de PUBLIC e de `finah_admin` e dá CONNECT ao `finah_app`, antes de qualquer migração;
 *   4. aplica `drizzle/` (`applySqlMigrations`);
 *   5. privilégios mínimos (`applyDatabasePrivileges` com `routines` e `pgboss: false`) e categorias padrão;
 *   6. confere o catálogo fechado numa transação só de leitura.
 *
 * Nunca apaga banco. Se um passo falha, o banco fica fechado como está e a nova tentativa continua dele: banco que
 * já existe com dono `finah_provisioner` segue os passos; com outro dono, recusa sem tocar nele.
 * Não grava nada no central: quem troca `provisioning` → `active` é o UPDATE em `src/provisioner/attempt.ts`.
 */
import postgres from 'postgres';
import { CENTRAL_LOGIN_PASSWORD_MARKER } from '@/server/auth/password';
import { applySqlMigrations } from './apply-migrations';
import { normalizeFunctionSignature, verifyDatabaseCatalog } from './catalog-audit';
import { CENTRAL_DB } from './central';
import { centralDatabaseUrl, MIGRATION_LOCK_TIMEOUT_MS } from './central-setup';
import {
  assertHouseholdDatabaseName,
  buildHouseholdCatalogSpec,
  formatHouseholdError,
  HOUSEHOLD_APP_EXECUTE_FUNCTIONS,
  HOUSEHOLD_LOCK_TIMEOUT_MS,
  HOUSEHOLD_SCHEMA_TABLES,
} from './household-migrate';
import { withCentralAdvisoryLock } from './migrate-lock';
import { applyDatabasePrivileges, quoteIdent, ROLES } from './roles';
import { readSchemaVersion } from './schema-version';
import { seedCategories } from './seed-data';

/** Vale tanto para a consulta periódica quanto para a conexão que cria o banco. */
export const PROVISION_CENTRAL_LOCK_TIMEOUT_MS = MIGRATION_LOCK_TIMEOUT_MS;

export const PROVISION_STEPS = [
  'validate',
  'connect',
  'create',
  'restrict',
  'migrate',
  'privileges',
  'verify',
  'household-seed',
] as const;
export type ProvisionStep = (typeof PROVISION_STEPS)[number];

/** Erro já limpo: só passo, migração, código SQLSTATE e mensagem sem URL, senha ou valor de linha. */
export class ProvisionHouseholdError extends Error {
  readonly step: ProvisionStep;
  readonly migration: string;
  readonly code: string;
  constructor(step: ProvisionStep, migration: string, code: string, message: string) {
    super(message);
    this.name = 'ProvisionHouseholdError';
    this.step = step;
    this.migration = migration;
    this.code = code;
  }
}

export interface ProvisionHouseholdOptions {
  /** Nome do banco da Família (`households.db_name`). */
  dbName: string;
  /** Só para os logs (G8): o nome do banco não sai no log. */
  householdId?: string;
  /** Apenas o processo de criação solicita o cadastro inicial. A conta vem do vínculo no central. */
  seedTitular?: boolean;
  centralDb?: string;
  migrationsFolder?: string;
  /** `lock_timeout` da conexão da Família, em ms. Padrão: `HOUSEHOLD_LOCK_TIMEOUT_MS`. */
  lockTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface ProvisionHouseholdResult {
  dbName: string;
  /** `false` quando o banco já existia (nova tentativa). */
  created: boolean;
  schemaVersion: string;
}

/**
 * Nome aceito para banco novo. Mais estreito que `assertHouseholdDatabaseName`, que o migrate também usa e
 * precisa aceitar o nome antigo da Família 1.
 */
const NEW_HOUSEHOLD_DB_NAME = /^hh_[a-z0-9_]+$/;

const CATEGORY_ROWS = JSON.stringify(
  (['EXPENSE', 'INCOME'] as const).flatMap((kind) =>
    seedCategories[kind].map((c) => ({ name: c.name, kind, icon: c.icon, aliases: [...c.aliases] })),
  ),
);

/**
 * Provisiona o banco de uma Família. `databaseUrl` traz a credencial do `finah_provisioner`; o nome do banco
 * na URL é trocado pelo do central e depois pelo da Família.
 */
export async function provisionHouseholdDatabase(
  databaseUrl: string,
  options: ProvisionHouseholdOptions,
): Promise<ProvisionHouseholdResult> {
  const log = options.log ?? (() => {});
  const centralDb = options.centralDb ?? CENTRAL_DB;
  const migrationsFolder = options.migrationsFolder ?? process.env.MIGRATIONS_DIR ?? 'drizzle';
  const password = URL.canParse(databaseUrl) ? new URL(databaseUrl).password : '';
  const who = `household=${options.householdId ?? '-'}`;
  let step: ProvisionStep = 'validate';
  let ownerSecrets: string[] = [];

  const fail = (err: unknown): never => {
    if (err instanceof ProvisionHouseholdError) throw err;
    const f = formatHouseholdError(err, [password, options.dbName, ...ownerSecrets]);
    log(`[provision] falhou ${who} passo=${step} migration=${f.migration} code=${f.code} (${f.message}).`);
    throw new ProvisionHouseholdError(step, f.migration, f.code, f.message);
  };

  let dbName: string;
  let schemaVersion: string;
  try {
    dbName = assertHouseholdDatabaseName(options.dbName, centralDb);
    if (!NEW_HOUSEHOLD_DB_NAME.test(dbName)) throw new Error('Nome de banco inválido.');
    schemaVersion = readSchemaVersion(migrationsFolder);
  } catch (err) {
    return fail(err);
  }
  const dbIdent = quoteIdent(dbName);

  step = 'connect';
  const central = postgres(centralDatabaseUrl(databaseUrl, centralDb), {
    max: 1,
    onnotice: () => {},
    connection: { lock_timeout: PROVISION_CENTRAL_LOCK_TIMEOUT_MS },
  });
  try {
    return await withCentralAdvisoryLock(central, async (conn) => {
      const [ctx] = await conn.unsafe<{ is_superuser: boolean; role_name: string }[]>(
        `SELECT current_setting('is_superuser') = 'on' AS is_superuser, current_user AS role_name`,
      );
      if (ctx?.is_superuser) {
        throw new Error('Provisionamento da Família não pode rodar como superusuário.');
      }
      if (ctx?.role_name !== ROLES.provisioner) {
        throw new Error(`Provisionamento da Família precisa rodar como ${ROLES.provisioner}.`);
      }

      // 1) Cria, ou continua de uma tentativa anterior só se o banco for do provisioner (G5). Nunca apaga (G7).
      step = 'create';
      const [existing] = await conn.unsafe<{ owner: string }[]>(
        `SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1`,
        [dbName],
      );
      if (existing && existing.owner !== ROLES.provisioner) {
        throw new Error('Banco da Família já existe com outro dono.');
      }
      const created = !existing;
      if (created) {
        await conn.unsafe(`CREATE DATABASE ${dbIdent} TEMPLATE template0`);
      }
      log(`[provision] ${who} passo=create ok (${created ? 'novo' : 'retomado'}).`);

      // 2) Fecha o banco antes de qualquer migração (G2).
      step = 'restrict';
      await conn.unsafe(`REVOKE ALL ON DATABASE ${dbIdent} FROM PUBLIC, ${quoteIdent(ROLES.admin)}`);
      await conn.unsafe(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${quoteIdent(ROLES.app)}`);
      log(`[provision] ${who} passo=restrict ok.`);

      step = 'migrate';
      const hh = postgres(centralDatabaseUrl(databaseUrl, dbName), {
        max: 1,
        onnotice: () => {},
        connection: { lock_timeout: options.lockTimeoutMs ?? HOUSEHOLD_LOCK_TIMEOUT_MS },
      });
      try {
        const [hhCtx] = await hh.unsafe<{ db_name: string; is_superuser: boolean }[]>(
          `SELECT current_database() AS db_name, current_setting('is_superuser') = 'on' AS is_superuser`,
        );
        if (hhCtx?.is_superuser) {
          throw new Error('Conexão da Família não pode ser superusuário.');
        }
        if (hhCtx?.db_name !== dbName) {
          throw new Error('Banco conectado difere do esperado.');
        }
        await applySqlMigrations(hh, migrationsFolder);
        log(`[provision] ${who} passo=migrate ok version=${schemaVersion}.`);

        // 3) Privilégios mínimos e categorias padrão (idempotente: a chave única ignora o que já existe).
        step = 'privileges';
        const tables = await hh.begin(async (tx) => {
          await applyDatabasePrivileges(tx, dbName, {
            routines: {
              appExecuteFunctions: new Set(
                [...HOUSEHOLD_APP_EXECUTE_FUNCTIONS].map(normalizeFunctionSignature),
              ),
            },
            pgboss: false,
          });
          await tx.unsafe(
            `INSERT INTO "public"."categories" ("name", "kind", "icon", "bot_aliases")
             SELECT x.name, x.kind::"category_kind", x.icon,
                    ARRAY(SELECT jsonb_array_elements_text(x.aliases))
               FROM jsonb_to_recordset($1::text::jsonb) AS x(name text, kind text, icon text, aliases jsonb)
             ON CONFLICT DO NOTHING`,
            [CATEGORY_ROWS],
          );
          const rows = await tx.unsafe<{ relname: string }[]>(
            `SELECT c.relname
               FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
          );
          return new Set(rows.map((r) => r.relname));
        });
        log(`[provision] ${who} passo=privileges ok.`);

        // 4) Conferência fechada, só de leitura (G4).
        step = 'verify';
        const missing = HOUSEHOLD_SCHEMA_TABLES.filter((t) => !tables.has(t));
        if (missing.length > 0) {
          throw new Error(`Tabelas da Família ausentes: ${missing.join(', ')}.`);
        }
        await hh.begin('read only', (tx) => verifyDatabaseCatalog(tx, buildHouseholdCatalogSpec(tables)));
        log(`[provision] ${who} passo=verify ok.`);
        if (options.seedTitular) {
          step = 'household-seed';
          const [owner] = await conn<{ id: string; name: string; email: string }[]>`
            SELECT a.id, a.name, a.email
              FROM accounts a
              JOIN memberships m ON m.account_id = a.id
              JOIN households h ON h.id = m.household_id
             WHERE h.id = ${options.householdId ?? null}
               AND h.db_name = ${dbName}
               AND h.status = 'provisioning'
               AND m.role = 'titular'
               AND m.left_at IS NULL
               AND a.status = 'active'
               AND a.totp_enabled_at IS NOT NULL`;
          if (!owner) throw new Error('Titular indisponível.');
          ownerSecrets = [owner.name, owner.email];
          await hh.begin(async (tx) => {
            await tx`
              WITH person AS (
                INSERT INTO users (id, name, email, password_hash)
                VALUES (${owner.id}, ${owner.name}, ${owner.email}, ${CENTRAL_LOGIN_PASSWORD_MARKER})
                ON CONFLICT (id) DO NOTHING
                RETURNING id
              )
              INSERT INTO audit_log (user_id, entity, entity_id, action)
              SELECT id, 'users', id, 'CREATE' FROM person`;
            await tx`
              WITH bank AS (
                INSERT INTO bank_accounts (name, is_primary, opening_balance_cents, opening_balance_date)
                VALUES ('Conta principal', true, 0, (now() AT TIME ZONE 'America/Sao_Paulo')::date)
                ON CONFLICT DO NOTHING
                RETURNING id
              )
              INSERT INTO audit_log (user_id, entity, entity_id, action)
              SELECT ${owner.id}, 'bank_accounts', id, 'CREATE' FROM bank`;
          });
          log(`[provision] ${who} passo=household-seed ok.`);
        }
      } finally {
        await hh.end();
      }

      return { dbName, created, schemaVersion };
    });
  } catch (err) {
    return fail(err);
  } finally {
    await central.end();
  }
}
