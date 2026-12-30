/**
 * @dispositivos — tour guiado (EDU-163) no desktop, 1440×900, com mouse e teclado: seis paradas no menu lateral, cinco
 * com o menu recolhido, troca de forma no meio do tour, setas, Tab e atalhos do app, texto a 200% e janela baixa.
 * Só "Ver o tour de novo": não grava.
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from '../env';
import { login } from '../login';
import {
  bigText,
  expectFramed,
  expectNoTextScroll,
  expectReadable,
  FIVE_STOPS,
  mainButton,
  openTour,
  SIX_STOPS,
  stopTitle,
  tourCard,
  tourNotice,
  walkTour,
} from '../tour';

let page: Page;
const DESKTOP = { width: 1440, height: 900 };
const TARGETS = ['lancar', 'lancamentos', 'relatorios', 'planejamento-conta', 'casa-ajustes'];
const inSidebar = (mark: string) => page.locator(`[data-nav-form="sidebar"] [data-tour="${mark}"]`);
/** O véu cobre o menu: durante o tour quem recolhe é o estado do `<html>`, o mesmo que o botão grava. */
const setSidebar = (state: 'open' | 'collapsed') =>
  page.evaluate((s) => void (document.documentElement.dataset.sidebar = s), state);

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(150_000);
  page = await browser.newPage();
  // rodando sozinho (--project), o `next dev` ainda está frio: repete o login se a 1ª hidratação limpar o digitado
  await expect(async () => login(page, e2eEnv.users.rodrigo)).toPass({ timeout: 120_000 });
});
test.beforeEach(() => page.setViewportSize(DESKTOP));
test.afterAll(async () => page.close());

test('completo: seis paradas no menu lateral, com o cartão à direita do item', async () => {
  const card = await openTour(page);
  await expect(mainButton(page)).toBeFocused();
  await walkTour(page, SIX_STOPS, async (title, i) => {
    await expectNoTextScroll(page);
    if (i === 0) return;
    const { item, card: box } = await expectFramed(page, inSidebar(TARGETS[i - 1]!));
    expect(box.x).toBeGreaterThanOrEqual(item.x + item.width);
    if (title === 'Lançar')
      await expect(card).toContainText('Aqui você anota um gasto ou uma receita. Atalho: tecla N.');
  });
  await expect(card.getByRole('button', { name: 'Voltar' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Pular tour' })).toHaveCount(0);
  await mainButton(page).click();
  await expect(card).toHaveCount(0);
  await expect(tourNotice(page)).toHaveCount(0);
});

test('menu recolhido: as cinco paradas do trilho, sem citar Cartões em Mais', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Recolher menu' }).click();
  try {
    await openTour(page);
    await walkTour(page, FIVE_STOPS);
    await expect(tourCard(page)).not.toContainText('Cartões');
  } finally {
    await page.evaluate(() => localStorage.removeItem('finah-sidebar'));
  }
});

test('Pular tour e Esc fecham e mostram o aviso, afastado do menu lateral', async () => {
  const card = await openTour(page);
  await mainButton(page).click();
  await card.getByRole('button', { name: 'Pular tour' }).click();
  await expect(card).toHaveCount(0);
  await expect(tourNotice(page)).toBeVisible();
  expect((await tourNotice(page).locator('div').boundingBox())!.x).toBeGreaterThanOrEqual(240);

  await openTour(page);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(tourNotice(page)).toBeVisible();
});

test('os atalhos do app não agem com o tour aberto e voltam depois', async () => {
  const card = await openTour(page);
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  const url = page.url();
  for (const key of ['n', '[', ']', '/', 'v']) await page.keyboard.press(key);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(stopTitle(page, 'Saldo e mês')).toBeVisible();
  expect(page.url()).toBe(url);

  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.keyboard.press('n');
  await expect(page.getByRole('dialog', { name: 'Novo lançamento' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('setas trocam de parada e o Tab fica preso no cartão', async () => {
  const card = await openTour(page);
  await page.keyboard.press('ArrowLeft'); // na primeira não há para onde voltar
  await expect(stopTitle(page, 'Saldo e mês')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(stopTitle(page, 'Lançar')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(stopTitle(page, 'Lançamentos')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(stopTitle(page, 'Lançar')).toBeVisible();

  await expect(mainButton(page)).toBeFocused();
  for (const name of ['Pular tour', 'Voltar', 'Próximo']) {
    await page.keyboard.press('Tab');
    await expect(card.getByRole('button', { name })).toBeFocused();
  }
  for (const name of ['Voltar', 'Pular tour', 'Próximo']) {
    await page.keyboard.press('Shift+Tab');
    await expect(card.getByRole('button', { name })).toBeFocused();
  }
});

test('a janela muda a forma do menu no meio do tour: segue na mesma posição', async () => {
  const resize = (width: number) => page.setViewportSize({ width, height: 900 });
  const card = await openTour(page);
  await mainButton(page).click();
  for (const [width, title, counter] of [
    [1280, 'Lançar', '2 de 6'],
    [1279, 'Novo lançamento', '2 de 5'],
    [768, 'Novo lançamento', '2 de 5'],
    [767, 'Novo lançamento', '2 de 5'],
    [768, 'Novo lançamento', '2 de 5'],
    [1280, 'Lançar', '2 de 6'],
  ] as const) {
    await resize(width);
    await expect(stopTitle(page, title)).toBeVisible();
    await expect(card).toContainText(counter);
  }
  await resize(767);
  await expectFramed(page, page.locator('[data-nav-form="bar"] [data-tour="lancar"]'));
});

test('recolher o menu na última parada leva a Mais; expandir leva a Planejamento e Conta', async () => {
  const card = await openTour(page);
  await walkTour(page, SIX_STOPS);
  await setSidebar('collapsed');
  await expect(stopTitle(page, 'Mais')).toBeVisible();
  await expect(card).toContainText('5 de 5');
  await expect(card).not.toContainText('Cartões');
  await expect(mainButton(page)).toHaveText('Concluir');

  await setSidebar('open');
  await expect(stopTitle(page, 'Planejamento e Conta')).toBeVisible();
  await expect(card).toContainText('5 de 6');
  await expect(mainButton(page)).toHaveText('Próximo');
  await expectFramed(page, inSidebar('planejamento-conta'));
});

test('texto a 200%: o menu rola até o item e os botões ficam na tela em todas as paradas', async () => {
  const card = await openTour(page);
  await bigText(page);
  await walkTour(page, SIX_STOPS, async () => {
    await expectReadable(page, 1);
    for (const button of await card.getByRole('button').all())
      await expect(button).toBeInViewport({ ratio: 1 });
  });
  // o menu volta para onde estava
  await mainButton(page).click();
  await expect(card).toHaveCount(0);
  expect(await page.locator('#app-nav').evaluate((el) => el.scrollTop)).toBe(0);
});

test('janela baixa (1440x600): a última parada, no pé do menu, fica na tela', async () => {
  await page.setViewportSize({ width: 1440, height: 600 });
  await openTour(page);
  await walkTour(page, SIX_STOPS, () => expectReadable(page, 1));
  await expectFramed(page, inSidebar('casa-ajustes'));
});
