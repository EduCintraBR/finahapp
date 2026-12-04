import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Um pendente na lista da Início. A lista mostra só os 3 primeiros (U3): se houver mais, abre a lista inteira antes
 * de procurar. O clique repete até a página hidratar (antes disso o botão ainda não responde). Confere que o item
 * está na lista: se o lançamento não foi gravado, o erro aparece aqui, e não como um clique que espera até o fim.
 */
export async function homePending(page: Page, text: string) {
  const region = page.getByRole('region', { name: 'Pendentes' });
  await expect(region).toBeVisible();
  const more = region.getByRole('button', { name: /^Ver todos os \d+ pendentes|^Ver menos/ });
  if (await more.isVisible()) {
    await expect(async () => {
      if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click({ timeout: 2_000 });
      await expect(more).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
    }).toPass();
  }
  const item = region.getByRole('listitem').filter({ hasText: text });
  await expect(item).toBeVisible();
  return item;
}

/**
 * Toca em "Paguei" (ou "Recebi") de um pendente até o painel de baixa abrir. Antes de a página hidratar o botão não
 * responde; no CI, mais lento, um toque só às vezes se perdia e o teste esperava o painel até estourar o tempo.
 */
export async function openPayment(page: Page, item: Locator, name = 'Paguei') {
  const dialog = page.getByRole('dialog');
  await expect(async () => {
    if (!(await dialog.isVisible())) await item.getByRole('button', { name }).click({ timeout: 2_000 });
    await expect(dialog).toBeVisible({ timeout: 1_000 });
  }).toPass();
  return dialog;
}

/**
 * Toca num link da Início (como os cards do mês) até a navegação acontecer. Um toque durante a hidratação às vezes
 * se perdia e a página ficava na Início; repetir o toque no mesmo link leva ao mesmo lugar.
 */
export async function followLink(page: Page, link: Locator, url: RegExp) {
  await expect(async () => {
    if (!url.test(page.url())) await link.click({ timeout: 2_000 });
    await expect(page).toHaveURL(url, { timeout: 5_000 });
  }).toPass();
}

/**
 * Texto de um elemento, só depois de ele estar visível. Com os `loading.tsx`, a tela chega em streaming: o conteúdo
 * fica num `<div hidden>` até trocar de lugar com o esqueleto, e o `innerText` de um elemento escondido vem sem as
 * quebras de linha e com o que só aparece em telas maiores (`hidden sm:inline`). Use no lugar de `.innerText()`.
 */
export async function visibleText(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.innerText();
}
