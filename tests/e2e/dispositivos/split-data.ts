/**
 * Massa do D-UI-8 (lista e detalhe lado a lado): rodando sozinho (`--project`), o banco do E2E não tem lançamentos.
 * Cria 2 despesas a pagar com vencimento hoje (entram no mês atual) e as exclui no fim, como o app faz (soft delete).
 */
import { and, eq, isNull } from 'drizzle-orm';
import { FOUNDING_HOUSEHOLD_ID } from '../../../src/db/backfill-central';
import { createDb } from '../../../src/db/client';
import { categories, transactions, users } from '../../../src/db/schema';
import { today } from '../../../src/domain/dates';
import { createEntry, removeEntry } from '../../../src/server/entries';
import * as S from '../../../src/server/schemas';
import { e2eEnv } from '../env';

export type SplitEntry = { id: string; description: string };

export async function createSplitEntries(tag: string): Promise<SplitEntry[]> {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  try {
    const [user] = await db.select().from(users).where(eq(users.email, e2eEnv.users.rodrigo.email));
    const [cat] = await db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.name, 'Contas da casa'),
          eq(categories.kind, 'EXPENSE'),
          isNull(categories.parentId),
        ),
      );
    const ctx = { db, userId: user!.id, householdId: FOUNDING_HOUSEHOLD_ID, today: today() };
    const out: SplitEntry[] = [];
    for (const [i, amount] of [
      ['1', '12,34'],
      ['2', '56,78'],
    ] as const) {
      const description = `Painel ${tag} ${i}`;
      const { id } = await createEntry(
        ctx,
        S.entryInput.parse({
          kind: 'EXPENSE',
          paid: 'false',
          amount,
          description,
          categoryId: cat!.id,
          paymentMethod: 'PIX',
          date: today(),
        }),
      );
      out.push({ id, description });
    }
    return out;
  } finally {
    await client.end();
  }
}

export async function removeSplitEntries(entries: SplitEntry[]) {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  try {
    const [user] = await db.select().from(users).where(eq(users.email, e2eEnv.users.rodrigo.email));
    for (const e of entries) {
      const [row] = await db.select().from(transactions).where(eq(transactions.id, e.id));
      if (row && row.deletedAt === null)
        await removeEntry(
          { db, userId: user!.id, householdId: FOUNDING_HOUSEHOLD_ID, today: today() },
          e.id,
          row.version,
        );
    }
  } finally {
    await client.end();
  }
}

/**
 * Derruba só a carga do detalhe de uma despesa a pagar: ele lê os cartões de benefícios; a lista, não. `false` desfaz.
 */
export async function breakDetail(broken: boolean) {
  const { client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  const [from, to] = broken ? ['benefit_cards', 'benefit_cards_off'] : ['benefit_cards_off', 'benefit_cards'];
  try {
    await client.unsafe(`alter table if exists ${from} rename to ${to}`);
  } finally {
    await client.end();
  }
}
