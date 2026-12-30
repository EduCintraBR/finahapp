/**
 * Tour guiado (EDU-163) no celular, além do caminho comum de `tour-guiado.spec.ts`: outras medidas de tela, giro, texto
 * a 200%, temas, movimento reduzido, parada sem alvo, foco ao fechar e rede. Com o usuário do seed (já viu) e só por
 * "Ver o tour de novo": não grava nada. Uma página para o arquivo todo, para gastar um login só.
 */
import { expect, type Page, test } from '@playwright/test';
import { e2eEnv } from './env';
import { expectAlvo } from './alvo';
import { login } from './login';
import {
  bigText,
  expectFramed,
  expectNoTextScroll,
  expectNoTour,
  expectReadable,
  FIVE_STOPS,
  isSeenRequest,
  mainButton,
  openTour,
  stopTitle,
  tourCard,
  tourNotice,
  walkTour,
} from './tour';

let page: Page;
const PHONE = { width: 375, height: 812 };
const BAR_TARGETS = ['lancar', 'lancamentos', 'relatorios', 'mais'];
const inBar = (mark: string) => page.locator(`[data-nav-form="bar"] [data-tour="${mark}"]`);
const inRail = (mark: string) => page.locator(`[data-nav-form="rail"] [data-tour="${mark}"]`);

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, e2eEnv.users.rodrigo);
});
test.beforeEach(() => page.setViewportSize(PHONE));
test.afterAll(() => page.close());

for (const [name, size] of Object.entries({
  '375x812': PHONE,
  '360x640': { width: 360, height: 640 },
  'deitado, 667x375': { width: 667, height: 375 },
}))
  test(`${name}: em todas as paradas o texto cabe sem rolar e os botões têm 44px`, async () => {
    await page.setViewportSize(size);
    const card = await openTour(page);
    await walkTour(page, FIVE_STOPS, async (_title, i) => {
      await expectNoTextScroll(page);
      await expect(page.getByTestId('tour-more')).toBeHidden();
      if (i > 0) await expectFramed(page, inBar(BAR_TARGETS[i - 1]!));
      for (const button of await card.getByRole('button').all()) {
        await expect(button).toBeInViewport({ ratio: 1 });
        const box = (await button.boundingBox())!;
        expectAlvo(box.height);
        expect(box.width).toBeGreaterThanOrEqual(70);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        'rolagem lateral',
      ).toBeLessThanOrEqual(0);
    });
  });

test('deitado a 200% (667x375): o texto aparece e o botão principal fica na tela em todas as paradas', async () => {
  await page.setViewportSize({ width: 667, height: 375 });
  await openTour(page);
  await bigText(page);
  await walkTour(page, FIVE_STOPS, () => expectReadable(page, 1));
});

test('a 300% em tela baixa (375x560) o botão principal continua inteiro em todas as paradas', async () => {
  await page.setViewportSize({ width: 375, height: 560 });
  await openTour(page);
  await page.addStyleTag({ content: 'html { font-size: 300% }' });
  await walkTour(page, FIVE_STOPS, () => expect(mainButton(page)).toBeInViewport({ ratio: 1 }));
});

for (const size of [PHONE, { width: 375, height: 560 }])
  test(`200% em ${size.width}x${size.height}: o cartão da parada 1 não corta o rótulo do saldo no meio da linha`, async () => {
    await page.setViewportSize(size);
    const card = await openTour(page);
    await bigText(page);
    await expect(async () => {
      const top = (await card.boundingBox())!.y;
      const cut = await page
        .locator('[data-tour="saldo-topo"] p')
        .first()
        .evaluate((label, cardTop) => {
          const range = document.createRange();
          range.selectNodeContents(label);
          return [...range.getClientRects()].some((r) => r.top < cardTop - 1 && r.bottom > cardTop + 1);
        }, top);
      expect(cut).toBe(false);
    }).toPass();
  });

test('há mais texto: o degradê aparece na borda e some no fim da rolagem', async () => {
  await page.setViewportSize({ width: 375, height: 560 });
  const card = await openTour(page);
  const shade = page.getByTestId('tour-more');
  await expect(shade).toBeHidden();
  await bigText(page);
  await expect(shade).toBeVisible();
  await card.getByTestId('tour-text').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(shade).toBeHidden();
});

test('girar o celular no meio do tour: mesma parada, com o destaque e o cartão refeitos', async () => {
  await openTour(page);
  await mainButton(page).click();
  await expect(stopTitle(page, 'Novo lançamento')).toBeVisible();

  // 812px de largura já é a forma do trilho
  await page.setViewportSize({ width: 812, height: 375 });
  await expect(tourCard(page)).toContainText('2 de 5');
  await expect(stopTitle(page, 'Novo lançamento')).toBeVisible();
  await expectFramed(page, inRail('lancar'));
  for (let i = 0; i < 3; i++) await mainButton(page).click();
  await expect(stopTitle(page, 'Mais')).toBeVisible();
  await expect(tourCard(page)).not.toContainText('Cartões');
  await expect(mainButton(page)).toBeInViewport({ ratio: 1 });

  await page.setViewportSize(PHONE);
  await expect(tourCard(page)).toContainText('5 de 5');
  await expect(stopTitle(page, 'Mais')).toBeVisible();
  await expect(tourCard(page)).toContainText('Cartões');
  await expectFramed(page, inBar('mais'));
});

