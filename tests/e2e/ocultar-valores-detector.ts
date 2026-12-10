import { expect, type Page } from '@playwright/test';

export type TextSample = { where: string; text: string };

/** Sentinela sem centavos soltos de 0/±1: esses dariam falso positivo em ids e contagens. */
export const SENTINELS = [
  '1.234,56',
  '4.567,89',
  '310,07',
  '4,6\u00a0mil',
  '1,2\u00a0mil',
  '2,3\u00a0bi',
  '999.999,99',
  '123456',
  '456789',
  '31007',
  '99999999',
];

const PATTERNS: Array<[string, RegExp]> = [
  // espaço na mesma linha (NBSP incluso): o "R$" solto de um campo vazio e o 1º dígito da linha seguinte não são um valor
  ['BRL completo', /[+\-−]?[^\S\r\n]*R\$[^\S\r\n]*\d[\d.]*,\d{2}/g],
  ['R$ seguido de dígito', /R\$[^\S\r\n]*\d/g],
  ['decimal solto', /(?<![\d.])\d{1,3}(?:\.\d{3})*,\d{2}(?!\d)/g],
  ['compacto', /(?<!\w)\d+(?:,\d)?\s*(?:mil|mi|bi|tri)\b/gi],
];

/** UUID completo, com hífens (id em atributo, href ou URL). Nunca "qualquer hexadecimal": apagaria as sentinelas. */
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function withoutKnownNonMoney(sample: TextSample, allowedFragments: string[]) {
  // Um UUID aleatório pode conter uma sentinela ("…-c310077d0b13"). Vira espaço, para os vizinhos não se juntarem.
  let text = sample.text.replace(UUID, ' ');
  for (const fragment of allowedFragments) text = text.split(fragment).join('');
  // A árvore do Chromium parte o texto livre por linha (375 px): um pedaço (até no meio de uma palavra) do texto
  // permitido também é permitido. Só nos nós de linha da árvore (inlineTextBox/StaticText), nunca no DOM.
  if (sample.where.startsWith('cdp:')) {
    const piece = text.trim();
    for (const fragment of allowedFragments) {
      if (piece.length >= 8 && fragment.includes(piece)) text = '';
    }
  }
  // Quantidade e porcentagem não são dinheiro. Placeholder é isento só no atributo exato.
  text = text.replace(/(?<![\d.])\d{1,3}(?:\.\d{3})*,\d{2}\s*(?:kg|g|ml|l|%)(?![\w])/gi, '');
  if (sample.where.endsWith(':placeholder') && text.trim() === '0,00') return '';
  // No ariaSnapshot o placeholder vem como linha "/placeholder: 0,00" (mesmo texto fixo, sem valor).
  text = text.replace(/^\s*- \/placeholder: 0,00\s*$/gm, '');
  return text;
}

export function moneyLeaks(samples: TextSample[], allowedFragments: string[] = []) {
  const leaks: Array<TextSample & { pattern: string }> = [];
  for (const sample of samples) {
    const text = withoutKnownNonMoney(sample, allowedFragments);
    if (!text) continue;
    for (const [pattern, regex] of PATTERNS) {
      regex.lastIndex = 0;
      if (regex.test(text)) leaks.push({ ...sample, text: text.trim(), pattern });
    }
    for (const sentinel of SENTINELS) {
      if (text.includes(sentinel)) leaks.push({ ...sample, text: text.trim(), pattern: 'sentinela' });
    }
  }
  // O número 890 sem R$ só é dinheiro num rótulo de gráfico; fora dele pode ser contagem ou id.
  for (const sample of samples) {
    if (sample.where.startsWith('svg:text') && /^\s*[+\-−]?\s*890\s*$/.test(sample.text))
      leaks.push({ ...sample, pattern: 'gráfico abaixo de mil' });
  }
  return leaks;
}

export function expectNoLeaks(samples: TextSample[], allowedFragments: string[] = []) {
  expect(moneyLeaks(samples, allowedFragments)).toEqual([]);
}

