/**
 * Lista de Lançamentos no celular (PLANO-UI, Fase E): resumo do mês com as Saídas (U4 = Saiu + A pagar) e os
 * filtros em botões que abrem um painel, guardados na URL; o detalhe ao lado (D-UI-8) não vale no celular. Só lê:
 * não cria nem altera dados.
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from './env';
import { login } from './login';
import { visibleText } from './home';
import { createSplitEntries, removeSplitEntries } from './dispositivos/split-data';

const cents = (text: string) => {
  const m = text.match(/(−|-)?\s*R\$\s*([\d.]+,\d{2})/);
  if (!m) throw new Error(`sem valor em "${text}"`);
  const v = Number(m[2]!.replace(/\./g, '').replace(',', ''));
  return m[1] ? -v : v;
};
const kpi = async (page: Page, slug: string) => cents(await visibleText(page.getByTestId(`kpi-${slug}`)));

test.beforeEach(async ({ page }) => {
  await login(page, e2eEnv.users.eduardo);
  await page.goto('/lancamentos');
});

test('resumo do mês: Saídas = Saiu + A pagar, e os números são os mesmos da Início', async ({ page }) => {
  // UX-5: no celular os 4 números começam recolhidos atrás de "Ver resumo do mês"
  const toggle = page.getByRole('button', { name: 'Ver resumo do mês' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(page.getByTestId('kpi-saiu')).toBeVisible({ timeout: 1_000 });
  }).toPass();

  const [saiu, aPagar, saidas, entrou] = [
    Math.abs(await kpi(page, 'saiu')),
    Math.abs(await kpi(page, 'a-pagar')),
    Math.abs(await kpi(page, 'saidas')),
    await kpi(page, 'entrou'),
  ];
  expect(saidas).toBe(saiu + aPagar);
  await page.goto('/');
  // na Início e em Lançamentos, as saídas vêm com o sinal "−" (DESIGN.md §4): compara o valor
  expect(Math.abs(await kpi(page, 'saiu'))).toBe(saiu);
  expect(Math.abs(await kpi(page, 'a-pagar'))).toBe(aPagar);
  expect(await kpi(page, 'entrou')).toBe(entrou);
});

test('filtros em botões: escolher no painel muda a URL e a lista; "Limpar filtros" volta', async ({
  page,
}) => {
  const tipo = page.getByRole('button', { name: 'Tipo' });
  await expect(async () => {
    if (!(await page.getByRole('dialog', { name: 'Tipo' }).isVisible())) await tipo.click();
    await expect(page.getByRole('dialog', { name: 'Tipo' })).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await page
    .getByRole('dialog', { name: 'Tipo' })
    .getByRole('link', { name: 'Receitas', exact: true })
    .click();
  await expect(page).toHaveURL(/tipo=INCOME/);
  await expect(page.getByRole('button', { name: 'Tipo: Receitas' })).toBeVisible();
  // só receitas na lista (valores com "+")
  for (const amount of await page
    .locator('main a[href^="/lancamentos/"] [class*="tabular-nums"]')
    .allInnerTexts())
    expect(amount).not.toMatch(/−/);

  await page.getByLabel('Filtros').getByRole('link', { name: 'Limpar filtros' }).click();
  await expect(page).not.toHaveURL(/tipo=/);
  await expect(page.getByRole('button', { name: 'Tipo', exact: true })).toBeVisible();

  // UX-5: "Mais filtros" reúne Meio, De quem é e Quem lançou direto no painel
  const more = page.getByRole('button', { name: 'Mais filtros' });
  await expect(async () => {
    if (!(await page.getByRole('dialog', { name: 'Mais filtros' }).isVisible())) await more.click();
    await expect(page.getByRole('dialog', { name: 'Mais filtros' })).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await page.getByRole('dialog', { name: 'Mais filtros' }).getByRole('link', { name: 'Pix' }).click();
  await expect(page).toHaveURL(/meio=PIX/);
  await expect(page.getByRole('button', { name: 'Mais filtros (1)' })).toBeVisible();
  await page.getByLabel('Filtros').getByRole('link', { name: 'Limpar filtros' }).click();
  await expect(page).not.toHaveURL(/meio=/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('D-UI-8 no celular: tocar abre a tela inteira; link com ?detalhe= mostra o detalhe no lugar da lista', async ({
  page,
}) => {
  const created = await createSplitEntries('celular');
  try {
    await page.goto('/lancamentos');
    const first = page.locator(`main a[data-entry-id="${created[0]!.id}"]`);
    await expect(first).toBeVisible();
    const id = created[0]!.id;
    await first.click();
    await expect(page).toHaveURL(new RegExp(`/lancamentos/${id}\\?voltar=`));
    await expect(page.getByRole('complementary', { name: 'Detalhe do lançamento' })).toHaveCount(0);

    await page.goto(`/lancamentos?detalhe=${id}`);
    const pane = page.getByRole('complementary', { name: 'Detalhe do lançamento' });
    await expect(pane.getByRole('heading', { level: 2 })).toBeVisible();
    await expect(page.locator(`main a[data-entry-id="${id}"]`)).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await pane.getByRole('link', { name: 'Fechar' }).click();
    await expect(page).not.toHaveURL(/detalhe=/);
    await expect(page.locator(`main a[data-entry-id="${id}"]`)).toBeVisible();
  } finally {
    await removeSplitEntries(created);
  }
});
