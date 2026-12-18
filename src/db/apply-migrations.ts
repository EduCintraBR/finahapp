/**
 * Aplica arquivos de migração Drizzle (`meta/_journal.json` + `*.sql`) em transação única, mantendo o mesmo
 * formato de registro em `drizzle.__drizzle_migrations` e fixando `standard_conforming_strings = on` antes
 * de cada bloco. Compartilhado entre o banco central e os bancos das Famílias.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type postgres from 'postgres';
import type { SqlExecutor } from './roles';

export class MigrationStepError extends Error {
  readonly migration: string;
  override readonly cause: unknown;
  constructor(migration: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'MigrationStepError';
    this.migration = migration;
    this.cause = cause;
  }
}

interface JournalFile {
  entries: readonly { tag: string; when: number }[];
}

interface ParsedMigration {
  tag: string;
  when: number;
  hash: string;
  statements: string[];
}

export interface ExpectedMigration {
  version: string;
  when: number;
}

function readJournal(migrationsFolder: string): JournalFile {
  return JSON.parse(readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as JournalFile;
}

/** Lê o último `tag` e timestamp `when` registrados no `_journal.json` de uma pasta de migrações. */
export function readExpectedMigration(migrationsFolder: string): ExpectedMigration {
  const { entries } = readJournal(migrationsFolder);
  const last = entries.at(-1);
  if (!last || typeof last.tag !== 'string' || last.tag.length === 0 || typeof last.when !== 'number') {
    throw new Error('Diário de migrações vazio ou inválido.');
  }
  return { version: last.tag, when: last.when };
}

function readMigrations(migrationsFolder: string): ParsedMigration[] {
  return readJournal(migrationsFolder).entries.map((entry) => {
    const content = readFileSync(join(migrationsFolder, `${entry.tag}.sql`), 'utf8');
    return {
      tag: entry.tag,
      when: entry.when,
      hash: createHash('sha256').update(content).digest('hex'),
      statements: content.split('--> statement-breakpoint'),
    };
  });
}

/** Confere se `drizzle.__drizzle_migrations` já possui uma entrada com `created_at >= when`. */
export async function hasAppliedMigrationWhen(sql: SqlExecutor, when: number): Promise<boolean> {
  const [row] = await sql.unsafe<{ applied: boolean }[]>(
    `SELECT CASE
              WHEN to_regclass('drizzle.__drizzle_migrations') IS NULL THEN false
              ELSE EXISTS (SELECT 1 FROM "drizzle"."__drizzle_migrations" WHERE created_at >= $1)
            END AS applied`,
    [when],
  );
  return Boolean(row?.applied);
}

/**
 * Aplica as migrações pendentes de `migrationsFolder` no formato Drizzle (`drizzle.__drizzle_migrations`,
 * hash SHA-256, `created_at = when`), guardando o `tag` da migração em `MigrationStepError` caso falhe.
 */
export async function applySqlMigrations(sql: postgres.Sql, migrationsFolder: string): Promise<void> {
  const migrations = readMigrations(migrationsFolder);
  await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `);
  const [last] = await sql.unsafe<{ created_at: string | number | null }[]>(
    `SELECT created_at FROM "drizzle"."__drizzle_migrations" ORDER BY created_at DESC LIMIT 1`,
  );
  const lastWhen = last?.created_at != null ? Number(last.created_at) : null;

  let currentTag = '-';
  try {
    await sql.begin(async (tx) => {
      for (const m of migrations) {
        if (lastWhen !== null && lastWhen >= m.when) continue;
        currentTag = m.tag;
        for (const stmt of m.statements) {
          if (stmt.trim().length > 0) {
            await tx.unsafe('SET LOCAL standard_conforming_strings = on');
            await tx.unsafe(stmt);
          }
        }
        await tx.unsafe(
          `INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)`,
          [m.hash, m.when],
        );
      }
    });
  } catch (err) {
    throw new MigrationStepError(currentTag, err);
  }
}
