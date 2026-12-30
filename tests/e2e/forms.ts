import { expect, type Locator, type Page } from '@playwright/test';

const field = (page: Page) => page.getByLabel('Categoria', { exact: true });
export const picker = (page: Page) => page.getByRole('dialog', { name: 'Categoria' });

/**
 * Espera o formulário hidratar antes de digitar. O E2E roda contra `next dev`: o HTML chega antes do React, e o que
 * é digitado nesse intervalo pode se perder ou ficar sem a máscara de centavos ("9990" em vez de "99,90"). O campo
 * de valor (`MoneyInput`) só ganha `data-hydrated="true"` depois que o React o assume.
 */
export async function waitHydrated(moneyField: Locator) {
  await expect(moneyField).toHaveAttribute('data-hydrated', 'true');
}

/** Digita como a pessoa: foco e teclas, sem a checagem de campo editável do `fill` (prova o campo somente leitura). */
export async function typeInto(field: Locator, text: string) {
  await field.focus();
  await field.page().keyboard.type(text);
}

/** Segura os scripts do Next: a página chega do servidor, mas o React só assume no `release()`. Solta sempre no fim. */
export async function withoutReact(page: Page, run: (release: () => void) => Promise<void>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const scripts = /\/_next\/static\/.*\.js/;
  await page.route(scripts, async (route) => {
    await held;
    // enviar sem o React troca de página: o pedido preso já foi cancelado pelo navegador
    await route.continue().catch(() => {});
  });
  try {
    await run(release);
  } finally {
    // com falha no meio, os scripts presos travariam os testes seguintes do mesmo arquivo
    release();
    await page.unroute(scripts);
  }
}

const isSelect = async (page: Page) => (await field(page).evaluate((el) => el.tagName)) === 'SELECT';

/** Abre a grade de categorias do lançamento; repete o toque até a página hidratar. */
export async function openPicker(page: Page) {
  await expect(async () => {
    if (!(await picker(page).isVisible())) await field(page).click({ timeout: 2_000 });
    await expect(picker(page)).toBeVisible({ timeout: 1_000 });
  }).toPass();
}

/** Escolhe a categoria: no lançamento é a grade em painel (CategoryPicker); nos outros formulários, um select. */
export async function pickCategory(page: Page, name: string) {
  if (await isSelect(page)) {
    await field(page).selectOption({ label: name });
    return;
  }
  await openPicker(page);
  await picker(page).getByRole('button', { name, exact: true }).click();
  await expect(picker(page)).toBeHidden();
}

/** A categoria está entre as opções do campo? */
export async function categoryOffered(page: Page, name: string): Promise<boolean> {
  if (await isSelect(page)) return (await field(page).locator('option', { hasText: name }).count()) > 0;
  await openPicker(page);
  const n = await picker(page).getByRole('button', { name, exact: true }).count();
  await page.keyboard.press('Escape');
  await expect(picker(page)).toBeHidden();
  return n > 0;
}

/**
 * Espera a animação de abertura do painel terminar. Com o painel ainda subindo, a opção sai de baixo do ponteiro
 * entre apertar e soltar, e o clique se perde.
 */
export async function panelSettled(panel: Locator) {
  await expect(panel).toBeVisible();
  await panel.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => {}));
}

/** Ação do menu "⋯" (Mais ações) de uma tela de detalhe; repete o toque até a página hidratar. */
export async function moreAction(page: Page, name: string) {
  const menu = page.getByRole('dialog', { name: 'Mais ações' });
  await expect(async () => {
    if (!(await menu.isVisible()))
      await page.getByRole('button', { name: 'Mais ações' }).click({ timeout: 2_000 });
    await expect(menu).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await panelSettled(menu);
  await menu.getByRole('button', { name, exact: true }).click();
}
