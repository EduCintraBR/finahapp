/**
 * "Ocultar valores", a base: o olho do cabeçalho, o cookie, as outras abas e o `<Amount>`. Olha só os quatro números da
 * Início, que já passam pelo `<Amount>`; a varredura de todas as telas vem com a migração delas. Só lê: não cria dados.
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from './env';
import { login } from './login';

const COOKIE = 'finah-hide-values';
const MASK = 'R$ ••••';
const KPIS = ['kpi-entrou', 'kpi-saiu', 'kpi-a-receber', 'kpi-a-pagar'];

const hide = (page: Page) => page.getByRole('button', { name: 'Ocultar valores' });
const show = (page: Page) => page.getByRole('button', { name: 'Mostrar valores' });
const status = (page: Page) => page.getByTestId('hide-values-status');
const ready = (page: Page) => expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
const stored = async (page: Page) => (await page.context().cookies()).find((c) => c.name === COOKIE);

async function expectMasked(page: Page) {
  for (const id of KPIS) {
    await expect(page.getByTestId(id), id).toContainText(MASK);
    await expect(page.getByTestId(id), id).not.toContainText(/R\$\s*\d/);
  }
}
async function expectVisible(page: Page) {
  for (const id of KPIS) await expect(page.getByTestId(id), id).toContainText(/R\$\s\d/);
}

test.beforeEach(async ({ page }) => {
  await login(page, e2eEnv.users.rodrigo);
  await page.goto('/');
  await ready(page);
});

test('um toque oculta e outro mostra, sem rede; o foco fica no olho e o leitor de tela é avisado', async ({
  page,
}) => {
  await expectVisible(page);
  await expect(status(page)).toBeEmpty();
  await page.context().setOffline(true);
  await hide(page).click();
  await expectMasked(page);
  await expect(show(page)).toBeFocused();
  await expect(status(page)).toHaveText('Valores ocultos.');
  await show(page).click();
  await expectVisible(page);
  await expect(hide(page)).toBeFocused();
  await expect(status(page)).toHaveText('Valores visíveis.');
  await page.context().setOffline(false);
  expect(await stored(page)).toBeUndefined();
});

test('a escolha vale ao recarregar e trocar de tela: o primeiro HTML já vem mascarado', async ({ page }) => {
  await hide(page).click();
  await expectMasked(page);
  const html = await (await page.request.get('/')).text();
  // só os quatro números: o resto da Início ainda não passa pelo <Amount>
  for (const id of KPIS) {
    const at = html.indexOf(`data-testid="${id}"`);
    expect(at, id).toBeGreaterThan(-1);
    expect(html.slice(at, html.indexOf('</a>', at)), id).toContain(MASK);
  }
  await page.reload();
  await expectMasked(page);
  await expect(status(page)).toBeEmpty(); // abrir a tela não é uma troca
  await page.goto('/ajustes');
  await expect(show(page)).toBeVisible();
  await page.goBack();
  await expectMasked(page);

  // a carga da página grava o cookie de novo pelo servidor, por 1 ano (o Safari corta em 7 dias o que a página grava)
  const days = ((await stored(page))!.expires - Date.now() / 1000) / 86_400;
  expect(days).toBeGreaterThan(360);
});

test('o servidor regrava o cookie só na carga de página', async ({ page }) => {
  const renewed = async (dest: string, cookie: string) =>
    (await page.request.get('/ajustes', { headers: { 'Sec-Fetch-Dest': dest, Cookie: cookie } }))
      .headersArray()
      .filter((h) => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith(`${COOKIE}=`))
      .map((h) => h.value);
  const session = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  expect(await renewed('document', `${session}; ${COOKIE}=1`)).toEqual([
    `${COOKIE}=1; Path=/; Max-Age=31536000; SameSite=Lax`,
  ]);
  expect(await renewed('empty', `${session}; ${COOKIE}=1`)).toEqual([]);
  expect(await renewed('document', session)).toEqual([]);
});

test('a outra aba acompanha na hora e avisa o leitor de tela', async ({ page }) => {
  const other = await page.context().newPage();
  await other.goto('/');
  await ready(other);
  await hide(page).click();
  await expectMasked(other);
  await expect(show(other)).toBeVisible();
  await expect(status(other)).toHaveText('Valores ocultos.');
  await show(other).click();
  await expectVisible(page);
  await other.close();
});

test('atalho V: alterna fora de campo; dentro de campo é texto; com painel aberto não vale', async ({
  page,
}) => {
  await page.keyboard.press('v');
  await expectMasked(page);
  await page.keyboard.press('n');
  await expect(page.getByRole('dialog', { name: 'Novo lançamento' })).toBeVisible();
  await page.keyboard.press('v');
  await page.keyboard.press('Escape');
  await expect(show(page)).toBeVisible();

  await page.goto('/lancamentos');
  await ready(page);
  // O "/" só vale com o listener ligado e o campo já à vista: o React pode revelar o conteúdo transmitido depois do
  // load (até ~300 ms, num `div hidden`), e o atalho não foca um campo oculto nem tenta de novo quando ele já existe.
  const search = page.getByRole('searchbox', { name: 'Buscar descrição' });
  await expect(search).toBeVisible();
  await page.keyboard.press('/');
  // se o foco não vier, a mensagem mostra onde ele ficou e o estado da página logo após a tecla
  const after = await page.evaluate(() => {
    const el = document.activeElement;
    return {
      active: el
        ? `${el.tagName.toLowerCase()}${el.getAttribute('name') ? `[name=${el.getAttribute('name')}]` : ''}`
        : null,
      dataset: { ...document.documentElement.dataset },
      hiddenSearch: document.querySelector('[hidden] input[type="search"]') !== null,
    };
  });
  await expect(search, `foco após "/": ${JSON.stringify(after)}`).toBeFocused();
  await page.keyboard.type('v');
  await expect(search).toHaveValue('v');
  await expect(show(page)).toBeVisible();
});

for (const width of [360, 375])
  test(`o cabeçalho cabe em ${width}px: alvos de 44px sem sobrepor, o olho na ponta direita`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 812 });
    for (const path of ['/', '/?mes=2026-09']) {
      await page.goto(path);
      await ready(page);
      const header = page.getByRole('banner');
      const targets = [
        header.getByRole('link', { name: 'Mês anterior' }),
        header.getByRole('link', { name: 'Próximo mês' }),
        header.getByRole('link', { name: /— ajustes$/ }),
        hide(page),
      ];
      let right = 0;
      for (const target of targets) {
        const box = (await target.boundingBox())!;
        expect(box.width, path).toBeGreaterThanOrEqual(44);
        expect(box.height, path).toBeGreaterThanOrEqual(44);
        expect(box.x, `${path}: sem sobrepor o alvo anterior`).toBeGreaterThanOrEqual(right - 0.5);
        right = box.x + box.width;
      }
      const main = (await page.locator('main > div').first().boundingBox())!;
      expect(Math.abs(right - (main.x + main.width)), `${path}: alinhado à margem`).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });
