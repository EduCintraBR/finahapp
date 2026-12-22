/**
 * "Ocultar valores" ao lançar e pagar, 375px: o campo de valor, os avisos e o olho dentro do painel. A prova principal é que
 * ocultar nunca muda o que é gravado: digitar, ocultar, salvar e conferir os centavos, também no aporte sugerido.
 * Devolve o saldo da conta no fim, para não mudar as specs seguintes.
 */
import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { today } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { pickCategory, typeInto, waitHydrated, withoutReact } from './forms';
import { homePending, openPayment, visibleText } from './home';
import { expectAlvo } from './alvo';
import { login } from './login';
import { expectNoMoney } from './money';

test.describe.configure({ mode: 'serial' });

let page: Page;
const eye = (scope: Page | Locator, name: 'Ocultar valores' | 'Mostrar valores') =>
  scope.getByRole('button', { name, exact: true });
const tag = (field: Locator) => field.evaluate((el) => el.tagName);

async function setHidden(hidden: boolean) {
  await page.goto('/');
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  const button = eye(page, hidden ? 'Ocultar valores' : 'Mostrar valores');
  if (await button.isVisible()) await button.click();
  await expect(eye(page, hidden ? 'Mostrar valores' : 'Ocultar valores')).toBeVisible();
}

/** saldo da conta em centavos, com os valores visíveis */
async function balance() {
  await setHidden(false);
  const text = (await visibleText(page.getByTestId('balance-main'))).trim();
  return Number(text.replace(/\D/g, '')) * (/^[-−]/.test(text) ? -1 : 1);
}

async function post(description: string, cents: number, kind: 'Receita' | 'Despesa', done: boolean) {
  await page.goto('/lancamentos/novo');
  const value = page.getByLabel('Valor', { exact: true });
  await waitHydrated(value);
  await page.getByRole('radio', { name: kind }).click();
  await value.fill(String(cents));
  await page.getByLabel('Descrição').fill(description);
  await pickCategory(page, kind === 'Receita' ? 'Salário CLT' : 'Contas da casa');
  await page.locator('#date').fill(today());
  if (done) await page.getByLabel(kind === 'Receita' ? 'Recebi' : 'Já paguei').check();
  await page.getByRole('button', { name: 'Lançar', exact: true }).click();
  await expect(page).toHaveURL(/\/lancamentos(\?|$)/);
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, e2eEnv.users.rodrigo);
});
test.afterAll(async () => page.close());

test('campo novo: mostra ao digitar, oculta ao sair, revela só por ação e grava o que foi digitado', async () => {
  await setHidden(true);
  await page.goto('/lancamentos/novo');
  const value = page.getByLabel('Valor', { exact: true });
  await waitHydrated(value);
  await value.click();
  await page.keyboard.type('123456');
  await expect(value).toHaveValue('1.234,56');

  await page.getByLabel('Descrição').fill('Compra com valor oculto');
  expect(await tag(value)).toBe('BUTTON');
  await expect(value).toHaveAccessibleName('Valor');
  await expect(value).toHaveAccessibleDescription('valor oculto, ative para mostrar e editar');
  await expectNoMoney(page.locator('main'));

  // foco e dígito não revelam
  await value.focus();
  await page.keyboard.type('9');
  expect(await tag(value)).toBe('BUTTON');
  // Enter revela, com o cursor no fim, e não envia o formulário
  await page.keyboard.press('Enter');
  await expect(value).toBeFocused();
  await expect(value).toHaveValue('1.234,56');
  await page.keyboard.type('7');
  await expect(value).toHaveValue('12.345,67');

  // o olho, com o campo em uso, oculta e mostra sem perder o texto
  await eye(page, 'Mostrar valores').click();
  await expect(value).toHaveValue('12.345,67');
  await value.click();
  await eye(page, 'Ocultar valores').click();
  expect(await tag(value)).toBe('BUTTON');

  await pickCategory(page, 'Contas da casa');
  await page.getByRole('button', { name: 'Lançar', exact: true }).click();
  await expect(page).toHaveURL(/\/lancamentos(\?|$)/);
  const row = page.getByRole('link', { name: /Compra com valor oculto/ });
  await expect(row).toContainText('R$ ••••');
  await row.click();
  await expect(page.getByRole('heading', { name: 'Compra com valor oculto' })).toBeVisible();
  await expectNoMoney(page.locator('main'));
  await eye(page, 'Mostrar valores').click();
  await expect(page.locator('main')).toContainText(/R\$\s12\.345,67/);

  // edição com o valor salvo: oculto ao abrir; salvar sem tocar nele não muda nada
  await eye(page, 'Ocultar valores').click();
  await page.getByRole('button', { name: 'Editar' }).click();
  const form = page.getByRole('dialog', { name: 'Editar lançamento' });
  expect(await tag(form.getByLabel('Valor', { exact: true }))).toBe('BUTTON');
  await form.getByLabel('Descrição').fill('Compra com valor oculto, editada');
  await form.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(form).toBeHidden();
  await page.goto('/lancamentos');
  await eye(page, 'Mostrar valores').click();
  await expect(page.getByRole('link', { name: /valor oculto, editada/ })).toContainText('12.345,67');
});

