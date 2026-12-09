/**
 * Página 404 (EDU-28, item 11): o mesmo estado nos dois casos, com o botão "Voltar ao início".
 * - Item que não existe numa página do app (`notFound()` dentro de `(app)`): o layout do app continua, com o menu.
 * - URL que não existe: cai no `not-found.tsx` da raiz, sem o layout do app, então sem menu.
 * Só navega: não cria nem altera dados.
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from './env';
import { login } from './login';

test.describe.configure({ mode: 'serial' });

let page: Page;
const nav = () => page.getByRole('navigation', { name: 'Navegação principal' });
const state = () => page.getByTestId('not-found-state');

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, e2eEnv.users.eduardo);
});
test.afterAll(async () => page.close());

async function backHome() {
  await state().getByRole('link', { name: 'Voltar ao início' }).click();
  await expect(page).toHaveURL(new URL('/', e2eEnv.baseURL).href);
  await expect(state()).toHaveCount(0);
}

test('item inexistente numa página do app: 404 com o menu na tela', async () => {
  // sem conferir o status: com o loading.tsx do app a resposta já começou (200) quando a página chama notFound()
  await page.goto('/categorias/nao-e-um-id');
  await expect(state()).toBeVisible();
  await expect(state().getByRole('heading', { level: 1, name: 'Página não encontrada' })).toBeVisible();
  await expect(nav()).toBeVisible();
  await backHome();
});

test('URL que não existe: 404 sem o menu do app', async () => {
  const res = await page.goto('/endereco-que-nao-existe');
  expect(res?.status()).toBe(404);
  await expect(state()).toBeVisible();
  await expect(state().getByRole('heading', { level: 1, name: 'Página não encontrada' })).toBeVisible();
  await expect(nav()).toHaveCount(0);
  await backHome();
});
