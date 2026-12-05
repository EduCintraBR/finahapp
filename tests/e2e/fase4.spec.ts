/**
 * Fase 4 no navegador (375px): Home (caixa do mês, Mensal × Bruto), relatórios e projeção.
 * Roda depois de fase2/fase3 (mesmo banco): os números vêm do que aqueles testes lançaram.
 */
import { expect, test } from '@playwright/test';
import { e2eEnv } from './env';
import { login } from './login';
import { visibleText } from './home';

test.beforeEach(async ({ page }) => {
  await login(page, e2eEnv.users.eduardo);
});

test('Home: caixa do mês, gasto Mensal × Bruto e últimos lançamentos; bate com o relatório', async ({
  page,
}) => {
  await expect(page.getByText(/Saldo atual/)).toBeVisible();
  await expect(page.getByText(/Previsto no fim do mês/)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Gastos por categoria' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Saídas por mês' })).toBeAttached(); // a tabela do gráfico, para leitor de tela
  await expect(page.getByText('Gastos do mês')).toBeVisible();
  await expect(page.getByText('Últimos lançamentos')).toBeVisible();
  // cada opção do ViewSwitch traz o nome, a dica e o total da visão: fica só o valor
  const amountOf = async (testId: string) =>
    /R\$\s[\d.]+,\d{2}/.exec(await visibleText(page.getByTestId(testId)))![0];
  const mensal = await amountOf('spend-monthly');
  const bruto = await amountOf('spend-gross');
  expect(mensal).toMatch(/R\$/);
  await page.screenshot({ path: 'test-results/fase4-home.png', fullPage: true });
  // sem rolagem horizontal em 375px
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await page
    .getByRole('region', { name: 'Gastos do mês' })
    .getByRole('link', { name: 'Ver relatório do mês' })
    .click();
  await expect(page.getByRole('heading', { name: 'Relatórios' })).toBeVisible();
  await expect(page.getByTestId('report-total')).toHaveText(mensal);

  await page.getByRole('tab', { name: 'Bruto (compras)' }).click();
  await expect(page.getByText(/^Gasto Bruto ·/)).toBeVisible();
  await expect(page.getByTestId('report-total')).toHaveText(bruto);
  await expect(page.getByRole('list', { name: 'Gasto por categoria' })).toBeVisible();
  await expect(page.getByText('Evolução · 12 meses')).toBeVisible();
  await expect(page.locator('.recharts-line')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/fase4-relatorios.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('Relatórios: filtro de cartão mostra só o lado cartão', async ({ page }) => {
  await page.goto('/relatorios?visao=bruto');
  // "Filtros" abre um painel; repete o toque até a página hidratar
  const sheet = page.getByRole('dialog', { name: 'Filtrar relatórios' });
  await expect(async () => {
    if (!(await sheet.isVisible())) await page.getByRole('button', { name: 'Filtros' }).click();
    await expect(sheet).toBeVisible({ timeout: 1_000 });
  }).toPass();
  const cardOption = page.getByLabel('Cartão').locator('option').nth(1);
  await page.getByLabel('Cartão').selectOption((await cardOption.getAttribute('value'))!);
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(page).toHaveURL(/cartao=/);
  await expect(page.getByText('Filtros(1)')).toBeVisible();
  // a padaria do fase2 foi na conta (Pix/débito): não aparece com filtro de cartão
  await expect(page.getByRole('list', { name: 'Gasto por categoria' }).getByText('Mercado')).toHaveCount(0);
});

test('Projeção: meses futuros com saldo estimado e navegação', async ({ page }) => {
  await page.goto('/relatorios/projecao');
  await expect(page.getByText(/Saldo estimado no fim de/)).toBeVisible();
  await expect(page.getByTestId('projection-month')).toHaveCount(6);
  await page.getByRole('link', { name: '+ 3 meses' }).click();
  await expect(page.getByTestId('projection-month')).toHaveCount(9);
  await page.screenshot({ path: 'test-results/fase4-projecao.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
