/** Regras de estrutura do convite de titular no banco central (EDU-104), em PGlite com as migrações de verdade. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { AnyCentralDB } from '@/db/central-client';
import { accounts, invites } from '@/db/central-schema';
import { freshCentralDb } from './helpers';

describe('convite de titular no banco central (EDU-104)', () => {
  let db: AnyCentralDB;
  let accountId: string;
  let n = 0;

  const invite = (values: Partial<typeof invites.$inferInsert> = {}) =>
    db.insert(invites).values({
      tokenHash: `hash-${++n}`,
      kind: 'titular',
      expiresAt: new Date(Date.now() + 86_400_000),
      ...values,
    });

  beforeAll(async () => {
    db = (await freshCentralDb()).db;
    const [account] = await db
      .insert(accounts)
      .values({ email: 'pessoa@example.com', name: 'Pessoa', passwordHash: 'x' })
      .returning({ id: accounts.id });
    accountId = account!.id;
  });

  it('uma conta nasce de um convite só; convites sem conta podem repetir', async () => {
    await invite();
    await invite();
    await invite({ usedAt: new Date(), usedByAccountId: accountId });
    await expect(invite({ usedAt: new Date(), usedByAccountId: accountId })).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'invites_used_by_account_uq' },
    });
  });

  it('a marca da limpeza exige convite usado', async () => {
    await invite({ usedAt: new Date(), signupDeletedAt: new Date() });
    await expect(invite({ signupDeletedAt: new Date() })).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'invites_signup_deleted_used' },
    });
  });
});