/** Abre o formulário sem esperar o React. A página chega em partes (loading.tsx): o campo de valor fica escondido até a
 * parte dele chegar, e digitar antes disso perde as teclas (EDU-55). Espera o campo aparecer, como a pessoa espera. */
async function openBeforeReact() {
  await page.goto('/lancamentos/novo', { waitUntil: 'commit' });
  const value = page.getByLabel('Valor', { exact: true });
  await expect(value).toBeVisible();
  await expect(value).not.toHaveAttribute('data-hydrated', 'true');
  return value;
}

test('digitar antes de o React assumir a página não grava um valor 100 vezes maior', async () => {
  await setHidden(true);
  await withoutReact(page, async (release) => {
    const value = await openBeforeReact();
    // sem o React a máscara de centavos não roda: o campo fica somente leitura e o "9990" não entra
    await expect(value).toHaveAttribute('readonly', '');
    await typeInto(value, '9990');
    await expect(value).toHaveValue('');
    await expect(value).not.toHaveAttribute('data-hydrated', 'true');

    release();
    await waitHydrated(value);
    await expect(value).not.toHaveAttribute('readonly');
    await expect(value).toHaveValue('');
    await value.pressSequentially('9990');
    await expect(value).toHaveValue('99,90');
    await page.getByLabel('Descrição').focus();
    expect(await tag(value)).toBe('BUTTON');
  });
});

test('enviar antes de o React assumir a página não grava nada; depois dele, o envio grava', async () => {
  const early = 'Enviado antes do React';
  const late = 'Enviado depois do React';
  /** tudo que sai da página depois de ela abrir: envio de formulário (GET ou POST) e troca de página */
  const sent: string[] = [];
  const onRequest = (request: Request) => {
    if (request.method() !== 'GET' || request.isNavigationRequest())
      sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
  };
  const value = page.getByLabel('Valor', { exact: true });
  const button = page.getByRole('button', { name: 'Lançar' });
  try {
    await withoutReact(page, async (release) => {
      await openBeforeReact();
      page.on('request', onRequest);
      await page.getByLabel('Descrição').pressSequentially(early);
      await expect(value).not.toHaveAttribute('data-hydrated', 'true');
      // o envio é feito pelo React: até ele assumir, nem o toque no botão nem o Enter enviam
      await expect(button).toBeDisabled();
      await button.click({ force: true });
      await page.getByLabel('Descrição').press('Enter');
      release();
      await waitHydrated(value);
      await expect(button).toBeEnabled();
    });
  } finally {
    page.off('request', onRequest);
  }
  expect(sent).toEqual([]);
  expect(new URL(page.url()).search).toBe('');

  // com o React, o mesmo formulário grava
  await page.getByRole('radio', { name: 'Despesa' }).click();
  await value.fill('1234');
  await expect(value).toHaveValue('12,34');
  await page.getByLabel('Descrição').fill(late);
  await pickCategory(page, 'Contas da casa');
  await page.locator('#date').fill(today());
  await button.click();
  await expect(page).toHaveURL(/\/lancamentos(\?|$)/);
  await expect(page.getByRole('link', { name: new RegExp(late) })).toHaveCount(1);
  await expect(page.getByRole('link', { name: new RegExp(early) })).toHaveCount(0);
});

