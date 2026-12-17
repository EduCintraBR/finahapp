/** EDU-106: Família nova no celular (375 px). "Vamos começar", "Primeiros passos" e o aviso do saldo. */
import { expect, test, type Page } from '@playwright/test';
import { addDays, monthStart, today } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { pickCategory, waitHydrated } from './forms';
import { login } from './login';
import {
  createNewHousehold,
  dropNewHousehold,
  newPerson,
  openingBalance,
  resetNewHousehold,
} from './primeiro-passo-seed';

test.describe.configure({ mode: 'serial' });
test.beforeAll(createNewHousehold);
test.beforeEach(resetNewHousehold);
test.afterAll(dropNewHousehold);

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const steps = (page: Page) => page.getByRole('region', { name: 'Primeiros passos' });
const notice = (page: Page) => page.getByText('Saldo inicial não informado.');
const amount = (page: Page) => page.getByLabel('Saldo na conta');
const saveButton = (page: Page) => page.getByRole('button', { name: 'Salvar saldo' });

const enter = async (page: Page) => {
  await login(page, newPerson, { heading: 'Vamos começar' });
  await waitHydrated(amount(page));
};
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

test('erros ficam no campo, o que foi digitado continua, e salvar leva ao Início', async ({ page }) => {
  await enter(page);
  await expect(heading(page, 'Início')).toBeHidden();
  await expect(steps(page)).toBeHidden();
  await expect(amount(page)).toHaveValue('');
  await noSideScroll(page);

  // vazio e data futura: cada erro no seu campo
  await page.getByLabel('A partir de').fill(addDays(today(), 1));
  await saveButton(page).click();
  await expect(page.getByText('Informe o saldo. Se a conta está zerada, digite 0,00.')).toBeVisible();
  await expect(page.getByText('Escolha hoje ou um dia que já passou.')).toBeVisible();
  await expect(amount(page)).toHaveAttribute('aria-invalid', 'true');
  await noSideScroll(page);

  // sem internet: faixa acima do botão, sem perder o que foi digitado
  await page.getByLabel('A partir de').fill(monthStart(today()));
  await amount(page).pressSequentially('12000');
  await page.getByLabel('O saldo está negativo').check();
  await page.context().setOffline(true);
  await saveButton(page).click();
  await expect(
    page.getByText('Não foi possível salvar o saldo. Confira a internet e tente de novo.'),
  ).toBeVisible();
  await page.context().setOffline(false);
  await expect(amount(page)).toHaveValue('120,00');
  await expect(page.getByLabel('O saldo está negativo')).toBeChecked();
  expect(await openingBalance()).toEqual({ cents: 0, date: today() });

  await saveButton(page).click();
  await expect(heading(page, 'Início')).toBeVisible();
  await expect(heading(page, 'Início')).toBeFocused(); // a tela trocou: o foco vai para o título novo
  expect(await openingBalance()).toEqual({ cents: -12_000, date: monthStart(today()) });
  await expect(notice(page)).toBeHidden();
  await expect(steps(page).getByRole('listitem').first()).toContainText('Feito');
  await noSideScroll(page);
});

test('0,00 vale como saldo informado; o primeiro lançamento encerra os passos', async ({ page }) => {
  await enter(page);
  await amount(page).pressSequentially('0');
  await saveButton(page).click();
  await expect(steps(page)).toBeVisible();
  await expect(notice(page)).toBeHidden();

  await steps(page).getByRole('link', { name: 'Lançar a primeira despesa ou receita' }).click();
  await page.getByRole('radio', { name: 'Receita' }).click();
  await waitHydrated(page.locator('#amount'));
  await page.locator('#amount').pressSequentially('1000');
  await page.getByLabel('Descrição').fill('Receita nova');
  await pickCategory(page, 'Outras receitas');
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).not.toHaveURL(/\/lancamentos\/novo/);
  await page.goto('/');
  await expect(heading(page, 'Início')).toBeVisible();
  await expect(steps(page)).toBeHidden();
});

