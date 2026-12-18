/**
 * Migrate em N bancos com as migrações reais de drizzle/ (EDU-86a, F1-7a), um PGlite por Família.
 * O central é um mapa em memória; a prova em Postgres real (central, provisioner, trava e grants) fica em tests/postgres/.
 */
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';
import { type HouseholdTarget, migrateHouseholds } from '@/db/household-migrate';
import { EXPECTED_SCHEMA_VERSION, householdNeedsMaintenance } from '@/db/schema-version';

async function tableExists(pg: PGlite, name: string): Promise<boolean> {
  const r = await pg.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = $1) AS ok`,
    [name],
  );
  return r.rows[0]!.ok;
}

describe('migrate das Famílias (EDU-86a)', () => {
  it('Família com migração que falha fica em manutenção e as outras são migradas; a próxima rodada a recupera', async () => {
    const dbs = new Map<string, PGlite>([
      ['hh_aaaaaaaaaaaa', new PGlite()],
      ['hh_bbbbbbbbbbbb', new PGlite()],
      ['hh_cccccccccccc', new PGlite()],
    ]);
    // Na Família do meio, um tipo que o 2º comando da 1ª migração também cria: a migração dela falha depois de o
    // 1º comando já ter rodado (e ele tem que ser desfeito junto).
    await dbs.get('hh_bbbbbbbbbbbb')!.exec(`CREATE TYPE "public"."bank_account_kind" AS ENUM ('X')`);

    const central = new Map<string, HouseholdTarget>([
      ...[...dbs.keys()].map(
        (dbName) => [`id-${dbName}`, { id: `id-${dbName}`, dbName, schemaVersion: null }] as const,
      ),
      // E1: linha apontando para o central deve ser recusada sem tentar conectar.
      ['id-central-bad', { id: 'id-central-bad', dbName: 'finah_central', schemaVersion: null }],
    ]);
    const deps = {
      listHouseholds: async () => [...central.values()],
      migrateHousehold: async (h: HouseholdTarget) => {
        const pg = dbs.get(h.dbName);
        if (!pg) throw new Error('não deveria tentar conectar');
        await migrate(drizzle(pg), { migrationsFolder: 'drizzle' });
      },
      recordSchemaVersion: async (id: string, v: string) => {
        central.set(id, { ...central.get(id)!, schemaVersion: v });
      },
    };

    const first = await migrateHouseholds(deps, EXPECTED_SCHEMA_VERSION);
    expect(first.migrated.map((m) => m.dbName)).toEqual(['hh_aaaaaaaaaaaa', 'hh_cccccccccccc']);
    expect(first.failed.map((f) => f.householdId)).toEqual(['id-hh_bbbbbbbbbbbb', 'id-central-bad']);

    const maintenance = [...central.values()]
      .filter((h) => h.dbName !== 'finah_central' && householdNeedsMaintenance(h))
      .map((h) => h.dbName);
    expect(maintenance).toEqual(['hh_bbbbbbbbbbbb']);

    // As migradas têm o esquema inteiro; a que falhou voltou inteira (nada pela metade).
    expect(await tableExists(dbs.get('hh_aaaaaaaaaaaa')!, 'transactions')).toBe(true);
    expect(await tableExists(dbs.get('hh_cccccccccccc')!, 'transactions')).toBe(true);
    expect(await tableExists(dbs.get('hh_bbbbbbbbbbbb')!, 'users')).toBe(false);
    const types = await dbs
      .get('hh_bbbbbbbbbbbb')!
      .query(`SELECT 1 FROM pg_type WHERE typname = 'anticipation_settlement'`);
    expect(types.rows).toEqual([]);
    const applied = await dbs
      .get('hh_bbbbbbbbbbbb')!
      .query<{ n: number }>(`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`);
    expect(applied.rows[0]!.n).toBe(0);

    // Corrigida a causa (e removida a linha inválida), a próxima rodada migra a Família; as outras são idempotentes.
    central.delete('id-central-bad');
    await dbs.get('hh_bbbbbbbbbbbb')!.exec(`DROP TYPE "public"."bank_account_kind"`);
    const second = await migrateHouseholds(deps, EXPECTED_SCHEMA_VERSION);
    expect(second.failed).toEqual([]);
    expect(second.migrated).toHaveLength(3);
    expect([...central.values()].some((h) => householdNeedsMaintenance(h))).toBe(false);

    for (const pg of dbs.values()) await pg.close();
  }, 60_000);
});
