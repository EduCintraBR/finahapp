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

  await steps(page).getByRole('link', { name: 'Lançar: Lançar a primeira despesa ou receita' }).click();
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
});

test('quem já usava o app não vê nada disso', async ({ page }) => {
  await login(page, e2eEnv.users.rodrigo);
  await expect(steps(page)).toBeHidden();
  await expect(notice(page)).toBeHidden();
});
