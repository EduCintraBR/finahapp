/** Apoio dos e2e do tour guiado (EDU-163): abrir por Ajustes, percorrer e medir o cartão na tela. */
import { expect, type Locator, type Page, type Request } from '@playwright/test';

export const TOUR_NOTICE = 'Para ver de novo: Ajustes, Ver o tour de novo.';
/** As paradas da barra (celular) e do trilho (iPad ou menu recolhido). */
export const FIVE_STOPS = ['Saldo e mês', 'Novo lançamento', 'Lançamentos', 'Relatórios', 'Mais'];
/** As paradas do menu lateral (a partir de 1280px). */
export const SIX_STOPS = [
  'Saldo e mês',
  'Lançar',
  'Lançamentos',
  'Relatórios',
  'Planejamento e Conta',
  'Casa e Ajustes',
];

export const tourCard = (page: Page) => page.getByTestId('tour-card');
export const stopTitle = (page: Page, name: string) =>
  tourCard(page).getByRole('heading', { name, exact: true });
export const tourNotice = (page: Page) => page.getByRole('status').filter({ hasText: TOUR_NOTICE });
/** O botão que leva adiante: `Concluir` na última parada, `Próximo` nas outras. */
export const mainButton = (page: Page) =>
  tourCard(page).getByRole('button', { name: /^(Próximo|Concluir)$/ });

/** Ajustes, "Ver o tour de novo": leva ao Início na parada 1, com o foco em `Próximo`. */
export async function openTour(page: Page) {
  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Ver o tour de novo' }).click();
  await page.waitForURL((url) => url.pathname === '/');
  await expect(stopTitle(page, 'Saldo e mês')).toBeVisible();
  return tourCard(page);
}

/** Percorre o tour aberto na parada 1: confere título e contador, roda `at` em cada parada e toca em `Próximo`. */
export async function walkTour(
  page: Page,
  titles: readonly string[],
  at: (title: string, index: number) => Promise<void> = async () => {},
) {
  for (const [i, title] of titles.entries()) {
    await expect(stopTitle(page, title)).toBeVisible();
    await expect(tourCard(page)).toContainText(`${i + 1} de ${titles.length}`);
    await at(title, i);
    if (i < titles.length - 1) await mainButton(page).click();
  }
}

/** Texto do sistema a 200%: vale até a próxima carga de página. */
export const bigText = (page: Page) => page.addStyleTag({ content: 'html { font-size: 200% }' });

/** O tour abriria no quadro seguinte à tela: espera alguns quadros antes de conferir que ele não abriu. */
export async function expectNoTour(page: Page) {
  await page.evaluate(
    () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 300)))),
  );
  await expect(tourCard(page)).toHaveCount(0);
}

/** Linhas do 1º parágrafo da parada inteiras à vista na faixa do texto do cartão. */
export async function visibleTextLines(card: Locator) {
  return card.getByTestId('tour-text').evaluate((scroller) => {
    const range = document.createRange();
    range.selectNodeContents(scroller.querySelector('p')!);
    const box = scroller.getBoundingClientRect();
    const bottom = Math.min(box.bottom, window.innerHeight);
    const lines = new Map<number, number>();
    for (const r of range.getClientRects()) lines.set(Math.round(r.top), r.bottom);
    return [...lines].filter(([top, end]) => top >= box.top - 1 && end <= bottom + 1).length;
  });
}

/** O botão principal inteiro na tela e pelo menos `lines` linhas do texto à vista. */
export async function expectReadable(page: Page, lines: number) {
  await expect(mainButton(page)).toBeInViewport({ ratio: 1 });
  await expect(async () =>
    expect(await visibleTextLines(tourCard(page))).toBeGreaterThanOrEqual(lines),
  ).toPass();
}

/** O texto da parada cabe inteiro, sem rolar dentro do cartão. */
export const expectNoTextScroll = (page: Page) =>
  expect
    .poll(() =>
      tourCard(page)
        .getByTestId('tour-text')
        .evaluate((el) => el.scrollHeight - el.clientHeight),
    )
    .toBeLessThanOrEqual(1);

/**
 * A moldura em volta do item e o cartão inteiro na tela sem cobrir o item. Repete até a moldura parar de deslizar.
 * Devolve as caixas para quem quer conferir de que lado o cartão ficou.
 */
export async function expectFramed(page: Page, target: Locator) {
  let boxes!: Record<'item' | 'frame' | 'card', { x: number; y: number; width: number; height: number }>;
  await expect(async () => {
    const [item, frame, card] = (await Promise.all([
      target.boundingBox(),
      page.getByTestId('tour-frame').boundingBox(),
      tourCard(page).boundingBox(),
    ])) as [NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>, never, never];
    boxes = { item, frame, card };
    const { width, height } = page.viewportSize()!;
    const { frame: f, card: c } = boxes;
    const inside = (a: typeof f, b: typeof f) =>
      a.x >= b.x - 1 &&
      a.y >= b.y - 1 &&
      a.x + a.width <= b.x + b.width + 1 &&
      a.y + a.height <= b.y + b.height + 1;
    expect(inside(item, f), 'moldura em volta do item').toBe(true);
    expect(inside(f, { x: 0, y: 0, width, height }), 'moldura na tela').toBe(true);
    expect(inside(c, { x: 0, y: 0, width, height }), 'cartão na tela').toBe(true);
    const apart =
      c.x >= item.x + item.width ||
      c.x + c.width <= item.x ||
      c.y >= item.y + item.height ||
      c.y + c.height <= item.y;
    expect(apart, 'cartão sem cobrir o item').toBe(true);
  }).toPass();
  return boxes;
}

/** A gravação do "visto": a única ação do servidor que sai do Início durante o tour. */
export const isSeenRequest = (request: Request) =>
  request.method() === 'POST' &&
  request.headers()['next-action'] !== undefined &&
  new URL(request.url()).pathname === '/';
