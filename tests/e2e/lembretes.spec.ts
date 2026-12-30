/**
 * Lembretes da Início (EDU-61/62/63): atrasadas, vencem hoje e faturas em até 3 dias, logo abaixo do previsto. Massa
 * fictícia com o prefixo "QA Lembrete", gravada pelos serviços do app e desfeita no fim. As datas são acertadas por SQL
 * (a conta do e2e abre no dia 1 do mês, e a fatura precisa vencer daqui a 2 dias). Outras specs podem deixar pendentes
 * vencidos no banco: os testes procuram só os itens daqui, sem contar o total de cada linha.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { and, eq, isNull } from 'drizzle-orm';
import { FOUNDING_HOUSEHOLD_ID } from '../../src/db/backfill-central';
import { createDb } from '../../src/db/client';
import { categories, transactions, users } from '../../src/db/schema';
import { addDays, addMonths, monthStart, today, toMonthParam } from '../../src/domain/dates';
import { createCardPurchase, deleteCardPurchase } from '../../src/server/card-purchases';
import { archiveCard, createCard } from '../../src/server/cards';
import { createEntry, removeEntry } from '../../src/server/entries';
import * as S from '../../src/server/schemas';
import { e2eEnv } from './env';
import { login } from './login';
import { expectNoMoney } from './money';

test.describe.configure({ mode: 'serial' });

const MASK = 'R$ ••••';
let ids: { late: string; water: string; gas: string; card: string; plan: string; invoice: string };

async function context() {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  const [user] = await db.select().from(users).where(eq(users.email, e2eEnv.users.rodrigo.email));
  return { db, client, ctx: { db, userId: user!.id, householdId: FOUNDING_HOUSEHOLD_ID, today: today() } };
}

test.beforeAll(async () => {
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
    const bill = async (description: string, amount: string) =>
      (
        await createEntry(
          ctx,
          S.entryInput.parse({
            kind: 'EXPENSE',
            paid: 'false',
            amount,
            description,
            categoryId: category!.id,
            paymentMethod: 'PIX',
            date: today(),
          }),
        )
      ).id;
    const late = await bill('QA Lembrete Luz', '123,45');
    const water = await bill('QA Lembrete Água', '67,89');
    const gas = await bill('QA Lembrete Gás', '45,67');
    const yesterday = addDays(today(), -1);
    await client`update transactions set transaction_date = ${yesterday}::date, due_date = ${yesterday}::date
      where id = ${late}`;
    const { id: card } = await createCard(
      ctx,
      S.cardInput.parse({
        name: 'QA Lembrete Cartão',
        closingDay: '28',
        dueDay: '5',
        limitTotal: '5.000,00',
      }),
    );
    const purchase = await createCardPurchase(
      ctx,
      S.cardPurchaseInput.parse({
        cardId: card,
        amount: '250,00',
        installments: '1',
        description: 'QA Lembrete compra',
        categoryId: category!.id,
        date: today(),
      }),
    );
    const due = addDays(today(), 2);
    await client`update invoices set due_date = ${due}::date, closing_date = ${addDays(due, -7)}::date,
      reference_month = ${monthStart(due)}::date where id = ${purchase.invoiceId}`;
    ids = { late, water, gas, card, plan: purchase.planId, invoice: purchase.invoiceId };
  } finally {
    await client.end();
  }
});

test.afterAll(async () => {
  if (!ids) return;
  const { db, client, ctx } = await context();
  try {
    await deleteCardPurchase(ctx, ids.plan).catch((e) => console.warn('limpeza: compra', String(e)));
    await archiveCard(ctx, ids.card).catch((e) => console.warn('limpeza: cartão', String(e)));
    for (const id of [ids.late, ids.water, ids.gas]) {
      const [row] = await db.select().from(transactions).where(eq(transactions.id, id));
      if (row && row.deletedAt === null)
        await removeEntry(ctx, id, row.version).catch((e) => console.warn('limpeza: lançamento', String(e)));
    }
  } finally {
    await client.end();
  }
});

const region = (page: Page) => page.getByRole('region', { name: 'Lembretes' });
const ready = (page: Page) => expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);

/** Abre a linha de vários itens (se for uma) e devolve o link do item. */
async function itemLink(row: Locator, name: string) {
  const details = row.locator('details');
  if ((await details.count()) > 0 && (await details.getAttribute('open')) === null)
    await row.locator('summary').click();
  return row.getByRole('link', { name: new RegExp(name) });
}

test.beforeEach(async ({ page }) => {
  await login(page, e2eEnv.users.rodrigo);
  await page.goto('/');
  await ready(page);
});

test('atrasada, vence hoje e fatura em 2 dias, nesta ordem, logo abaixo do previsto; cada item leva à sua tela', async ({
  page,
}) => {
  const box = region(page);
  await expect(box).toBeVisible();
  await expect(box.getByRole('heading', { name: 'Lembretes' })).toHaveClass(/sr-only/);
  await expect(box.locator('[role=alert], [aria-live]')).toHaveCount(0);
  const keys = await box
    .locator('[data-testid^="reminder-"]')
    .evaluateAll((els) => els.map((e) => e.dataset.testid));
  expect(keys).toEqual(['reminder-late', 'reminder-today', 'reminder-soon']);

  // a fatura sozinha: a linha é o link, com "Vence dd/mm" (ou "Vence amanhã" não: são 2 dias)
  const [, mm, dd] = addDays(today(), 2).split('-');
  const soon = box.getByTestId('reminder-soon');
  await expect(soon).toContainText(`Vence ${dd}/${mm}`);
  const invoice = await itemLink(soon, 'Fatura QA Lembrete Cartão');
  await expect(invoice).toHaveAttribute('href', `/cartoes/faturas/${ids.invoice}`);

  // as duas contas de hoje: linha com a contagem, que abre no lugar
  const todayRow = box.getByTestId('reminder-today');
  await expect(todayRow).toContainText(/Vence(m)? hoje/);
  const water = await itemLink(todayRow, 'QA Lembrete Água');
  await expect(water).toBeVisible();
  await expect(water).toHaveAttribute('href', `/lancamentos/${ids.water}?voltar=%2F`);
  await expect(todayRow.getByRole('link', { name: /QA Lembrete Gás/ })).toBeVisible();

  const late = await itemLink(box.getByTestId('reminder-late'), 'QA Lembrete Luz');
  await expect(late).toContainText(/R\$\s123,45/);
  await late.click();
  await expect(page).toHaveURL(new RegExp(`/lancamentos/${ids.late}`));
});

test('teclado: o Tab sai do previsto para os lembretes; Enter abre e fecha a linha de vários itens', async ({
  page,
}) => {
  const box = region(page);
  await expect(page.getByTestId('end-of-month')).toBeVisible(); // com o esqueleto na tela, o link não recebe foco
  await page.getByTestId('end-of-month').focus();
  await page.keyboard.press('Tab');
  await expect(box.getByTestId('reminder-late').locator('a, summary').first()).toBeFocused();

  const summary = box.getByTestId('reminder-today').locator('summary');
  await expect(summary).toBeVisible(); // as duas contas de hoje: sempre vários itens
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(box.getByTestId('reminder-today').locator('details')).toHaveAttribute('open', '');
  await page.keyboard.press('Tab');
  await expect(box.getByTestId('reminder-today').getByRole('link').first()).toBeFocused();
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(box.getByTestId('reminder-today').locator('details')).not.toHaveAttribute('open', '');
});

test('valores ocultos: "R$ ••••" em todo valor, inclusive a soma; nenhum valor na tela nem no leitor de tela', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Ocultar valores' }).click();
  const box = region(page);
  await expect(box.getByTestId('reminder-today')).toContainText(MASK);
  await expectNoMoney(box); // fechado: a soma e o texto escondido dos itens
  for (const row of await box.locator('details').all()) await row.locator('summary').click();
  await expectNoMoney(box); // aberto: cada item
  const tree = await box.ariaSnapshot();
  expect(tree).not.toMatch(/\d,\d{2}|R\$\s*\d/);
  await expect(box.getByRole('link', { name: /QA Lembrete Água/ })).toContainText(MASK);
});

test('outro mês: sem lembretes', async ({ page }) => {
  await page.goto(`/?mes=${toMonthParam(addMonths(monthStart(today()), 1))}`);
  await expect(page.getByTestId('end-of-month')).toBeVisible();
  await expect(page.getByTestId('reminders')).toHaveCount(0);
});