test('"Agora não" avisa no saldo e "Dispensar" tira só os passos', async ({ page }) => {
  await enter(page);
  await page.getByRole('button', { name: 'Agora não' }).click();
  await expect(heading(page, 'Início')).toBeVisible();
  await expect(notice(page)).toBeVisible();
  await expect(steps(page).getByRole('listitem')).toHaveCount(4);
  await noSideScroll(page);

  // vale no aparelho, também depois de recarregar
  await page.reload();
  await expect(steps(page)).toBeVisible();

  await steps(page).getByRole('button', { name: 'Dispensar' }).click();
  await expect(steps(page)).toBeHidden();
  await expect(notice(page)).toBeVisible();

  await page.getByRole('link', { name: 'Informar', exact: true }).click();
  await expect(page).toHaveURL(/\/ajustes#saldo-inicial$/);
  await expect(page.getByLabel('Saldo inicial')).toBeInViewport();

  // o cookie guarda só a escolha, por 30 dias, e "Sair" o apaga
  const choice = async () => (await page.context().cookies()).find((c) => c.name === 'finah-first-step');
  const saved = await choice();
  expect(saved?.value).toBe('dismissed');
  expect(saved!.expires * 1000 - Date.now()).toBeLessThanOrEqual(30 * 86_400_000);
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await choice()).toBeUndefined();

  // o formato antigo, com a Família, não vale: "Vamos começar" volta
  await page
    .context()
    .addCookies([{ name: 'finah-first-step', value: `${crypto.randomUUID()}:later`, url: e2eEnv.baseURL }]);
  await enter(page);
});

test('sem saldo informado, o aporte diz onde informar, e Ajustes aceita saldo negativo pela caixa', async ({
  page,
}) => {
  await enter(page);
  await page.getByRole('button', { name: 'Agora não' }).click();
  await expect(heading(page, 'Início')).toBeVisible();

  // despesa já paga com a conta em 0,00: o aporte continua, com o aviso do saldo inicial
  await page.goto('/lancamentos/novo');
  const value = page.getByLabel('Valor', { exact: true });
  await waitHydrated(value);
  await value.pressSequentially('1000');
  await page.getByLabel('Descrição').fill('Conta sem saldo');
  await pickCategory(page, 'Mercado');
  await page.getByLabel('Já paguei').check();
  await page.getByRole('button', { name: 'Lançar' }).click();
  const fields = page.getByTestId('funding-fields');
  await expect(fields).toContainText('Saldo insuficiente: faltam R$ 10,00 na conta.');
  await expect(fields).toContainText(
    'O saldo inicial ainda não foi informado. Informe em Ajustes, em Conta principal. Ao sair desta tela, o que você digitou não fica salvo.',
  );
  await noSideScroll(page);

  await fields.getByRole('link', { name: 'Ajustes, em Conta principal' }).click();
  await expect(page).toHaveURL(/\/ajustes#saldo-inicial$/);
  const field = page.getByLabel('Saldo inicial');
  await waitHydrated(field);
  await expect(page.getByText(/^Use o saldo no começo do dia \d{2}\/\d{2}, antes/)).toBeVisible();
  await field.fill('');
  await field.pressSequentially('12000');
  await page.getByLabel('O saldo está negativo').check();
  await page.getByRole('button', { name: 'Salvar saldo inicial' }).click();
  await expect(page.getByText('Saldo inicial atualizado.')).toBeVisible();
  expect(await openingBalance()).toEqual({ cents: -12_000, date: today() });
  await noSideScroll(page);

  await page.reload();
  await waitHydrated(field);
  await expect(field).toHaveValue('120,00');
  await expect(page.getByLabel('O saldo está negativo')).toBeChecked();
});

test('quem já usava o app não vê nada disso', async ({ page }) => {
  await login(page, e2eEnv.users.eduardo);
  await expect(steps(page)).toBeHidden();
  await expect(notice(page)).toBeHidden();
});
