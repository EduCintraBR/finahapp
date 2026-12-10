/**
 * "Ocultar valores" na Início, nos cartões e nas faturas, 375px. Ocultas, essas telas não têm nenhum valor: nem no texto,
 * nem no que só o leitor de tela ouve. Saldo negativo e limite estourado perdem o sinal e o vermelho; prazo, situação e
 * porcentagem ficam. E adiantar ou editar com a máscara na tela grava o valor certo. Apaga o que cria.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { addMonths, monthStart, toMonthParam, today } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { moreAction, pickCategory, waitHydrated } from './forms';
import { visibleText } from './home';
import { login } from './login';
import { expectNoMoney } from './money';

test.describe.configure({ mode: 'serial' });

const CARD = 'Cartão do teste de ocultar';
const BILL = 'Conta maior que o saldo';
const nextMonth = `/?mes=${toMonthParam(addMonths(monthStart(today()), 1))}`;

let page: Page;
let cardUrl = '';
let invoiceUrl = '';
let purchaseUrl = '';

const main = () => page.locator('main');
const eye = (scope: Page | Locator, name: 'Ocultar valores' | 'Mostrar valores') =>
  scope.getByRole('button', { name, exact: true });
const ready = () => expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
const tag = (field: Locator) => field.evaluate((el) => el.tagName);
const balance = () => page.getByTestId('balance-main');
const limitText = () =>
  main()
    .getByText(/^Passou do limite em R\$/)
    .first();

async function setHidden(hidden: boolean) {
  await page.goto('/');
  await ready();
  const button = eye(page, hidden ? 'Ocultar valores' : 'Mostrar valores');
  if (await button.isVisible()) await button.click();
  await expect(eye(page, hidden ? 'Mostrar valores' : 'Ocultar valores')).toBeVisible();
}

async function openSheet(button: string, title = button) {
  const dialog = page.getByRole('dialog', { name: title });
  await expect(async () => {
    if (!(await dialog.isVisible()))
      await page.getByRole('button', { name: button, exact: true }).click({ timeout: 2_000 });
    await expect(dialog).toBeVisible({ timeout: 1_000 });
  }).toPass();
  return dialog;
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, e2eEnv.users.eduardo);
});
test.afterAll(async () => page.close());

test('prepara um limite estourado e uma conta maior que o saldo, à vista', async () => {
  await setHidden(false);
  const cents = Number((await visibleText(balance())).replace(/\D/g, ''));

  await page.goto('/cartoes/novo');
  await waitHydrated(page.getByLabel('Limite'));
  await page.getByLabel('Nome').fill(CARD);
  await page.getByLabel('Dia do vencimento').fill('20');
  await page.getByLabel('Limite').fill('10000');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page).toHaveURL(/\/cartoes\/[0-9a-f-]{36}$/);
  cardUrl = page.url();

  await page.goto(`/lancamentos/novo?tipo=cartao&cartao=${cardUrl.split('/').pop()}`);
  await pickCategory(page, 'Compras');
  await page.getByLabel('Valor total da compra').fill('15000');
  await page.getByLabel('Parcelas').fill('3');
  await page.getByLabel('Descrição').fill('Compra do teste de ocultar');
  await page.getByRole('button', { name: 'Lançar', exact: true }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\/[0-9a-f-]{36}$/);
  invoiceUrl = page.url();
  await page
    .getByRole('link', { name: /Compra do teste de ocultar/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/cartoes\/compras\//);
  purchaseUrl = page.url();

  await page.goto('/lancamentos/novo');
  await waitHydrated(page.getByLabel('Valor', { exact: true }));
  await page.getByLabel('Valor', { exact: true }).fill(String(cents + 10_000_000));
  await page.getByLabel('Descrição').fill(BILL);
  await pickCategory(page, 'Contas da casa');
  await page.locator('#date').fill(today());
  await page.getByRole('button', { name: 'Lançar', exact: true }).click();
  await expect(page).toHaveURL(/\/lancamentos(\?|$)/);

  // com os valores à vista, o sinal e o vermelho estão lá: o teste seguinte prova que eles saem
  await page.goto(nextMonth);
  await expect(balance()).toHaveText(/^−/);
  await expect(balance()).toHaveClass(/text-destructive/);
  await page.goto(cardUrl);
  await expect(limitText()).toHaveText(/^Passou do limite em R\$\s50,00$/);
  await expect(limitText().locator('..')).toContainText(/Limite R\$\s100,00/);
  // EDU-41: a fatura mostra o mesmo estouro, sem sinal
  await page.goto(invoiceUrl);
  await expect(page.getByTestId('invoice-limit')).toContainText(/Passou do limite em R\$\s50,00/);
});

test('nenhum valor, sinal ou cor nas telas; prazo, situação e porcentagem ficam', async () => {
  await setHidden(true);
  for (const url of ['/', nextMonth, '/cartoes', cardUrl, invoiceUrl, purchaseUrl]) {
    await page.goto(url);
    await ready();
    await expect(main().getByText('R$ ••••', { exact: true }).first(), url).toBeVisible();
    await test.step(url, () => expectNoMoney(main()));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), url).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
  }

  await page.goto(nextMonth);
  await expect(balance()).toHaveText('R$ ••••valor oculto');
  await expect(balance()).not.toHaveClass(/text-destructive/);

  await page.goto(cardUrl);
  await expect(main().getByText('Aberta', { exact: true }).first()).toBeVisible();
  await expect(main().getByRole('img', { name: 'Limite usado: 100%', exact: true })).toBeVisible();
  // o estouro continua dito em palavras, só sem o valor
  await expect(main()).toContainText('Passou do limite em R$ ••••');
  await page.goto(invoiceUrl);
  const limit = page.getByTestId('invoice-limit');
  await expect(limit).toContainText('Limite do cartão hoje');
  await expect(limit).toContainText('Passou do limite em R$ ••••');
  await expect(limit.getByRole('img', { name: 'Limite usado: 100%', exact: true })).toBeVisible();
});

test('Gastos do mês: as colunas dão lugar ao aviso do mesmo tamanho; nome, barra e % ficam', async () => {
  await setHidden(false);
  const panel = page.getByRole('region', { name: 'Gastos do mês' });
  const chart = panel.locator('[data-slot="column-chart"]');
  await panel.getByTestId('spend-gross').click();
  const said = panel.locator('p[aria-live]');
  await expect(said).toContainText(/Bruto: R\$\s\d/);
  const height = (await chart.boundingBox())!.height;

  await eye(page, 'Ocultar valores').click();
  await expect(chart.getByText('Valores ocultos')).toBeVisible();
  await expect(chart.getByText('Saídas por mês')).toBeVisible();
  await expect(chart.locator('table, button')).toHaveCount(0);
  expect(Math.abs((await chart.boundingBox())!.height - height)).toBeLessThanOrEqual(2);
  await expect(panel.getByRole('list', { name: 'Gastos por categoria' })).toContainText(/\d+%/);
  // o resumo já dito ao leitor de tela tinha valores; a troca seguinte sai sem eles
  await expect(said).toBeEmpty();
  await panel.getByTestId('spend-monthly').click();
  await expect(said).toHaveText(/^Mensal\./);
  await expectNoMoney(panel);
});

test('adiantar e editar com a máscara na tela gravam o valor certo', async () => {
  await setHidden(true);
  await page.goto(invoiceUrl);
  const pay = await openSheet('Adiantar fatura');
  const value = pay.getByLabel('Valor a adiantar');
  expect(await tag(value)).toBe('BUTTON');
  await expect(pay).toContainText('Até R$ ••••, o que falta pagar agora');
  await expectNoMoney(pay);

  // acima do que falta: a recusa aparece sem o valor, e o olho da janela o traz de volta
  await value.click();
  await value.fill('99999');
  await pay.getByRole('button', { name: 'Confirmar adiantamento' }).click();
  const error = pay.getByRole('alert');
  await expect(error).toContainText('não pode passar do que falta pagar agora (R$ ••••)');
  await eye(pay, 'Mostrar valores').click();
  await expect(error).toContainText(/R\$\s50,00/);
  await value.fill('2050');
  await eye(pay, 'Ocultar valores').click();
  expect(await tag(value)).toBe('BUTTON');
  await pay.getByRole('button', { name: 'Confirmar adiantamento' }).click();
  await expect(pay).toBeHidden();

  // editar o cartão e a compra sem tocar no valor
  await page.goto(cardUrl);
  const card = await openSheet('Editar cartão');
  expect(await tag(card.getByLabel('Limite'))).toBe('BUTTON');
  await expectNoMoney(card);
  await card.getByRole('button', { name: 'Salvar cartão' }).click();
  await expect(card).toBeHidden();

  await page.goto(purchaseUrl);
  const edit = await openSheet('Editar', 'Editar compra');
  expect(await tag(edit.getByLabel('Valor total'))).toBe('BUTTON');
  await edit.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(edit).toBeHidden();
  const ahead = await openSheet('Antecipar parcelas');
  expect(await tag(ahead.getByLabel('Valor pago'))).toBe('BUTTON');
  await expectNoMoney(ahead);
  await page.keyboard.press('Escape');
  await expect(ahead).toBeHidden();
  await openSheet('Estorno / devolução');
  await expect(eye(page.getByRole('dialog'), 'Mostrar valores')).toBeVisible();

  await setHidden(false);
  await page.goto(invoiceUrl);
  await expect(page.getByTestId('invoice-paid')).toContainText(/R\$\s20,50/);
  await expect(page.getByTestId('invoice-remaining')).toContainText(/R\$\s29,50/);
  await page.goto(cardUrl);
  await expect(limitText().locator('..')).toContainText(/Limite R\$\s100,00/);
  await page.goto(purchaseUrl);
  await expect(main()).toContainText(/R\$\s150,00/);
});

test('apaga o que criou', async () => {
  await page.goto(invoiceUrl);
  await ready();
  await page.getByRole('button', { name: 'Desfazer', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Desfazer adiantamento' }).click();
  await expect(page.getByRole('button', { name: 'Desfazer', exact: true })).toHaveCount(0);

  await page.goto(purchaseUrl);
  const edit = await openSheet('Editar', 'Editar compra');
  await edit.getByRole('button', { name: 'Excluir compra' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click();
  await expect(page).toHaveURL(cardUrl);

  const card = await openSheet('Editar cartão');
  await card.getByRole('button', { name: 'Arquivar cartão' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Arquivar' }).click();
  await expect(page).toHaveURL(/\/cartoes$/);
  // EDU-42: a fatura de um cartão arquivado abre, sem o limite
  await page.goto(invoiceUrl);
  await expect(page.getByRole('region', { name: 'Resumo da fatura' })).toBeVisible();
  await expect(page.getByTestId('invoice-limit')).toHaveCount(0);

  await page.goto('/lancamentos');
  await page.getByRole('link', { name: new RegExp(BILL) }).click();
  await expect(page.getByRole('heading', { name: BILL })).toBeVisible();
  await moreAction(page, 'Excluir');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click();
  await expect(page).toHaveURL(/\/lancamentos(\?|$)/);
  await expect(page.getByRole('link', { name: new RegExp(BILL) })).toHaveCount(0);
});
