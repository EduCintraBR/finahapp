/**
 * Massa fictícia da varredura "Ocultar valores" (EDU-8). Só dados inventados, com o prefixo "QA Ocultar", gravados pelos
 * serviços do próprio app e desfeitos no fim. Valores sentinela: ver SENTINELS em ocultar-valores-detector.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import { FOUNDING_HOUSEHOLD_ID } from '../../src/db/backfill-central';
import { createDb } from '../../src/db/client';
import { bankAccounts, benefitWallets, categories, transactions, users } from '../../src/db/schema';
import { addMonths, diffMonths, monthStart, today } from '../../src/domain/dates';
import { importAccountStatement } from '../../src/server/account-imports';
import { createCategory } from '../../src/server/categories';
import { refundPurchase } from '../../src/server/invoice-ops';
import {
  createBenefitCard,
  createBenefitSpend,
  deleteBenefitSpend,
  endBenefitCard,
} from '../../src/server/benefits';
import { setBudget, stopBudget } from '../../src/server/budgets';
import { createLoan, deleteLoan } from '../../src/server/loans';
import { createTemplate, deleteTemplate } from '../../src/server/recurring';
import { archiveCard, createCard } from '../../src/server/cards';
import { createCardPurchase, deleteCardPurchase } from '../../src/server/card-purchases';
import { createEntry, removeEntry } from '../../src/server/entries';
import * as S from '../../src/server/schemas';
import { e2eEnv } from './env';

/** Texto livre da pessoa: exceção combinada com o CEO (fica visível na 1ª versão). Só este texto exato é isento. */
export const FREE_TEXT = 'QA Ocultar texto livre Parcela R$ 300,00';
/** Categoria só da varredura: compra no mês passado e estorno neste, então o total bruto do mês fica negativo. */
export const REFUND_CATEGORY = 'QA Ocultar Estorno';

export type OcultarIds = {
  entry: string;
  card: string;
  invoice: string;
  plan: string;
  entries: string[];
  /** B2 (EDU-10): uma peça de cada tela de planejamento, relatórios e importação */
  loan: string;
  budget: string;
  template: string;
  benefit: string;
  benefitSpend: string;
  batch: string;
  category: string;
  /** saldo e início do controle antes da semente: a limpeza os devolve */
  account: { id: string; openingBalanceCents: number; openingBalanceDate: string };
};