/** Texto de DOM, inclusive hidden/template, sem os dados reais permitidos em script e input hidden. */
export async function domSamples(page: Page, html?: string): Promise<TextSample[]> {
  return page.evaluate(
    ({ source }) => {
      const parsed = source === undefined ? document : new DOMParser().parseFromString(source, 'text/html');
      const clone = parsed.documentElement.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('script,style,input[type="hidden"]').forEach((el) => el.remove());
      // O campo mascarado guarda o valor real num <input> escondido (é ele que vai no formulário). Só é isento ao lado do
      // botão de máscara; a prova de que não aparece está em `maskedFieldsHidden`.
      const realOf = (root: ParentNode) =>
        [...root.querySelectorAll('input')].filter((i) =>
          i.parentElement?.querySelector('[data-slot="money-masked"]'),
        );
      realOf(clone).forEach((el) => el.remove());
      const samples: Array<{ where: string; text: string }> = [];
      const add = (where: string, text: string | null | undefined) => {
        if (text?.trim()) samples.push({ where, text });
      };

      add('document:title', parsed.title);
      if (source === undefined) {
        add('document:url', location.href);
        add('body:innerText', document.body?.innerText);
      }

      const walk = (root: ParentNode, prefix: string) => {
        const walker = parsed.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          add(`${prefix}:textContent`, node.textContent);
        root.querySelectorAll('*').forEach((el, index) => {
          for (const attr of el.attributes) {
            if (
              attr.name.startsWith('aria-') ||
              attr.name.startsWith('data-') ||
              ['title', 'alt', 'placeholder', 'value'].includes(attr.name)
            )
              add(`${prefix}:${el.tagName.toLowerCase()}[${index}]:${attr.name}`, attr.value);
          }
          if (el.tagName === 'OPTION') add(`${prefix}:option[${index}]`, el.textContent);
          if (el.tagName.toLowerCase() === 'text') add(`svg:text[${index}]`, el.textContent);
          if (el instanceof HTMLTemplateElement) walk(el.content, `${prefix}:template[${index}]`);
        });
      };
      walk(clone, 'dom');

      // O atributo value não acompanha a digitação; o valor atual também entra, menos no hidden isento.
      if (source === undefined)
        document
          .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
            'input:not([type="hidden"]),textarea,select',
          )
          .forEach((el, index) => {
            if (el.tagName === 'INPUT' && el.parentElement?.querySelector('[data-slot="money-masked"]'))
              return;
            add(`form:value[${index}]`, el.value);
          });
      return samples;
    },
    { source: html },
  );
}

export async function ariaSample(page: Page): Promise<TextSample> {
  return { where: 'body:ariaSnapshot', text: await page.locator('body').ariaSnapshot() };
}

/** Árvore completa do Chromium: cobre nome, descrição e valor computados de todos os nós. */
export async function chromiumAxSamples(page: Page): Promise<TextSample[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    type AXValue = { value?: unknown };
    type AXNode = { name?: AXValue; description?: AXValue; value?: AXValue | string };
    const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as { nodes: AXNode[] };
    const samples: TextSample[] = [];
    const add = (node: AXNode, index: number, key: 'name' | 'description' | 'value', raw: unknown) => {
      const value = typeof raw === 'string' ? raw : (raw as AXValue | undefined)?.value;
      if (typeof value === 'string' && value.trim())
        samples.push({ where: `cdp:ax[${index}]:${key}`, text: value });
    };
    nodes.forEach((node, index) => {
      add(node, index, 'name', node.name);
      add(node, index, 'description', node.description);
      add(node, index, 'value', node.value);
    });
    return samples;
  } finally {
    await cdp.detach();
  }
}

export async function allRenderedSamples(page: Page, chromium: boolean) {
  const samples = [...(await domSamples(page)), await ariaSample(page)];
  if (chromium) samples.push(...(await chromiumAxSamples(page)));
  return samples;
}

/** Observa o texto que entra nas regiões vivas durante um erro/toast, não só o estado final. */
export async function watchLiveRegions(page: Page) {
  await page.evaluate(() => {
    const target = window as unknown as { __qaLiveMoneyText?: string[] };
    target.__qaLiveMoneyText = [];
    const read = (node: Node) => {
      const text = node.textContent;
      if (text?.trim()) target.__qaLiveMoneyText!.push(text);
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'characterData') read(record.target);
        record.addedNodes.forEach(read);
      }
    });
    document
      .querySelectorAll('[aria-live]')
      .forEach((region) => observer.observe(region, { subtree: true, childList: true, characterData: true }));
    target.__qaLiveMoneyText.push('__OBSERVER_READY__');
  });
}

export async function liveRegionSamples(page: Page): Promise<TextSample[]> {
  const texts = await page.evaluate(() => {
    const target = window as unknown as { __qaLiveMoneyText?: string[] };
    return target.__qaLiveMoneyText ?? [];
  });
  expect(texts).toContain('__OBSERVER_READY__');
  return texts
    .filter((text) => text !== '__OBSERVER_READY__')
    .map((text, index) => ({
      where: `aria-live:mutation[${index}]`,
      text,
    }));
}

/** Cada input real de um campo mascarado fica fora da tela e fora da árvore de acessibilidade (display:none). */
export async function maskedFieldsHidden(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-slot="money-masked"]')].flatMap((button) => {
      const input = button.parentElement?.querySelector('input');
      if (!input) return ['campo mascarado sem input real'];
      const style = getComputedStyle(input);
      return style.display === 'none' && input.getClientRects().length === 0 ? [] : ['input real visível'];
    }),
  );
}
