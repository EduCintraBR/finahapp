import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { asc } from 'drizzle-orm';
import type { AnyCentralDB } from '@/db/central-client';
import * as centralSchema from '@/db/central-schema';
import type { AnyDB } from '@/db/client';
import * as schema from '@/db/schema';

const MIGRATIONS_DIR = join(process.cwd(), 'drizzle');
const CENTRAL_MIGRATIONS_DIR = join(process.cwd(), 'drizzle-central');

export const TEST_HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000001';

async function applySqlDir(pg: PGlite, dir: string) {
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    for (const stmt of readFileSync(join(dir, f), 'utf8').split('--> statement-breakpoint')) {
      if (stmt.trim()) await pg.exec(stmt);
    }
  }
}

/** PGlite novo com as migrações de drizzle/ aplicadas, e um Drizzle por cima. */
export async function freshDb() {
  const pg = new PGlite();
  await applySqlDir(pg, MIGRATIONS_DIR);
  return { pg, db: drizzle(pg, { schema }) };
}

/** PGlite novo com as migrações de drizzle-central/ aplicadas, e um Drizzle central por cima. */
export async function freshCentralDb() {
  const pg = new PGlite();
  await applySqlDir(pg, CENTRAL_MIGRATIONS_DIR);
  return { pg, db: drizzle(pg, { schema: centralSchema }) };
}

/** Copia os usuários de `users` (Família) para `households` + `accounts` + `memberships` (central) em testes. */
export async function copyUsersToCentral(
  familyDb: AnyDB,
  centralDb: AnyCentralDB,
  options: { householdId?: string; dbName?: string } = {},
) {
  const householdId = options.householdId ?? TEST_HOUSEHOLD_ID;
  const dbName = options.dbName ?? 'finah_test';
  await centralDb
    .insert(centralSchema.households)
    .values({ id: householdId, dbName, status: 'active' })
    .onConflictDoNothing();
  const seeded = await familyDb
    .select()
    .from(schema.users)
    .orderBy(asc(schema.users.createdAt), asc(schema.users.id));
  for (const [idx, u] of seeded.entries()) {
    await centralDb
      .insert(centralSchema.accounts)
      .values({
        id: u.id,
        email: u.email.toLowerCase(),
        name: u.name,
        passwordHash: u.passwordHash,
        sessionVersion: u.sessionVersion,
        createdAt: u.createdAt,
      })
      .onConflictDoNothing();
    await centralDb
      .insert(centralSchema.memberships)
      .values({
        accountId: u.id,
        householdId,
        role: idx === 0 ? 'titular' : 'conjuge',
        joinedAt: u.createdAt,
      })
      .onConflictDoNothing();
  }
  return { householdId, dbName };
}
