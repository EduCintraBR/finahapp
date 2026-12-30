/**
 * EDU-107 — o `getServiceCtx` verdadeiro: as pessoas vêm do vínculo lido no central, nunca do `householdId` que
 * estiver na sessão do navegador.
 */
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, households, memberships } from '@/db/central-schema';
import type { AnyDB } from '@/db/client';
import { users } from '@/db/schema';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { getPeople, getServiceCtx } from '@/server/session';
import { copyUsersToCentral, freshCentralDb, freshDb } from './helpers';

const h = vi.hoisted(() => ({
  session: null as unknown,
  central: null as unknown,
  db: null as unknown,
}));
vi.mock('@/auth', () => ({ auth: async () => h.session }));
vi.mock('@/db/central-client', async (original) => ({
  ...(await original<object>()),
  getCentralDb: () => h.central as AnyCentralDB,
}));
vi.mock('@/db/household-db', async (original) => ({
  ...(await original<object>()),
  getHouseholdDb: async () => h.db as AnyDB,
}));

const OTHER_HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000002';

it('getServiceCtx: pessoas só da Família do vínculo, mesmo com outra Família na sessão', async () => {
  const { db } = await freshDb();
  const { db: central } = await freshCentralDb();
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Ana',
      SEED_USER1_EMAIL: 'ana@example.com',
      SEED_USER1_PASSWORD: 'senha-da-ana-1',
      SEED_USER2_NAME: 'Bia',
      SEED_USER2_EMAIL: 'bia@example.com',
      SEED_USER2_PASSWORD: 'senha-da-bia-1',
      SEED_OPENING_BALANCE: '0,00',
      SEED_OPENING_BALANCE_DATE: '2026-10-01',
    }),
  );
  await copyUsersToCentral(db, central);
  await central.update(accounts).set({ totpEnabledAt: new Date('2026-10-01T12:00:00Z') });
  const [ana] = await db.select().from(users).where(eq(users.name, 'Ana'));
  const [bia] = await db.select().from(users).where(eq(users.name, 'Bia'));
  await central
    .insert(households)
    .values({ id: OTHER_HOUSEHOLD_ID, dbName: 'finah_outra', status: 'active' });
  await central
    .update(memberships)
    .set({ householdId: OTHER_HOUSEHOLD_ID })
    .where(eq(memberships.accountId, bia!.id));
  const [account] = await central.select().from(accounts).where(eq(accounts.id, ana!.id));
  h.central = central;
  h.db = db;
  h.session = {
    user: { id: ana!.id, householdId: OTHER_HOUSEHOLD_ID },
    sessionVersion: account!.sessionVersion,
    householdId: OTHER_HOUSEHOLD_ID,
  };

  const people = await getPeople(await getServiceCtx());
  expect(people.active.map((u) => u.name)).toEqual(['Ana']);
  expect(people.left.map((u) => u.name)).toEqual(['Bia']);
});