async function context() {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  const [user] = await db.select().from(users).where(eq(users.email, e2eEnv.users.eduardo.email));
  return { db, client, ctx: { db, userId: user!.id, householdId: FOUNDING_HOUSEHOLD_ID, today: today() } };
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
    // a compra estornada é do mês passado: recua o início do controle até o dia 1º dele (a limpeza devolve), para a
    // spec rodar sozinha, sem depender de outra spec que já tenha recuado
    const [account] = await db.select().from(bankAccounts).where(eq(bankAccounts.isPrimary, true));
    const lastMonth = monthStart(addMonths(today(), -1));
    if (account!.openingBalanceDate > lastMonth)
      await db
        .update(bankAccounts)
        .set({ openingBalanceDate: lastMonth })
        .where(eq(bankAccounts.id, account!.id));
    // categoria com total negativo no mês (percentual e cor em /relatorios); o projeto WebKit reaproveita a da 1ª rodada
    const [refundCategory] = await db
      .select()
      .from(categories)
      .where(and(eq(categories.name, REFUND_CATEGORY), eq(categories.kind, 'EXPENSE')));
    const refundCategoryId =
      refundCategory?.id ??
      (await createCategory(ctx, { kind: 'EXPENSE', name: REFUND_CATEGORY, aliases: [] })).id;
    const refunded = await createCardPurchase(
      ctx,
      S.cardPurchaseInput.parse({
        cardId: card,
        amount: '5.432,10',
        installments: '1',
        description: 'QA Ocultar compra estornada',
        categoryId: refundCategoryId,
        date: addMonths(today(), -1),
      }),
    );
    await refundPurchase(
      ctx,
      refunded.planId,
      S.refundInput.parse({
        mode: 'CREDIT_KEEP_INSTALLMENTS',
        amount: '3.210,98',
        refundDate: today(),
        targetInvoiceId: refunded.invoiceId,
      }),
    );
    // B2: empréstimo, orçamento estourado, fixo, benefício com gasto e extrato importado (tudo fictício)
    const nextMonth = addMonths(monthStart(today()), 1);
    const loan = await createLoan(
      ctx,
      S.loanInput.parse({
        name: 'QA Ocultar Empréstimo',
        principal: '4.000,00',
        total: '4.567,89',
        installments: '3',
        receivedDate: today(),
        firstDueDate: addMonths(today(), 1),
      }),
    );
    const budget = await setBudget(
      ctx,
      S.budgetInput.parse({ categoryId: category!.id, amount: '1.000,00', fromMonth: monthStart(today()) }),
    );
    const template = await createTemplate(
      ctx,
      S.templateInput.parse({
        type: 'FIXED',
        direction: 'EXPENSE',
        description: 'QA Ocultar Fixo',
        categoryId: category!.id,
        amount: '310,07',
        dayOfMonth: '15',
        paymentMethod: 'PIX',
        startMonth: monthStart(today()),
      }),
    );
    const benefit = await createBenefitCard(
      ctx,
      S.benefitCardInput.parse({
        name: 'QA Ocultar Benefício',
        creditRule: 'DAY_OF_MONTH',
        creditDay: '5',
        startMonth: nextMonth,
        wallets: [{ name: 'QA Ocultar Carteira', monthlyCredit: '999,99', openingBalance: '1.234,56' }],
      }),
    );
    const [wallet] = await db
      .select()
      .from(benefitWallets)
      .where(eq(benefitWallets.benefitCardId, benefit.id));
    const spend = await createBenefitSpend(
      ctx,
      S.benefitSpendInput.parse({
        walletId: wallet!.id,
        amount: '310,07',
        description: 'QA Ocultar gasto do benefício',
        categoryId: category!.id,
        date: today(),
      }),
    );
    // outro extrato que o das outras specs: FITID próprio e datas trazidas para perto de hoje
    const shift = Math.max(0, diffMonths(today(), '2026-10-18'));
    const ofx = readFileSync(join(process.cwd(), 'tests/fixtures/nubank-account.ofx'), 'utf8')
      .replace(
        /<(DTPOSTED|DTSTART|DTEND|DTASOF)>(\d{4})(\d{2})(\d{2})/g,
        (_, t: string, y: string, m: string, d: string) =>
          `<${t}>${addMonths(`${y}-${m}-${d}`, shift).replace(/-/g, '')}`,
      )
      // FITID único por execução: o app recusa o mesmo arquivo duas vezes e a spec roda em mais de um projeto no mesmo banco
      .replace(/<FITID>1/g, `<FITID>7${Date.now()}`);
    const batch = await importAccountStatement(ctx, {
      fileName: 'qa-ocultar-extrato.ofx',
      bytes: new TextEncoder().encode(ofx),
    });
    // o app não deixa pagar além do saldo sem aporte: a conta fica negativa (sinal e vermelho que a máscara precisa tirar)
    // baixando o saldo inicial, e a limpeza o devolve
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
      loan: loan.id,
      budget: budget.id,
      template: template.id,
      benefit: benefit.id,
      benefitSpend: spend.transactionId,
      batch: batch.batchId,
      category: category!.id,
      account: {
        id: account!.id,
        openingBalanceCents: account!.openingBalanceCents,
        openingBalanceDate: account!.openingBalanceDate,
      },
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
      .set({
        openingBalanceCents: ids.account.openingBalanceCents,
        openingBalanceDate: ids.account.openingBalanceDate,
      })
      .where(eq(bankAccounts.id, ids.account.id));
    // B2: o que dá para desfazer sai; o extrato importado e a compra estornada ficam (o app não os apaga)
    await deleteBenefitSpend(ctx, ids.benefitSpend).catch((e) =>
      console.warn('limpeza: gasto do benefício', String(e)),
    );
    await endBenefitCard(ctx, ids.benefit, monthStart(addMonths(today(), 1))).catch((e) =>
      console.warn('limpeza: benefício', String(e)),
    );
    await deleteTemplate(ctx, ids.template).catch((e) => console.warn('limpeza: fixo', String(e)));
    await stopBudget(ctx, ids.budget, monthStart(today())).catch((e) =>
      console.warn('limpeza: orçamento', String(e)),
    );
    await deleteLoan(ctx, ids.loan).catch((e) => console.warn('limpeza: empréstimo', String(e)));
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
