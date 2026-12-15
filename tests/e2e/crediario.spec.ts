/**
 * Crediário no navegador (375px, D73): cadastro com prazo da 1ª fatura, compra parcelada com valor da compra e
 * total com juros (prévia do acréscimo), detalhe com os juros e limite descontando o total.
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from './env';
import { pickCategory } from './forms';
import { login } from './login';

test.describe.configure({ mode: 'serial' });

let page: Page;
let storeUrl = '';
let purchaseUrl = '';

const brl = (v: string) => new RegExp(`R\\$\\s${v.replace(/\./g, '\\.')}`);
const noHorizontalScroll = async () =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, e2eEnv.users.eduardo);
});
test.afterAll(async () => page.close());

test('cadastrar crediário: prazo da 1ª fatura e fechamento antes do vencimento', async () => {
  await page.goto('/cartoes');
  await page.getByRole('region', { name: 'Crediários' }).getByRole('link', { name: 'Crediário' }).click();
  await expect(page.getByRole('heading', { name: 'Novo crediário' })).toBeVisible();
  await expect(page.getByLabel('Prazo da 1ª fatura')).toHaveValue('40');
  await expect(page.getByLabel('Fecha antes do vencimento')).toHaveValue('7');
  await expect(page.getByLabel('Dia do fechamento')).toHaveCount(0);
  await page.getByLabel('Nome').fill('Shopee Parcelado');
  await page.getByLabel('Limite').fill('65000'); // máscara de centavos primeiro
  await expect(page.getByLabel('Limite')).toHaveValue('650,00');
  await noHorizontalScroll();
  await page.getByRole('button', { name: 'Cadastrar crediário' }).click();

  await expect(page).toHaveURL(/\/cartoes\/[0-9a-f-]{36}$/);
  storeUrl = page.url();
  await expect(page.getByText(/1ª fatura vence 40 dias após a compra, fecha 7 dias antes/)).toBeVisible();
  await expect(page.getByText(/^Disponível/).first()).toContainText(brl('650,00'));
  await expect(page.getByRole('link', { name: 'Importar fatura (OFX)' })).toHaveCount(0);
  await noHorizontalScroll();
});

test('compra parcelada com juros: valor da compra, total a pagar e prévia do acréscimo', async () => {
  await page.goto(storeUrl);
  await page.getByRole('link', { name: 'Lançar compra' }).click();
  await expect(page).toHaveURL(/tipo=cartao&cartao=/);
  await page.getByLabel('Valor da compra').fill('10000');
  await expect(page.getByLabel('Valor da compra')).toHaveValue('100,00');
  await page.getByLabel('Parcelas').fill('3');
  await page.getByLabel('Total a pagar').fill('11500');
  await expect(page.getByText(/1ª de R\$\s38,34 \+ 2× de R\$\s38,33/)).toBeVisible();
  await expect(page.getByText(/Acréscimo de R\$\s15,00 \(15,00%, ~\d+,\d{2}% ao mês\)/)).toBeVisible();
  await page.getByLabel('Descrição').fill('Fone');
  await pickCategory(page, 'Compras');
  await noHorizontalScroll();
  await page.getByRole('button', { name: 'Lançar' }).click();

  await expect(page).toHaveURL(/\/cartoes\/faturas\//);
  // EDU-41: o limite de hoje na fatura, com o nome do crediário e o número da tela dele
  const limit = page.getByTestId('invoice-limit');
  await expect(limit).toContainText('Limite do crediário hoje');
  await expect(limit).toContainText(brl('535,00'));
  await page.getByRole('link', { name: /Fone/ }).first().click();
  await expect(page).toHaveURL(/\/cartoes\/compras\//);
  purchaseUrl = page.url();
  const interest = page.getByTestId('purchase-interest');
  await expect(interest).toContainText(brl('100,00'));
  await expect(interest).toContainText('15,00%');
  await expect(interest).toContainText(/ao mês/);
  await noHorizontalScroll();
});

test('o limite desconta o total com juros e a página mostra os juros das compras', async () => {
  await page.goto(storeUrl);
  await expect(page.getByText(/^Disponível/).first()).toContainText(brl('535,00'));
  await expect(page.getByText(/Juros nas compras/)).toContainText(brl('15,00'));
  await page.goto('/cartoes');
  await expect(
    page.getByRole('region', { name: 'Crediários' }).getByRole('link', { name: /Shopee Parcelado/ }),
  ).toBeVisible();
});

test('sem total, a compra no crediário fica sem juros', async () => {
  await page.goto(storeUrl);
  await page.getByRole('link', { name: 'Lançar compra' }).click();
  await page.getByLabel('Valor da compra').fill('2000');
  await page.getByLabel('Descrição').fill('Capinha');
  await pickCategory(page, 'Compras');
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\//);
  await page.goto(storeUrl);
  await expect(page.getByText(/^Disponível/).first()).toContainText(brl('515,00'));
});

test('corrigir o vencimento de uma fatura vale para todas as faturas do crediário', async () => {
  await page.goto(storeUrl);
  const tiles = page.getByRole('link', { name: /^Fatura de / });
  await expect(tiles.first()).toBeVisible(); // count() não espera: sem isto, conta 0 com o esqueleto na tela
  const total = await tiles.count();
  expect(total).toBeGreaterThanOrEqual(3); // a compra em 3× tem 3 faturas
  await tiles.first().click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\//);

  // "Corrigir o vencimento" abre um painel; repete o toque até a página hidratar
  const sheet = page.getByRole('dialog', { name: 'Vencimento da fatura' });
  await expect(async () => {
    if (!(await sheet.isVisible())) {
      await page.getByRole('button', { name: 'Corrigir o vencimento desta fatura' }).click();
    }
    await expect(sheet).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(sheet.getByLabel('Valer também para as próximas faturas')).toBeChecked();
  const current = await sheet.getByLabel('Vencimento').inputValue();
  const day = current.endsWith('-15') ? '16' : '15';
  await sheet.getByLabel('Vencimento').fill(`${current.slice(0, 8)}${day}`);
  await expect(sheet.getByTestId('due-day-summary')).toContainText(`todo dia ${day} e fecham 7 dias antes`);
  await sheet.getByRole('button', { name: 'Salvar datas' }).click();
  await expect(page.getByText(/Datas atualizadas/)).toBeVisible();

  await page.goto(storeUrl);
  const due = page.getByText(new RegExp('^(Vence|Venceu) ' + day + '/[0-9]{2}'));
  await expect(due).toHaveCount(total);
  await noHorizontalScroll();
});

test('valores ocultos: depois de uma recusa do servidor, reenviar grava o que foi digitado', async () => {
  await page.goto(purchaseUrl);
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar compra' });
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const original = sheet.getByLabel('Valor da compra');
  const total = sheet.getByLabel('Total a pagar');
  const save = sheet.getByRole('button', { name: 'Salvar', exact: true });

  // total (90,00) menor que o valor da compra (100,00): o servidor recusa
  await total.click();
  await total.fill('9000');
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('não pode ser menor que o valor da compra');
  await expect(total).toHaveAttribute('data-slot', 'money-masked');

  // corrige só o outro campo: o total vai de novo sem ninguém mexer nele
  await original.click();
  await original.fill('8000');
  await save.click();
  await expect(sheet).toBeHidden();

  await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
  await expect(page.getByTestId('purchase-interest')).toContainText(brl('80,00'));
  await page.goto(storeUrl);
  // 650,00 − 90,00 (antes 115,00) − 20,00 da outra compra
  await expect(page.getByText(/^Disponível/).first()).toContainText(brl('540,00'));
});
