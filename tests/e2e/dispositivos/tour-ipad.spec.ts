/**
 * @dispositivos — tour guiado (EDU-163) no iPad em WebKit: cinco paradas no trilho, cartão ao lado do item, `Mais` sem
 * citar Cartões (que já está no trilho), pular, retrato e paisagem, e texto a 200%. Só "Ver o tour de novo": não grava.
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
  tourCard,
  tourNotice,
  walkTour,
} from '../tour';

let page: Page;
const PORTRAIT = { width: 820, height: 1180 };
const LANDSCAPE = { width: 1180, height: 820 };
const TARGETS = ['lancar', 'lancamentos', 'relatorios', 'mais'];

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(150_000);
  page = await browser.newPage();
  // rodando sozinho (--project), o `next dev` ainda está frio: repete o login se a 1ª hidratação limpar o digitado
  await expect(async () => login(page, e2eEnv.users.eduardo)).toPass({ timeout: 120_000 });
});
test.beforeEach(() => page.setViewportSize(PORTRAIT));
test.afterAll(async () => page.close());

for (const [name, size] of Object.entries({ retrato: PORTRAIT, paisagem: LANDSCAPE }))
  test(`${name}: completo no trilho, com o cartão à direita do item`, async () => {
    await page.setViewportSize(size);
    const card = await openTour(page);
    await expect(mainButton(page)).toBeFocused();
    await walkTour(page, FIVE_STOPS, async (_title, i) => {
      await expectNoTextScroll(page);
      if (i === 0) return;
      const target = page.locator(`[data-nav-form="rail"] [data-tour="${TARGETS[i - 1]}"]`);
      const { item, card: box } = await expectFramed(page, target);
      expect(box.x).toBeGreaterThanOrEqual(item.x + item.width);
    });
    await expect(card).toContainText('Orçamentos, Fixos e recorrentes, Empréstimos e Benefícios.');
    await expect(card).not.toContainText('Cartões');
    await expect(card.getByRole('button', { name: 'Pular tour' })).toHaveCount(0);

    await mainButton(page).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('tour-frame')).toHaveCount(0);
    await expect(tourNotice(page)).toHaveCount(0);
  });

test('Pular tour e Esc fecham e mostram o aviso, afastado do trilho', async () => {
  const card = await openTour(page);
  await mainButton(page).click();
  await card.getByRole('button', { name: 'Pular tour' }).click();
  await expect(card).toHaveCount(0);
  await expect(tourNotice(page)).toBeVisible();
  expect((await tourNotice(page).locator('div').boundingBox())!.x).toBeGreaterThanOrEqual(80);

  await openTour(page);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(tourNotice(page)).toBeVisible();
});

for (const [name, size] of Object.entries({ retrato: PORTRAIT, paisagem: LANDSCAPE }))
  test(`texto a 200%, ${name}: o texto e o botão principal ficam na tela em todas as paradas`, async () => {
    await page.setViewportSize(size);
    await openTour(page);
    await bigText(page);
    await walkTour(page, FIVE_STOPS, async () => {
      await expectReadable(page, 1);
      for (const button of await tourCard(page).getByRole('button').all())
        await expect(button).toBeInViewport({ ratio: 1 });
    });
  });
