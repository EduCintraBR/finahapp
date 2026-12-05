/**
 * Início no celular (PLANO-UI U3): a 1ª tela, sem rolar, traz o saldo, a previsão do fim do mês, Entrou, Saiu,
 * A receber e A pagar, tudo acima da barra inferior; os pendentes vêm logo abaixo, só os 3 primeiros até o toque
 * em "Ver todos". Só lê: não cria nem altera dados.
 */
import { expect, test } from '@playwright/test';
import { e2eEnv } from './env';
import { login } from './login';
import { visibleText } from './home';

test.beforeEach(async ({ page }) => {
  await login(page, e2eEnv.users.eduardo);
  await page.goto('/');
});

test('saldo, previsão, Entrou, Saiu, A receber e A pagar na 1ª tela, sem rolar e sem ficar atrás da barra', async ({
  page,
}) => {
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const navTop = (await page.getByRole('navigation', { name: 'Navegação principal' }).boundingBox())!.y;
  // o h1 "Início" é só para leitor de tela (D-UI-1): existe, mas não ocupa a tela
  await expect(page.getByRole('heading', { level: 1, name: 'Início', exact: true })).toBeAttached();
  for (const id of [
    'balance-main',
    'end-of-month',
    'kpi-entrou',
    'kpi-saiu',
    'kpi-a-receber',
    'kpi-a-pagar',
  ]) {
    const el = page.getByTestId(id);
    await expect(el, id).toBeInViewport({ ratio: 1 });
    const box = (await el.boundingBox())!;
    expect(box.y + box.height, `${id} acima da barra inferior`).toBeLessThanOrEqual(navTop);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('pendentes: o total a pagar aparece no título, negativo', async ({ page }) => {
  const region = page.getByRole('region', { name: 'Pendentes' });
  await expect(region).toBeVisible();
  const total = region.getByTestId('pending-total');
  if ((await region.getByRole('listitem').count()) > 0 && (await total.count()) > 0) {
    await expect(total).toHaveText(/^−\sR\$\s[\d.]+,\d{2}$/); // em tinta, com o "−" (o vermelho é só de atraso)
    await expect(total).toBeInViewport();
  }
});

test('pendentes: até 3 na tela; "Ver todos" abre o resto no lugar', async ({ page }) => {
  const region = page.getByRole('region', { name: 'Pendentes' });
  await expect(region).toBeVisible();
  const items = region.getByRole('listitem');
  expect(await items.count()).toBeLessThanOrEqual(3);

  const more = region.getByRole('button', { name: /^Ver todos os \d+ pendentes/ });
  if (await more.isVisible()) {
    const total = Number((await visibleText(more)).match(/\d+/)![0]);
    await expect(async () => {
      if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
      await expect(items).toHaveCount(total, { timeout: 1_000 });
    }).toPass();
    await region.getByRole('button', { name: 'Ver menos' }).click();
    await expect(items).toHaveCount(3);
  }
});