test('parada sem alvo na tela é pulada nos dois sentidos e o contador se refaz', async () => {
  const card = await openTour(page);
  await page.addStyleTag({ content: '[data-tour="relatorios"] { display: none !important }' });
  for (const [title, counter] of [
    ['Novo lançamento', '2 de 4'],
    ['Lançamentos', '3 de 4'],
    ['Mais', '4 de 4'],
  ] as const) {
    await mainButton(page).click();
    await expect(stopTitle(page, title)).toBeVisible();
    await expect(card).toContainText(counter);
  }
  await card.getByRole('button', { name: 'Voltar' }).click();
  await expect(stopTitle(page, 'Lançamentos')).toBeVisible();
  await expect(card).toContainText('3 de 4');
});

test('fechar por Concluir, Pular tour ou Esc devolve o foco ao início da página', async () => {
  const title = page.locator('#titulo-inicio');
  await openTour(page);
  await page.keyboard.press('Escape');
  await expect(tourCard(page)).toHaveCount(0);
  await expect(title).toBeFocused();

  await openTour(page);
  await tourCard(page).getByRole('button', { name: 'Pular tour' }).click();
  await expect(tourCard(page)).toHaveCount(0);
  await expect(title).toBeFocused();

  await openTour(page);
  await walkTour(page, FIVE_STOPS);
  await mainButton(page).click();
  await expect(tourCard(page)).toHaveCount(0);
  await expect(title).toBeFocused();
  // só quem pula recebe o aviso
  await expect(tourNotice(page)).toHaveCount(0);
});

test('rever: nenhum pedido para fora do app, nenhuma gravação, e recarregar não repete o tour', async () => {
  const urls: string[] = [];
  let posts = 0;
  const onRequest = (r: Parameters<typeof isSeenRequest>[0]) => {
    urls.push(r.url());
    if (isSeenRequest(r)) posts++;
  };
  page.on('request', onRequest);
  await openTour(page);
  await walkTour(page, FIVE_STOPS);
  page.off('request', onRequest);
  expect(urls.filter((u) => /^https?:/.test(u) && new URL(u).origin !== e2eEnv.baseURL)).toEqual([]);
  expect(posts).toBe(0);

  await page.reload();
  await expect(page.getByTestId('balance-main')).toBeVisible();
  await expectNoTour(page);
});

test.describe('tema', () => {
  test.afterAll(() => page.evaluate(() => localStorage.removeItem('finah-theme')));

  // as cores de globals.css: --card, --foreground, --border e --rule-strong de cada tema
  for (const [theme, colors] of Object.entries({
    dark: { card: 'rgb(28, 27, 24)', frame: 'rgb(239, 235, 225)', border: 'rgb(74, 71, 64)' },
    light: { card: 'rgb(248, 248, 245)', frame: 'rgb(248, 248, 245)', border: 'rgb(211, 210, 203)' },
  }))
    test(`${theme}: cartão, moldura e seta destacam do véu, do começo ao fim do tour`, async () => {
      await page.goto('/ajustes');
      await page.evaluate((t) => localStorage.setItem('finah-theme', t), theme);
      const card = await openTour(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await walkTour(page, FIVE_STOPS, async () => {
        await expect(card).toHaveCSS('background-color', colors.card);
        await expect(card).toHaveCSS('border-top-color', colors.border);
        await expect(card.locator('svg path').last()).toHaveCSS('stroke', colors.border);
        await expect(page.getByTestId('tour-frame')).toHaveCSS('border-top-color', colors.frame);
      });
      await mainButton(page).click();
      await expect(card).toHaveCount(0);
    });
});

test('movimento reduzido: a moldura troca de item na hora, sem deslizar', async () => {
  const frame = page.getByTestId('tour-frame');
  const seconds = (prop: 'transitionDuration' | 'animationDuration') =>
    frame.evaluate(
      (el, p) =>
        Math.max(
          ...getComputedStyle(el)
            [p].split(',')
            .map((v) => Number(v.replace('s', ''))),
        ),
      prop,
    );
  await openTour(page);
  expect(await seconds('transitionDuration')).toBeGreaterThan(0.1);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await openTour(page);
    expect(await seconds('transitionDuration')).toBeLessThan(0.001);
    expect(await seconds('animationDuration')).toBeLessThan(0.001);
    await mainButton(page).click();
    await expect(stopTitle(page, 'Novo lançamento')).toBeVisible();
    await expectFramed(page, inBar('lancar'));
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});
