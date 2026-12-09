/**
 * Massa fictícia da varredura "Ocultar valores" (EDU-8). Só dados inventados, com o prefixo "QA Ocultar", gravados pelos
 * serviços do próprio app e desfeitos no fim. Valores sentinela: ver SENTINELS em ocultar-valores-detector.ts.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { createDb } from '../../src/db/client';
import { bankAccounts, categories, transactions, users } from '../../src/db/schema';
import { today } from '../../src/domain/dates';
import { archiveCard, createCard } from '../../src/server/cards';
import { createCardPurchase, deleteCardPurchase } from '../../src/server/card-purchases';
import { createEntry, removeEntry } from '../../src/server/entries';
import * as S from '../../src/server/schemas';
import { e2eEnv } from './env';

/** Texto livre da pessoa: exceção combinada com o CEO (fica visível na 1ª versão). Só este texto exato é isento. */
export const FREE_TEXT = 'QA Ocultar texto livre Parcela R$ 300,00';

export type OcultarIds = {
  entry: string;
  card: string;
  invoice: string;
  plan: string;
  entries: string[];
  /** saldo inicial antes de a conta ficar negativa: a limpeza o devolve */
  account: { id: string; openingBalanceCents: number };
};

async function context() {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  const [user] = await db.select().from(users).where(eq(users.email, e2eEnv.users.eduardo.email));
  return { db, client, ctx: { db, userId: user!.id, today: today() } };
}

export async function seedOcultar(): Promise<OcultarIds> {
  const { db, client, ctx } = await context();
  try {
    const [category] = await db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.name, 'Contas da casa'),
          eq(categories.kind, 'EXPENSE'),
          isNull(categories.parentId),
        ),
      );
    const [income] = await db
      .select()
      .from(categories)
      .where(and(eq(categories.kind, 'INCOME'), isNull(categories.parentId), isNull(categories.archivedAt)));
    const entry = async (description: string, amount: string, kind: 'EXPENSE' | 'INCOME', paid: boolean) =>
      (
        await createEntry(
          ctx,
          S.entryInput.parse({
            kind,
            paid: paid ? 'true' : 'false',
            amount,
            description,
            categoryId: (kind === 'INCOME' ? income : category)!.id,
            paymentMethod: 'PIX',
            date: today(),
          }),
        )
      ).id;
    const mercado = await entry('QA Ocultar Mercado', '1.234,56', 'EXPENSE', false);
    const entries = [
      mercado,
      await entry('QA Ocultar Receita', '4.567,89', 'INCOME', true),
      await entry('QA Ocultar Pendente', '4.567,89', 'EXPENSE', false),
      await entry(FREE_TEXT, '310,07', 'EXPENSE', true),
    ];
    const { id: card } = await createCard(
      ctx,
      S.cardInput.parse({
        name: 'QA Ocultar Cartão',
        closingDay: '28',
        dueDay: '5',
        limitTotal: '10.000,00',
      }),
    );
    const purchase = await createCardPurchase(
      ctx,
      S.cardPurchaseInput.parse({
        cardId: card,
        amount: '15.000,00', // acima do limite: "limite estourado"
        installments: '3',
        description: 'QA Ocultar compra parcelada',
        categoryId: category!.id,
        date: today(),
      }),
    );
    // o app não deixa pagar além do saldo sem aporte: a conta fica negativa (sinal e vermelho que a máscara precisa tirar)
    // baixando o saldo inicial, e a limpeza o devolve
    const [account] = await db.select().from(bankAccounts).limit(1);
    await db
      .update(bankAccounts)
      .set({ openingBalanceCents: account!.openingBalanceCents - 500_000_000 })
      .where(eq(bankAccounts.id, account!.id));
    return {
      entry: mercado,
      card,
      invoice: purchase.invoiceId,
      plan: purchase.planId,
      entries,
      account: { id: account!.id, openingBalanceCents: account!.openingBalanceCents },
    };
  } finally {
    await client.end();
  }
}

/** Desfaz o que o seed criou. Falha de limpeza é avisada, não derruba o teste. */
export async function cleanupOcultar(ids: OcultarIds) {
  const { db, client, ctx } = await context();
  try {
    await db
      .update(bankAccounts)
      .set({ openingBalanceCents: ids.account.openingBalanceCents })
      .where(eq(bankAccounts.id, ids.account.id));
    await deleteCardPurchase(ctx, ids.plan).catch((e) => console.warn('limpeza: compra', String(e)));
    await archiveCard(ctx, ids.card).catch((e) => console.warn('limpeza: cartão', String(e)));
    // lançamento criado pelo próprio teste do formulário
    const extra = await db
      .select()
      .from(transactions)
      .where(eq(transactions.description, 'QA Ocultar envio'));
    for (const row of extra)
      if (row.deletedAt === null)
        await removeEntry(ctx, row.id, row.version).catch((e) => console.warn('limpeza: envio', String(e)));
    for (const id of ids.entries) {
      const [row] = await db.select().from(transactions).where(eq(transactions.id, id));
      if (row && row.deletedAt === null)
        await removeEntry(ctx, id, row.version).catch((e) => console.warn('limpeza: lançamento', String(e)));
    }
  } finally {
    await client.end();
  }
}
