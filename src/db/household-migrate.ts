/**
 * Migrate em N bancos (EDU-86, Famílias F1-7): aplica `drizzle/` no banco de cada Família, uma de cada vez, e grava
 * a versão aplicada em `households.schema_version` no central.
 *
 * Docker: último passo do serviço one-shot `migrate`, como `finah_provisioner` (dono do central e das Famílias):
 *
 *   node dist/households.mjs
 *
 * `DATABASE_URL` aponta para qualquer banco do cluster; o script troca só o nome do banco.
 *
 * Uma Família que falha não para as outras. Ela fica com a versão antiga e o app mostra "Em manutenção" só para
 * ela (`householdNeedsMaintenance`). O migrador do Drizzle aplica as migrações pendentes numa transação só, então a
 * Família que falha volta inteira ao esquema anterior. No fim, se alguma falhou, o processo sai com 1 e a publicação
 * para, como já acontece hoje.
 *
 * Entram só as Famílias `active` e `blocked` (contrato da fase 1, seção 8). `provisioning` é do job do provisioner
 * (EDU-87); `deleting` e `deleted` ficam de fora.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { assertDatabaseName, CENTRAL_DB } from './central';
import { centralDatabaseUrl } from './central-setup';
import { sanitizeErrorMessage } from './roles';
import { readSchemaVersion } from './schema-version';

export const MIGRATED_HOUSEHOLD_STATUSES = ['active', 'blocked'] as const;

export interface HouseholdTarget {
  id: string;
  dbName: string;
  schemaVersion: string | null;
}

export interface HouseholdMigrationDeps {
  /** Famílias a migrar, na ordem em que serão migradas. */
  listHouseholds(): Promise<HouseholdTarget[]>;
  /** Aplica as migrações no banco da Família. Lança se falhar. */
  migrateHousehold(household: HouseholdTarget): Promise<void>;
  /** Grava no central a versão que a Família tem agora. */
  recordSchemaVersion(householdId: string, version: string): Promise<void>;
  log?: (line: string) => void;
}

export interface HouseholdMigrationReport {
  version: string;
  migrated: string[];
  failed: { dbName: string; error: string }[];
}

/** Uma Família por vez; um erro numa delas é anotado e o laço continua. */
export async function migrateHouseholds(
  deps: HouseholdMigrationDeps,
  version: string,
  sanitize: (err: unknown) => string = (err) => (err instanceof Error ? err.message : String(err)),
): Promise<HouseholdMigrationReport> {
  const log = deps.log ?? (() => {});
  const report: HouseholdMigrationReport = { version, migrated: [], failed: [] };
  for (const household of await deps.listHouseholds()) {
    try {
      assertDatabaseName(household.dbName);
      await deps.migrateHousehold(household);
      await deps.recordSchemaVersion(household.id, version);
      report.migrated.push(household.dbName);
      log(`[households] ${household.dbName}: ok (${version}).`);
    } catch (err) {
      const error = sanitize(err);
      report.failed.push({ dbName: household.dbName, error });
      log(`[households] ${household.dbName}: falhou, fica em manutenção (${error}).`);
    }
  }
  return report;
}

export interface HouseholdMigrationOptions {
  centralDb?: string;
  migrationsFolder?: string;
  log?: (line: string) => void;
}

/** Liga `migrateHouseholds` ao Postgres: central para ler e gravar, um pool de 1 conexão por Família. */
export async function migrateAllHouseholds(
  databaseUrl: string,
  options: HouseholdMigrationOptions = {},
): Promise<HouseholdMigrationReport> {
  const migrationsFolder = options.migrationsFolder ?? process.env.MIGRATIONS_DIR ?? 'drizzle';
  const version = readSchemaVersion(migrationsFolder);
  const open = (dbName: string) =>
    postgres(centralDatabaseUrl(databaseUrl, dbName), { max: 1, onnotice: () => {} });
  const password = URL.canParse(databaseUrl) ? new URL(databaseUrl).password : '';

  const central = open(options.centralDb ?? CENTRAL_DB);
  try {
    return await migrateHouseholds(
      {
        listHouseholds: async () =>
          (
            await central.unsafe<{ id: string; db_name: string; schema_version: string | null }[]>(
              `SELECT id, db_name, schema_version FROM "public"."households"
                WHERE status = ANY($1::household_status[])
                ORDER BY created_at, id`,
              [[...MIGRATED_HOUSEHOLD_STATUSES]],
            )
          ).map((r) => ({ id: r.id, dbName: r.db_name, schemaVersion: r.schema_version })),
        migrateHousehold: async (household) => {
          const conn = open(household.dbName);
          try {
            await migrate(drizzle(conn), { migrationsFolder });
          } finally {
            await conn.end();
          }
        },
        recordSchemaVersion: async (householdId, v) => {
          await central.unsafe(
            `UPDATE "public"."households" SET schema_version = $1, updated_at = now() WHERE id = $2`,
            [v, householdId],
          );
        },
        log: options.log,
      },
      version,
      (err) => sanitizeErrorMessage(err, [password]),
    );
  } finally {
    await central.end();
  }
}

/** Ponto de entrada do CLI; devolve o código de saída. */
export async function runHouseholdsCli(
  env: Record<string, string | undefined> = process.env,
  run: typeof migrateAllHouseholds = migrateAllHouseholds,
): Promise<number> {
  const url = env.DATABASE_URL;
  if (!url) {
    console.error('[households] DATABASE_URL não definida.');
    return 1;
  }
  try {
    const report = await run(url, { log: (line) => console.log(line) });
    if (report.failed.length > 0) {
      console.error(
        `[households] ${report.failed.length} Família(s) em manutenção: ${report.failed.map((f) => f.dbName).join(', ')}.`,
      );
      return 1;
    }
    console.log(`[households] ${report.migrated.length} Família(s) em ${report.version}.`);
    return 0;
  } catch (err) {
    const password = URL.canParse(url) ? new URL(url).password : '';
    console.error(`[households] falhou: ${sanitizeErrorMessage(err, [password])}`);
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