test('painel "Paguei": o olho fica ao lado do X, e o aporte sugerido vai inteiro com a máscara na tela', async () => {
  const before = await balance();
  await post('Saldo para o teste de ocultar', 100_000, 'Receita', true);
  const bal = await balance();
  await post('Conta paga no escuro', bal + 12_345, 'Despesa', false);

  await setHidden(true);
  const dialog = await openPayment(page, await homePending(page, 'Conta paga no escuro'));
  const paid = dialog.getByLabel('Valor pago');
  expect(await tag(paid)).toBe('BUTTON'); // abrir o painel põe o foco no campo e não revela
  await expectNoMoney(dialog);

  // o olho do painel: mesmo estado, anunciado, ao lado do X e sem cobrir o título
  const boxes = await Promise.all(
    [
      eye(dialog, 'Mostrar valores'),
      dialog.getByRole('button', { name: 'Fechar' }),
      dialog.getByRole('heading'),
    ].map(async (l) => (await l.boundingBox())!),
  );
  expectAlvo(boxes[0]!.width);
  expect(boxes[0]!.x + boxes[0]!.width).toBeLessThanOrEqual(boxes[1]!.x);
  expect(await dialog.getByRole('heading').evaluate((h) => getComputedStyle(h).paddingRight)).toBe('80px');
  await eye(dialog, 'Mostrar valores').click();
  const status = page.getByTestId('hide-values-status');
  await expect(status).toHaveText('Valores visíveis.');
  // a região do aviso fica fora da janela, e o Radix a mantém à vista do leitor de tela (só esconde o resto da página)
  expect(await status.evaluate((el) => el.closest('[aria-hidden="true"], [inert]') === null)).toBe(true);
  await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
  await expect(paid).toHaveValue(/,\d{2}$/);
  await eye(dialog, 'Ocultar valores').click();
  await expect(eye(dialog, 'Mostrar valores')).toBeFocused();
  expect(await tag(paid)).toBe('BUTTON');

  // sem saldo: a frase fica, o valor não, e o aviso continua vermelho
  await dialog.getByRole('button', { name: 'Confirmar' }).click();
  const fields = dialog.getByTestId('funding-fields');
  await expect(fields).toContainText('Saldo insuficiente: faltam R$ ••••');
  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText('R$ ••••');
  await expect(alert).toHaveClass(/text-destructive/);
  await expectNoMoney(dialog);
  // o texto original não mudou: mostrar traz o valor de volta
  await eye(dialog, 'Mostrar valores').click();
  await expect(alert).toContainText('123,45');
  await expect(fields.getByLabel('Valor do aporte')).toHaveValue('123,45');
  await eye(dialog, 'Ocultar valores').click();

  await fields.getByLabel('De onde veio').fill('Poupança');
  await dialog.getByRole('button', { name: 'Confirmar' }).click();
  await expect(dialog).toBeHidden();

  // saldo + aporte − conta = 0: o campo oculto foi com o valor certo
  expect(await balance()).toBe(0);
  await page.goto('/lancamentos');
  await expect(page.getByRole('link', { name: /Aporte · Conta paga no escuro/ })).toContainText('123,45');

  // a confirmação que mostra valor tem o próprio olho: ela cobre o do cabeçalho
  await eye(page, 'Ocultar valores').click();
  await page
    .getByRole('link', { name: /Conta paga no escuro/ })
    .filter({ hasNotText: 'Aporte' })
    .click();
  await page.getByRole('button', { name: 'Estornar baixa' }).click();
  const revert = page.getByRole('alertdialog');
  await expect(revert).toContainText('com o valor estimado (R$ ••••');
  await expectNoMoney(revert);
  await eye(revert, 'Mostrar valores').click();
  await expect(revert).toContainText(/estimado \(R\$\s\d/);
  await revert.getByRole('button', { name: 'Voltar' }).click();
  await expect(revert).toBeHidden();

  if (before > 0) await post('Devolve o saldo do teste de ocultar', before, 'Receita', true);
  expect(await balance()).toBe(before);
});
