/**
 * @dispositivos — iPad em WebKit (R0c, DESIGN.md §6 e §7): o trilho de 80px no retrato (820×1180) e, ao girar, na
 * paisagem (1180×820), sem pular para outra navegação; sem rolagem lateral; o topo sticky continua preso com o
 * `overflow-x: clip`; campos com 16px no toque (o `pointer-fine:` desligado, sem zoom do Safari); o painel do (+) como
 * janela central (UX-10), com o foco na 1ª opção e de volta no (+) ao fechar com Esc. Só navega: não cria dados.
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from '../env';
import { login } from '../login';
import { createSplitEntries, removeSplitEntries, type SplitEntry } from './split-data';

test.describe.configure({ mode: 'serial' });

let page: Page;
const nav = () => page.getByRole('navigation', { name: 'Navegação principal' });

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(150_000);
  page = await browser.newPage();
  // rodando sozinho (--project), o `next dev` ainda está frio: a 1ª hidratação do login pode limpar o que foi
  // digitado; repete o login nesse caso (depois da suíte principal ele entra de primeira)
  await expect(async () => login(page, e2eEnv.users.eduardo)).toPass({ timeout: 120_000 });
});
test.afterAll(async () => page.close());

const noHorizontalScroll = async (path: string) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    `${path}: rolagem lateral`,
  ).toBeLessThanOrEqual(0);

async function expectRail() {
  const box = (await nav().boundingBox())!;
  expect(box.x).toBe(0);
  expect(box.width).toBe(80);
  for (const name of ['Início', 'Lançamentos', 'Relatórios', 'Cartões', 'Mais'])
    await expect(nav().getByRole('link', { name, exact: true })).toBeVisible();
  await expect(nav().getByRole('button', { name: 'Novo lançamento' })).toBeVisible();
  // o tema fica no topo a partir de 768px (D-UI-6)
  await expect(page.getByRole('button', { name: /Mudar para o tema/ })).toBeVisible();
}

for (const [label, size] of [
  ['retrato 820×1180', { width: 820, height: 1180 }],
  ['paisagem 1180×820', { width: 1180, height: 820 }],
] as const) {
  test(`${label}: trilho de 80px, sem rolagem lateral e topo preso`, async () => {
    await page.setViewportSize(size);
    for (const path of ['/', '/lancamentos', '/relatorios', '/cartoes', '/mais']) {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      await expectRail();
      await noHorizontalScroll(path);
    }
    await page.goto('/');
    await expect(nav().getByRole('link', { name: 'Início', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // sticky com overflow-x: clip: rolando a página, o topo fica no lugar
    await expect(page.getByTestId('balance-main')).toBeVisible();
    // a altura da tela depende dos dados das outras suítes (rodando sozinho, o banco quase não tem lançamentos):
    // um espaço no fim do main garante a rolagem, com ou sem dados
    await page.evaluate(() => {
      document.querySelector('main')!.style.paddingBottom = '200vh';
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(50);
    expect((await page.locator('header').first().boundingBox())!.y).toBe(0);
    // o trilho é fixo e ocupa a altura toda da janela, também com a página rolada (o corte nas capturas fullPage
    // é da captura, não da tela)
    const rail = (await nav().boundingBox())!;
    expect(rail.y).toBe(0);
    expect(rail.height).toBe(size.height);
  });
}

test('girar o iPad não troca de navegação nem perde a tela', async () => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('/cartoes');
  await expect(nav().getByRole('link', { name: 'Cartões', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.setViewportSize({ width: 1180, height: 820 });
  await expectRail();
  await expect(page).toHaveURL(/\/cartoes$/);
  await expect(nav().getByRole('link', { name: 'Cartões', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('campos com 16px no toque (pointer-fine desligado): sem zoom do Safari', async () => {
  await page.setViewportSize({ width: 820, height: 1180 });
  expect(await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)).toBe(false);
  for (const path of ['/lancamentos/novo', '/lancamentos']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    const fields = page.locator('main input:visible, main select:visible, main textarea:visible');
    // o main já aparece com o esqueleto do loading.tsx, que não tem campos: espera a tela de verdade
    await expect(fields.first(), `${path}: algum campo`).toBeVisible();
    const sizes = await fields.evaluateAll((els) =>
      els
        .filter((el) => !['hidden', 'checkbox', 'radio'].includes((el as HTMLInputElement).type))
        .map(
          (el) =>
            [el.getAttribute('name') ?? el.id, Number.parseInt(getComputedStyle(el).fontSize, 10)] as const,
        ),
    );
    expect(sizes.length, `${path}: algum campo`).toBeGreaterThan(0);
    for (const [name, px] of sizes) expect(px, `${path} ${name}`).toBeGreaterThanOrEqual(16);
  }
});

test('(+) abre o painel como janela central, com o foco na 1ª opção; Esc fecha e devolve o foco', async () => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('/');
  const plus = nav().getByRole('button', { name: 'Novo lançamento' });
  await expect(async () => {
    await plus.click();
    await expect(page.getByRole('dialog', { name: 'Novo lançamento' })).toBeVisible({ timeout: 1_000 });
  }).toPass();
  const dialog = page.getByRole('dialog', { name: 'Novo lançamento' });
  await expect(dialog.getByRole('link', { name: /Despesa/ })).toBeFocused();
  // janela central (UX-10): não encosta no pé da tela
  const box = (await dialog.boundingBox())!;
  expect(box.y + box.height).toBeLessThan(1180 - 100);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(plus).toBeFocused();
});

test.describe('D-UI-8: lista e detalhe lado a lado só na paisagem', () => {
  let rows: SplitEntry[] = [];
  const pane = () => page.getByRole('complementary', { name: 'Detalhe do lançamento' });
  const row = (e: SplitEntry) => page.locator(`main a[data-entry-id="${e.id}"]`);

  test.beforeAll(async () => {
    rows = await createSplitEntries('ipad');
  });
  test.afterAll(async () => removeSplitEntries(rows));

  test('retrato 820×1180: tocar na linha abre a tela inteira, sem painel', async () => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto('/lancamentos');
    await row(rows[0]!).click();
    await expect(page).toHaveURL(new RegExp(`/lancamentos/${rows[0]!.id}\\?voltar=`));
    await expect(page.getByRole('heading', { level: 1, name: rows[0]!.description })).toBeVisible();
    await expect(pane()).toHaveCount(0);
    await noHorizontalScroll('/lancamentos/[id]');
  });

  test('paisagem 1180×820: painel ao lado; F5 e giro mantêm o lançamento legível', async () => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto('/lancamentos');
    await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1); // hidratou: o toque abre o painel
    await row(rows[0]!).click();
    await expect(page).toHaveURL(new RegExp(`[?&]detalhe=${rows[0]!.id}`));
    await expect(pane().getByRole('heading', { level: 2, name: rows[0]!.description })).toBeVisible();
    await expect(row(rows[0]!)).toHaveAttribute('aria-current', 'true');
    await noHorizontalScroll('/lancamentos?detalhe');

    await page.reload();
    await expect(pane()).toBeVisible();
    await expect(row(rows[0]!)).toBeVisible();

    // girou para o retrato: o detalhe ocupa a tela, sem rolagem lateral; de volta à paisagem, os dois lados
    await page.setViewportSize({ width: 820, height: 1180 });
    await expect(pane().getByRole('heading', { level: 2 })).toBeVisible();
    await expect(row(rows[0]!)).toBeHidden();
    await noHorizontalScroll('/lancamentos?detalhe (retrato)');
    await page.setViewportSize({ width: 1180, height: 820 });
    await expect(row(rows[0]!)).toBeVisible();
    await expect(pane()).toBeVisible();
  });
});
