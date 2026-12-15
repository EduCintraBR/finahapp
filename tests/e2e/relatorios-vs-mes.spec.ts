/**
 * Relatórios, resumo do mês a 375 px (EDU-53): com R$ 1 milhão fictício a mais ou a menos que o mês anterior, nenhum
 * número do resumo ("Gasto", "vs mês" e "Média") corta o valor nem usa reticências, e a página não rola para o lado.
 * A 360 px (EDU-65), o mesmo com o maior valor do critério, R$ 99.999.999,99, no "vs mês" (com seta) e na média.
 * Mede, não só olha: nos 2 temas, com os valores visíveis e ocultos. Os lançamentos fictícios saem no fim, e o início
 * do controle volta ao que era.
 */
import { expect, test, type Page } from '@playwright/test';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { FOUNDING_HOUSEHOLD_ID } from '../../src/db/backfill-central';
import { createDb } from '../../src/db/client';
import { bankAccounts, categories, transactions, users } from '../../src/db/schema';
import { addMonths, monthStart, today, type ISODate } from '../../src/domain/dates';
import { createEntry, removeEntry } from '../../src/server/entries';
import * as S from '../../src/server/schemas';
import { e2eEnv } from './env';
import { login } from './login';

test.describe.configure({ mode: 'serial' });

const COOKIE = 'finah-hide-values';
const DESCRIPTION = 'QA vs mês 1 milhão';
const DESCRIPTION_MAX = 'QA resumo 99 milhões';
/** Valor de 6 ou 7 dígitos (R$ 100.000,00 a R$ 9.999.999,99); no "vs mês" vem depois do "mais"/"menos" do leitor de tela. */
const BIG_DELTA = /R\$\s?(\d\.)?\d{3}\.\d{3},\d{2}/;

let page: Page;
let opening: { id: string; date: ISODate } | null = null;

async function service<T>(
  fn: (ctx: {
    db: ReturnType<typeof createDb>['db'];
    userId: string;
    householdId: string;
    today: ISODate;
  }) => Promise<T>,
) {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  try {
    const [user] = await db.select().from(users).where(eq(users.email, e2eEnv.users.eduardo.email));
    return await fn({ db, userId: user!.id, householdId: FOUNDING_HOUSEHOLD_ID, today: today() });
  } finally {
    await client.end();
  }
}

/** Um gasto fictício na data pedida (pago, para não virar conta atrasada); por padrão, R$ 1.000.000,00. */
const postMillion = (date: ISODate, amount = '1.000.000,00', description = DESCRIPTION) =>
  service(async (ctx) => {
    const [category] = await ctx.db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.name, 'Contas da casa'),
          eq(categories.kind, 'EXPENSE'),
          isNull(categories.parentId),
        ),
      );
    await createEntry(
      ctx,
      S.entryInput.parse({
        kind: 'EXPENSE',
        amount,
        description,
        categoryId: category!.id,
        paymentMethod: 'PIX',
        date,
      }),
    );
  });

const removeMillions = () =>
  service(async (ctx) => {
    const rows = await ctx.db
      .select()
      .from(transactions)
      .where(
        and(
          inArray(transactions.description, [DESCRIPTION, DESCRIPTION_MAX]),
          isNull(transactions.deletedAt),
        ),
      );
    for (const row of rows) await removeEntry(ctx, row.id, row.version);
  });

/** Abre o resumo no tema e no modo pedidos e devolve o texto do "vs mês" (com os valores visíveis). */
async function open(theme: 'dark' | 'light', hidden: boolean, query = '') {
  await page.context().clearCookies({ name: COOKIE });
  if (hidden)
    await page.context().addCookies([{ name: COOKIE, value: '1', url: e2eEnv.baseURL, sameSite: 'Lax' }]);
  await page.evaluate((t) => localStorage.setItem('finah-theme', t), theme);
  await page.goto(`/relatorios?visao=bruto${query}`);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
}

const figures = () => page.getByRole('region', { name: 'Resumo do mês' }).locator('[data-slot="figure"]');

