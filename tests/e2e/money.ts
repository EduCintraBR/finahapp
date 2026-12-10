import { expect, type Locator } from '@playwright/test';

/** Tudo o que a tela diz, para quem vê e para o leitor de tela. Porcentagem com casas decimais não é dinheiro. */
export async function expectNoMoney(scope: Locator) {
  // <script> e <style> não são ditos pela tela: o Next deixa dados internos neles ("93,444", "minmax(0,22rem)")
  const said = await scope.evaluate((root) =>
    [root, ...root.querySelectorAll(':not(script, style)')].flatMap((el) => [
      ...[...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? ''),
      ...['aria-label', 'aria-description', 'aria-valuetext', 'title', 'alt'].map(
        (a) => el.getAttribute(a) ?? '',
      ),
      // "0,00" é o exemplo fixo do campo vazio, não um valor da pessoa
      (el.getAttribute('placeholder') ?? '').replace(/^0,00$/, ''),
    ]),
  );
  expect(said.filter((t) => /\d,\d{2}(?!\d*\s?%)|\d mil\b|R\$\s*[-−]?\d/.test(t))).toEqual([]);
  // a máscara nunca leva sinal nem cor de valor
  const masks = scope.getByText('R$ ••••', { exact: true });
  const colors = await masks.evaluateAll((els) =>
    els
      .filter((el) => el.closest('.text-destructive, .text-income'))
      .map((el) => el.parentElement!.outerHTML),
  );
  expect(colors).toEqual([]);
  expect(await scope.innerText()).not.toMatch(/[+−-]\s*R\$/);
}
