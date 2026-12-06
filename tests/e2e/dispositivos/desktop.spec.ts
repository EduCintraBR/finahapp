/**
 * @dispositivos — desktop em Chromium 1440×900 (R0c, DESIGN.md §6, §7 e §10): sidebar de 240px com grupos, que
 * recolhe para o trilho de 80px e volta (D96, a escolha fica no aparelho); conteúdo contido em 1216px; atalhos N,
 * [ / ], / e Esc (com retorno do foco e ignorados dentro de campo); sem rolagem lateral. Só navega: não cria dados.
 */
import { expect, test, type Page } from '@playwright/test';
import { addMonths, monthStart, toMonthParam, today } from '../../../src/domain/dates';
import { e2eEnv } from '../env';
import { login } from '../login';

test.describe.configure({ mode: 'serial' });

let page: Page;
const nav = () => page.getByRole('navigation', { name: 'Navegação principal' });
const navWidth = async () => (await nav().boundingBox())!.width;
const panel = () => page.getByRole('dialog', { name: 'Novo lançamento' });

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(150_000);
  page = await browser.newPage();
  // rodando sozinho (--project), o `next dev` ainda está frio: a 1ª hidratação do login pode limpar o que foi
  // digitado; repete o login nesse caso (depois da suíte principal ele entra de primeira)
  await expect(async () => login(page, e2eEnv.users.eduardo)).toPass({ timeout: 120_000 });
});
test.afterAll(async () => page.close());

test('sidebar de 240px com grupos; conteúdo contido em 1216px; sem rolagem lateral', async () => {
  for (const path of ['/', '/lancamentos', '/relatorios', '/cartoes', '/orcamentos']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    expect(await navWidth(), path).toBe(240);
    const content = (await page.locator('main > div').first().boundingBox())!;
    expect(content.width, `${path}: largura do conteúdo`).toBeLessThanOrEqual(1216);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      `${path}: rolagem lateral`,
    ).toBeLessThanOrEqual(0);
  }
  for (const name of [
    'Início',
    'Lançamentos',
    'Relatórios',
    'Cartões',
    'Orçamentos',
    'Importar extrato',
    'Ajustes',
  ])
    await expect(nav().getByRole('link', { name, exact: true })).toBeVisible();
  await expect(nav().getByRole('button', { name: /^Lançar/ })).toBeVisible();
  await expect(nav().getByRole('link', { name: 'Orçamentos', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('Início: Pendentes e Gastos são colunas independentes; a lista longa não empurra os Gastos', async () => {
  await page.goto('/');
  const pending = page.getByRole('region', { name: 'Pendentes' });
  const spend = page.getByRole('region', { name: 'Gastos do mês' });
  await expect(spend).toBeVisible();
  const top = async () => (await spend.boundingBox())!.y + (await page.evaluate(() => window.scrollY));
  const before = await top();
  const pendingBox = (await pending.boundingBox())!;
  expect(pendingBox.x, 'Pendentes na coluna da direita').toBeGreaterThan((await spend.boundingBox())!.x);
  // o banco do E2E pode ter poucos pendentes: alonga a lista como se "Ver todos" abrisse muitos
  await pending.evaluate((el) => (el.style.minHeight = '1600px'));
  expect(await top(), 'os Gastos não descem com a lista').toBe(before);
  // e o que vem depois na coluna da direita (Cartões…) desce para baixo da lista, sem sobrepor
  const cards = page.getByRole('region', { name: 'Cartões' });
  const pendingBottom = (await pending.boundingBox())!.y + 1600;
  expect((await cards.boundingBox())!.y).toBeGreaterThanOrEqual(pendingBottom);
  await pending.evaluate((el) => (el.style.minHeight = ''));
});

test('recolhe para o trilho e expande de novo; a escolha fica no aparelho', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Recolher menu' }).click();
  await expect.poll(navWidth).toBe(80);
  await expect(page.getByRole('button', { name: 'Expandir menu' })).toHaveAttribute('aria-expanded', 'false');
  await expect(nav().getByRole('link', { name: 'Mais', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
  expect(await navWidth()).toBe(80);

  await page.getByRole('button', { name: 'Expandir menu' }).click();
  await expect.poll(navWidth).toBe(240);
  await expect(page.getByRole('button', { name: 'Recolher menu' })).toHaveAttribute('aria-expanded', 'true');
});

test('atalhos: N abre o painel do (+) e Esc fecha devolvendo o foco', async () => {
  await page.goto('/lancamentos');
  const lancar = nav().getByRole('button', { name: /^Lançar/ });
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await lancar.focus();
  await page.keyboard.press('n');
  await expect(panel()).toBeVisible();
  await expect(panel().getByRole('link', { name: /Despesa/ })).toBeFocused();
  // com o painel aberto, os outros atalhos não valem
  await page.keyboard.press(']');
  await expect(page).toHaveURL(/\/lancamentos$/);
  await page.keyboard.press('Escape');
  await expect(panel()).toBeHidden();
  await expect(lancar).toBeFocused();
});

test('atalhos: [ e ] trocam o mês; / vai à busca de Lançamentos; dentro do campo, as teclas são texto', async () => {
  const current = monthStart(today());
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Próximo mês' })).toBeVisible();
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await page.keyboard.press(']');
  await expect(page).toHaveURL(new RegExp(`[?&]mes=${toMonthParam(addMonths(current, 1))}`));
  await page.keyboard.press('[');
  // de volta ao mês atual: o ?mes= sai da URL (espera a navegação antes da próxima tecla)
  await expect(page).not.toHaveURL(/[?&]mes=/);
  await page.keyboard.press('[');
  await expect(page).toHaveURL(new RegExp(`[?&]mes=${toMonthParam(addMonths(current, -1))}`));

  await page.keyboard.press('/');
  await expect(page).toHaveURL(/\/lancamentos/);
  const search = page.getByRole('searchbox', { name: 'Buscar descrição' });
  await expect(search).toBeFocused();
  await page.keyboard.type('n[');
  await expect(search).toHaveValue('n[');
  await expect(panel()).toHaveCount(0);
});