/** Mede cada número do resumo: nada passa da borda do cartão, nada rola por dentro, nenhuma reticência. */
async function expectNothingCut(width = 375) {
  await expect(figures()).toHaveCount(3);
  const problems = await figures().evaluateAll((cards) =>
    cards.flatMap((card) => {
      const [label, value] = [...card.children] as HTMLElement[];
      const nodes = [value!, ...value!.querySelectorAll<HTMLElement>('*')];
      // a linha do valor ocupa a largura útil do cartão (sem o respiro): nada dela pode passar dessa borda
      const right = value!.getBoundingClientRect().right;
      const found: string[] = [];
      if (card.scrollWidth > card.clientWidth) found.push('o cartão rola para o lado');
      if (value!.scrollWidth > value!.clientWidth) found.push('o valor rola para o lado');
      if (Math.max(...nodes.map((n) => n.getBoundingClientRect().right)) > right + 0.5)
        found.push('o valor passa da borda');
      if (nodes.some((n) => getComputedStyle(n).textOverflow === 'ellipsis')) found.push('reticências');
      return found.map((f) => `${label!.textContent}: ${f}`);
    }),
  );
  expect(problems).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await login(page, e2eEnv.users.eduardo);
  // o gasto do mês passado precisa caber no controle: recua o início até o dia 1º dele (devolvido no fim)
  opening = await service(async (ctx) => {
    const [account] = await ctx.db.select().from(bankAccounts).where(eq(bankAccounts.isPrimary, true));
    const lastMonth = monthStart(addMonths(today(), -1));
    if (account!.openingBalanceDate > lastMonth)
      await ctx.db
        .update(bankAccounts)
        .set({ openingBalanceDate: lastMonth })
        .where(eq(bankAccounts.id, account!.id));
    return { id: account!.id, date: account!.openingBalanceDate };
  });
});

test.afterAll(async () => {
  await removeMillions().catch((e) => console.warn('limpeza: lançamentos', String(e)));
  if (opening)
    await service((ctx) =>
      ctx.db
        .update(bankAccounts)
        .set({ openingBalanceDate: opening!.date })
        .where(eq(bankAccounts.id, opening!.id)),
    );
  await page.evaluate(() => localStorage.removeItem('finah-theme')).catch(() => {});
  await page.close();
});

for (const [name, date] of [
  ['R$ 1 milhão a mais que o mês anterior', () => today()],
  ['R$ 1 milhão a menos que o mês anterior', () => addMonths(today(), -1)],
] as const)
  test(`resumo a 375 px, ${name}: valor inteiro nos 2 temas, visível e oculto`, async () => {
    await removeMillions();
    await postMillion(date());
    await open('dark', false);
    // o cenário é o pior caso de verdade: 6 ou 7 dígitos no valor do "vs mês" (não no apoio, que também traz o milhão)
    await expect(figures().nth(1).locator(':scope > span').nth(1)).toHaveText(BIG_DELTA);
    // e o percentual do apoio (de 2 a 3 dígitos a menos; com o mês anterior pequeno, vários dígitos a mais)
    await expect(figures().nth(1)).toContainText(
      date() === today() ? /% a mais|no mês anterior/ : /\d{2,3}% a menos/,
    );
    for (const theme of ['dark', 'light'] as const)
      for (const hidden of [false, true]) {
        await open(theme, hidden);
        await expectNothingCut();
        // oculto, nada de tamanho calculado no HTML: o style entregaria a grandeza do valor
        if (hidden)
          await expect(
            page.getByRole('region', { name: 'Resumo do mês' }).locator('[style*="cqi"]'),
          ).toHaveCount(0);
      }
  });

test('resumo a 360 px, R$ 99.999.999,99 no "vs mês" e na média: valor inteiro nos 2 temas, visível e oculto', async () => {
  await removeMillions();
  // um mês daqui a 5 anos, sem nenhum dado da suíte: o gasto fica no mês anterior e é o único do histórico, então o
  // "vs mês" é R$ 99.999.999,99 a menos (seta para baixo) e a média é exatamente R$ 99.999.999,99
  const month = monthStart(addMonths(today(), 60));
  await postMillion(addMonths(month, -1), '99.999.999,99', DESCRIPTION_MAX);
  await page.setViewportSize({ width: 360, height: 800 });
  try {
    const query = `&mes=${month.slice(0, 7)}`;
    await open('dark', false, query);
    await expect(figures().nth(1).locator(':scope > span').nth(1)).toHaveText(
      /menos\s*R\$\s?99\.999\.999,99$/,
    );
    await expect(figures().nth(1).locator('svg')).toHaveCount(1);
    await expect(figures().nth(2)).toContainText('Média de 1 mês');
    await expect(figures().nth(2).locator(':scope > span').nth(1)).toHaveText(/^R\$\s?99\.999\.999,99$/);
    for (const theme of ['dark', 'light'] as const)
      for (const hidden of [false, true]) {
        await open(theme, hidden, query);
        await expectNothingCut(360);
        if (hidden)
          await expect(
            page.getByRole('region', { name: 'Resumo do mês' }).locator('[style*="cqi"]'),
          ).toHaveCount(0);
      }
  } finally {
    await page.setViewportSize({ width: 375, height: 812 });
  }
});
