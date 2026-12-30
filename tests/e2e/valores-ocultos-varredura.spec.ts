/**
 * "Ocultar valores", varredura de PRONTO (EDU-8 / PR-C), 375px. Percorre as telas e prova que, com o olho ligado, nenhuma
 * mostra dinheiro: no HTML inicial (sem JavaScript), no DOM, nos atributos, na árvore de acessibilidade, nas regiões
 * vivas e no texto copiado. Depois, os 3 testes exigidos pelo CEO: "Voltar", árvore de acessibilidade e WebKit 375×812.
 * Só dados fictícios (ocultar-valores-seed.ts). Os formatos são provados com o recurso desligado (o detector não é cego).
 *
 * Cobertura: SCREENS varre todas as telas com dinheiro (A, B1 e B2); EXEMPT lista as sem dinheiro, com motivo. O teste de
 * cobertura falha se uma rota nova não estiver em nenhuma das duas. O arquivo fica depois de valores-ocultos-telas no
 * alfabeto: o seed do B2 cria empréstimo, orçamento, fixo e benefício, que as outras specs esperam não encontrar.
 * O que isto NÃO prova (VoiceOver/TalkBack/NVDA, Safari e iPhone reais, teclado virtual, limite de 7 dias do cookie
 * no Safari, gesto de voltar do iOS) fica no roteiro manual do EDU-8.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page, type Request } from '@playwright/test';
import { today } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { pickCategory, waitHydrated } from './forms';
import { homePending, openPayment } from './home';
import { expectAlvo } from './alvo';
import { login } from './login';
import {
  allRenderedSamples,
  chromiumAxSamples,
  domSamples,
  expectNoLeaks,
  liveRegionSamples,
  maskedFieldsHidden,
  moneyLeaks,
  watchLiveRegions,
  type TextSample,
} from './ocultar-valores-detector';
import {
  cleanupOcultar,
  FREE_TEXT,
  REFUND_CATEGORY,
  seedOcultar,
  type OcultarIds,
} from './ocultar-valores-seed';

test.describe.configure({ mode: 'serial' });

const COOKIE = 'finah-hide-values';
/** Exemplo fixo do texto de ajuda de /beneficios/novo (benefit-forms.tsx): não é dado da pessoa. Só este trecho exato. */
const HELP_EXAMPLE = '(ex.: R$ 1.000,00 multibenefícios e R$ 500,00 refeição)';
const ALLOWED = [FREE_TEXT, HELP_EXAMPLE]; // FREE_TEXT: exceção deliberada do CEO (texto digitado); só os textos exatos
const CHROMIUM = (name: string) => name === 'chromium';

let page: Page;
let ids: OcultarIds;

const eye = (scope: Page, state: 'hide' | 'show' = 'hide') =>
  scope
    .getByRole('banner')
    .getByRole('button', { name: state === 'hide' ? 'Ocultar valores' : 'Mostrar valores', exact: true });
/** Tela pronta: atalhos ligados (hidratou) e sem o esqueleto "Carregando…" (no CI o /cartoes demora a sair dele). */
const ready = async (scope: Page) => {
  await expect(scope.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await expect(scope.locator('main [role="status"]', { hasText: 'Carregando' })).toHaveCount(0, {
    timeout: 30_000,
  });
};
const nav = (scope: Page) => scope.getByRole('navigation', { name: 'Navegação principal' });

async function setHidden(context: BrowserContext, hidden: boolean) {
  await context.clearCookies({ name: COOKIE });
  if (hidden) await context.addCookies([{ name: COOKIE, value: '1', url: e2eEnv.baseURL, sameSite: 'Lax' }]);
}

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(150_000);
  page = await browser.newPage();
  await expect(async () => login(page, e2eEnv.users.rodrigo)).toPass({ timeout: 120_000 });
  ids = await seedOcultar();
});
test.afterAll(async () => {
  if (ids) await cleanupOcultar(ids);
  await page.close();
});

// ---------- 1. cobertura por glob: rota nova sem decisão falha ----------
const APP_DIR = join(process.cwd(), 'src/app/(app)');
function pageRoutes(dir = APP_DIR, segs: string[] = []): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory())
      out.push(...pageRoutes(full, /^\(.*\)$/.test(name) ? segs : [...segs, name]));
    else if (name === 'page.tsx') out.push('/' + segs.join('/'));
  }
  return out.sort();
}

/** Toda tela do app com dinheiro (A, B1 e B2). [id], [invoiceId] e [planId] viram o id do seed. */
const SCREENS = [
  '/',
  '/ajustes',
  '/beneficios',
  '/beneficios/[id]',
  '/beneficios/novo',
  '/cartoes',
  '/cartoes/novo',
  '/cartoes/[id]',
  '/cartoes/[id]/em-andamento',
  '/cartoes/[id]/importar',
  '/cartoes/faturas/[invoiceId]',
  '/cartoes/compras/[planId]',
  '/conta/conferencia',
  '/emprestimos',
  '/emprestimos/[id]',
  '/emprestimos/novo',
  '/fixos',
  '/fixos/[id]',
  '/fixos/novo',
  '/importacoes/[batchId]',
  '/lancamentos',
  '/lancamentos/[id]',
  '/lancamentos/novo',
  '/lancamentos/importar',
  '/mais',
  '/orcamentos',
  '/orcamentos/[id]',
  '/relatorios',
  '/relatorios/categoria/[id]',
  '/relatorios/projecao',
  '/resumo/[tipo]',
  '/resumo/previsto',
];
/**
 * Telas varridas que não precisam mostrar dinheiro com os valores visíveis: formulário vazio ou menu. O controle exige
 * dinheiro visível em todas as outras; nestas não afirma nada (o que elas mostram depende das outras specs).
 */
const NO_MONEY_VISIBLE: Record<string, string> = {
  '/beneficios/novo': 'formulário de cadastro vazio',
  '/cartoes/novo': 'formulário de cadastro vazio',
  '/cartoes/[id]/em-andamento': 'formulário de parcelamento antigo, vazio',
  '/cartoes/[id]/importar': 'envio de arquivo, sem linhas',
  '/conta/conferencia': 'o saldo do app só aparece na prévia e no histórico (teste dedicado nos painéis)',
  '/emprestimos/novo': 'formulário de cadastro vazio',
  '/fixos/novo': 'formulário de cadastro vazio',
  '/lancamentos/importar': 'envio de arquivo, sem linhas',
  '/lancamentos/novo': 'formulário de lançamento vazio',
  '/mais': 'menu de atalhos',
};
/** Mesmas telas com os outros valores de [tipo] (a rota é uma só, o conteúdo muda). */
const EXTRA_URLS = ['/resumo/entrou', '/resumo/saiu', '/resumo/a-receber'];
/** Fora do recurso, com motivo. Sem motivo o teste falha.  */
const EXEMPT: Record<string, string> = {
  '/ajustes/categorias': 'só nomes e ícones de categoria, sem valor',
  '/categorias': 'só nomes e ícones',
  '/categorias/[id]': 'formulário de nome e ícone',
  '/categorias/nova': 'formulário de nome e ícone',
  '/categorias/subcategorias': 'só nomes de subcategoria, sem valor',
  '/categorias/subcategorias/nova': 'formulário de nome',
  '/casa':
    'estoque da casa: quantidades e locais; sem formatBRL, Amount nem MoneyInput (conferido no código)',
  '/casa/buscar': 'busca por nome de produto',
  '/casa/categorias': 'só nomes',
  '/casa/compras':
    'lista de compras por quantidade; sem formatBRL, Amount nem MoneyInput (conferido no código)',
  '/casa/entrada':
    'entrada de estoque por quantidade; sem formatBRL, Amount nem MoneyInput (conferido no código)',
  '/casa/estoque': 'estoque por quantidade; sem formatBRL, Amount nem MoneyInput (conferido no código)',
  '/casa/etiquetas': 'só nomes',
  '/casa/locais': 'só nomes',
  '/casa/lotes/[id]':
    'lote por quantidade e validade; sem formatBRL, Amount nem MoneyInput (conferido no código)',
  '/casa/mais': 'menu',
  '/casa/pessoas': 'só nomes',
  '/casa/produtos/[id]': 'produto por quantidade; sem formatBRL, Amount nem MoneyInput (conferido no código)',
  '/casa/produtos/[id]/editar':
    'formulário de produto; sem formatBRL, Amount nem MoneyInput (conferido no código)',
  '/casa/produtos/novo': 'formulário de produto; sem formatBRL, Amount nem MoneyInput (conferido no código)',
  '/casa/rodizio': 'rodízio de tarefas',
};

test('cobertura: toda page.tsx de (app) está em SCREENS ou EXEMPT com motivo', () => {
  const decided = new Set([...SCREENS, ...Object.keys(EXEMPT)]);
  const found = pageRoutes();
  expect(
    found.filter((r) => !decided.has(r)),
    'rota nova sem decisão',
  ).toEqual([]);
  expect(
    [...decided].filter((r) => !found.includes(r)),
    'rota removida ainda listada',
  ).toEqual([]);
  for (const [route, why] of Object.entries(EXEMPT)) expect(why.length, route).toBeGreaterThan(3);
  test.info().annotations.push({
    type: 'cobertura',
    description: `varridas ${SCREENS.length + EXTRA_URLS.length}; isentas ${Object.keys(EXEMPT).length}`,
  });
});

function resolve(route: string): string {
  const [, root] = route.split('/');
  const byRoot: Record<string, string> = {
    lancamentos: ids.entry,
    cartoes: ids.card,
    beneficios: ids.benefit,
    emprestimos: ids.loan,
    fixos: ids.template,
    orcamentos: ids.budget,
    relatorios: ids.category,
  };
  return route
    .replace('[batchId]', ids.batch)
    .replace('[tipo]', 'a-pagar')
    .replace('[invoiceId]', ids.invoice)
    .replace('[planId]', ids.plan)
    .replace('[id]', byRoot[root!] ?? 'sem-id');
}

// ---------- 2. o detector não é cego ----------
test.describe('detector', () => {
  test('formatos: "4,6 mil", "R$ 4,6 mil" e negativo casam; "1,25 kg", "12,34%", "2 minutos", parcela e placeholder não', () => {
    const at = (text: string): TextSample[] => [{ where: 'unit', text }];
    expect(moneyLeaks(at('4,6 mil'))).not.toEqual([]);
    expect(moneyLeaks(at('R$ 4,6 mil'))).not.toEqual([]);
    expect(moneyLeaks(at('2,3 bi'))).not.toEqual([]);
    expect(moneyLeaks(at('−R$ 310,07'))).not.toEqual([]);
    expect(moneyLeaks(at('R$ 890'))).not.toEqual([]);
    expect(moneyLeaks([{ where: 'svg:text[0]', text: '890' }])).not.toEqual([]);
    expect(moneyLeaks(at('1,25 kg'))).toEqual([]);
    expect(moneyLeaks(at('12,34%'))).toEqual([]);
    expect(moneyLeaks(at('2 minutos'))).toEqual([]);
    expect(moneyLeaks(at('3 mi'))).not.toEqual([]); // "mi" com fronteira de palavra
    expect(moneyLeaks(at('minha conta'))).toEqual([]);
    expect(moneyLeaks(at('parcela 3/12'))).toEqual([]);
    expect(moneyLeaks([{ where: 'x:placeholder', text: '0,00' }])).toEqual([]);
    expect(moneyLeaks(at(FREE_TEXT), ALLOWED)).toEqual([]);
  });

  test('UUID: sentinela dentro do id não é valor; valor fora dele, mesmo no mesmo texto, continua pego', () => {
    const uuid = '68bc72e6-9226-47c1-8eec-c310077d0b13'; // o id do falso positivo (tem "31007")
    const attr = (text: string): TextSample[] => [{ where: 'dom:a[0]:data-entry-id', text }];
    expect(moneyLeaks(attr(uuid))).toEqual([]);
    expect(moneyLeaks(attr(uuid.toUpperCase()))).toEqual([]);
    for (const id of [
      'a7f31007-2c4b-4d8e-9f10-6b2e4c8d1a3f',
      '0b9e2f4a-1c3d-4e5f-8a7b-123456c9d0e1',
      'c1d2e3f4-a5b6-4c7d-8e9f-0a456789b1c2',
      '99999999-e29b-41d4-a716-446655440000',
    ])
      expect(moneyLeaks(attr(id))).toEqual([]);
    expect(
      moneyLeaks([{ where: 'document:url', text: `http://localhost:3100/lancamentos/${uuid}?mes=2026-12` }]),
    ).toEqual([]);
    expect(moneyLeaks(attr(`${uuid} 31007`))).not.toEqual([]);
    expect(moneyLeaks(attr(`${uuid} R$ 310,07`))).not.toEqual([]);
    expect(moneyLeaks(attr(`${uuid}-31007`))).not.toEqual([]);
    expect(moneyLeaks(attr(`${uuid}31007`))).not.toEqual([]); // sem fronteira: não é UUID, a sentinela fica
  });

  test('linha da árvore do Chromium: só é isento o que, no nó de origem, é de um trecho permitido inteiro', () => {
    const line = (text: string, origin?: string): TextSample[] => [{ where: 'cdp:ax[0]:name', text, origin }];
    // pedaço igual ao do texto permitido, mas sem o trecho inteiro na origem
    expect(moneyLeaks(line('R$ 300,00'), ALLOWED)).not.toEqual([]);
    expect(moneyLeaks(line('R$ 300,00', 'Falta pagar R$ 300,00'), ALLOWED)).not.toEqual([]);
    expect(moneyLeaks(line('R$ 1.000,00', 'Saldo de R$ 1.000,00'), ALLOWED)).not.toEqual([]);
    // com o trecho inteiro na origem: o corte pode cair no meio de uma palavra
    expect(moneyLeaks(line('cela R$ 300,00', FREE_TEXT), ALLOWED)).toEqual([]);
    expect(moneyLeaks(line('300,00', FREE_TEXT), ALLOWED)).toEqual([]);
    // no desktop a linha leva o fim do exemplo e o que vem depois dele
    const help = `Cada carteira ${HELP_EXAMPLE}. Fim.`;
    expect(moneyLeaks(line('500,00 refeição). Fim.', help), ALLOWED)).toEqual([]);
    // o que está fora do trecho continua pego, na mesma linha ou repetido na origem
    expect(moneyLeaks(line('300,00 e 12,00', `${FREE_TEXT} e 12,00`), ALLOWED)).not.toEqual([]);
    expect(moneyLeaks(line('R$ 300,00', `${FREE_TEXT} e R$ 300,00`), ALLOWED)).not.toEqual([]);
  });

  test('atributos content (meta) e href também são lidos; arquivo do Next com hash não é valor', async () => {
    const leaks = async (html: string) => moneyLeaks(await domSamples(page, html));
    expect(await leaks('<meta name="description" content="Saldo R$ 310,07">')).not.toEqual([]);
    expect(await leaks('<a href="/lancamentos?valor=31007">x</a>')).not.toEqual([]);
    expect(await leaks('<a href="/lancamentos?valor=999%2C99">x</a>')).not.toEqual([]);
    expect(await leaks('<link rel="stylesheet" href="/_next/static/css/a31007.css?v=123456">')).toEqual([]);
    expect(await leaks('<a href="/lancamentos?mes=2026-12">x</a>')).toEqual([]);
  });

  test('URL da página: a vírgula codificada também é lida', async () => {
    await page.evaluate(() => history.replaceState(null, '', '?valor=999%2C99'));
    const url = (await domSamples(page)).filter((sample) => sample.where === 'document:url');
    expect(moneyLeaks(url)).not.toEqual([]);
  });

  test('com os valores VISÍVEIS o detector acha cada formato presente nas telas varridas', async ({}, testInfo) => {
    const chromium = CHROMIUM(testInfo.project.use.browserName ?? '');
    await setHidden(page.context(), false);
    const found = new Set<string>();
    for (const route of ['/', '/lancamentos', '/cartoes', `/cartoes/${ids.card}`]) {
      await page.goto(route);
      await ready(page);
      for (const leak of moneyLeaks(await allRenderedSamples(page, chromium), ALLOWED))
        found.add(leak.pattern);
    }
    test.info().annotations.push({ type: 'formatos-achados', description: [...found].sort().join(', ') });
    expect([...found]).toEqual(
      expect.arrayContaining(['BRL completo', 'R$ seguido de dígito', 'decimal solto', 'sentinela']),
    );
    // sinal de negativo: a conta ficou negativa de propósito
    await page.goto('/');
    await ready(page);
    expect(await page.locator('main').innerText()).toMatch(/[−-]\s*R\$/);
  });

  /** Controle por rota: com o olho desligado o detector tem que achar dinheiro em toda tela varrida, menos as listadas. */
  test('controle: com os valores visíveis o detector acha dinheiro em cada tela varrida (menos as sem valor, com motivo)', async ({}, testInfo) => {
    test.slow();
    const chromium = CHROMIUM(testInfo.project.use.browserName ?? '');
    await setHidden(page.context(), false);
    const semDinheiro: string[] = [];
    for (const route of [...SCREENS, ...EXTRA_URLS].filter((r) => !(r in NO_MONEY_VISIBLE))) {
      await page.goto(resolve(route));
      await ready(page);
      // a tela pode navegar sozinha logo após hidratar (ex.: /beneficios redireciona para /cartoes): repete a leitura até assentar
      try {
        await expect(async () => {
          const count = moneyLeaks(await allRenderedSamples(page, chromium), ALLOWED).length;
          expect(count, route).toBeGreaterThan(0);
        }).toPass({ timeout: 10_000 });
      } catch {
        semDinheiro.push(route);
      }
    }
    expect(semDinheiro, 'telas sem dinheiro visível: o detector não prova nada nelas').toEqual([]);
  });
});

// ---------- 3. cada tela, oculta ----------
test.describe('modo oculto, por rota', () => {
  for (const route of [...SCREENS, ...EXTRA_URLS]) {
    test(`oculto: ${route}`, async ({}, testInfo) => {
      const chromium = CHROMIUM(testInfo.project.use.browserName ?? '');
      await setHidden(page.context(), true);
      const url = resolve(route);
      // (a) primeiro HTML, sem JavaScript: prova "sem piscar valor"
      const res = await page.request.get(url, {
        headers: { accept: 'text/html', 'sec-fetch-dest': 'document' },
      });
      expect(res.status(), url).toBeLessThan(400);
      expectNoLeaks(await domSamples(page, await res.text()), ALLOWED);
      // (b) página renderizada: DOM, atributos, árvore de acessibilidade (e a completa do Chromium)
      await page.goto(url);
      await ready(page);
      await expect(eye(page, 'show')).toBeVisible();
      expectNoLeaks(await allRenderedSamples(page, chromium), ALLOWED);
      expect(await page.title(), 'título').not.toMatch(/R\$|\d,\d{2}/);
      expect(new URL(page.url()).search, 'endereço').not.toMatch(/\d,\d{2}|R\$/);
      expect(await maskedFieldsHidden(page), 'input real do campo mascarado').toEqual([]);
      // (c) sem sinal colado à máscara e sem cor de valor
      const colored = await page.evaluate(() =>
        [...document.querySelectorAll('.text-income,.text-destructive')]
          .filter((e) => /R\$|••••|valor oculto|\d,\d/.test(e.textContent ?? ''))
          .map((e) => (e.textContent ?? '').trim()),
      );
      expect(colored, 'cor de valor').toEqual([]);
      expect(await page.locator('body').innerText(), 'sinal colado à máscara').not.toMatch(
        /[+\-−]\s*R\$ ••••|R\$ ••••\s*[+\-−]/,
      );
      // (d) selecionar tudo e copiar: sem valor (caso 12 da Cibersecurity)
      const selected = await page.evaluate(() => {
        getSelection()?.selectAllChildren(document.body);
        return String(getSelection());
      });
      expectNoLeaks([{ where: 'copy:selectAll', text: selected }], ALLOWED);
    });
  }

  test('negativo e limite estourado: o sinal, a cor e a frase de saldo saem; prazo e situação ficam', async () => {
    await setHidden(page.context(), true);
    for (const route of ['/', '/cartoes', `/cartoes/${ids.card}`]) {
      await page.goto(route);
      await ready(page);
      const text = await page.locator('body').innerText();
      expect(text, `${route}: frase de sinal`).not.toMatch(
        /no vermelho|fica negativ|já fica negativa|saldo negativo|Nenhum dia negativo/i,
      );
    }
    await page.goto('/cartoes');
    await ready(page);
    expect(await page.locator('main').innerText()).toMatch(/Aberta|Fechada|Atrasada|Vence/); // a situação da fatura fica
  });

  test('/relatorios: categoria com total negativo mostra 0% e a cor da fatia, sem sinal de menos', async () => {
    // o detector apaga todo "N%", então o sinal do percentual é conferido aqui (EDU-40)
    const row = () =>
      page
        .getByRole('list', { name: 'Gasto por categoria' })
        .getByRole('listitem')
        .filter({ hasText: REFUND_CATEGORY });
    const dotIsGray = () =>
      row()
        .getByTestId('category-dot')
        .evaluate((dot) => {
          const gray = document.createElement('span');
          gray.style.background = 'var(--muted-foreground)';
          document.body.append(gray);
          const same = getComputedStyle(gray).backgroundColor === getComputedStyle(dot).backgroundColor;
          gray.remove();
          return same;
        });
    // controle: visível, a massa dá mesmo percentual negativo e marcador cinza
    await setHidden(page.context(), false);
    await page.goto('/relatorios?visao=bruto');
    await ready(page);
    await expect(row()).toContainText(/[−-]\d+%/);
    expect(await dotIsGray(), 'marcador visível').toBe(true);
    await setHidden(page.context(), true);
    await page.goto('/relatorios?visao=bruto');
    await ready(page);
    await expect(row()).toContainText(/(^|\D)0%/);
    expect(await page.locator('main').innerText(), 'percentual negativo').not.toMatch(/[−-]\d+%/);
    expect(await dotIsGray(), 'marcador oculto').toBe(false);
  });

  test('gráficos de valores no tempo viram o bloco "Valores ocultos": sem recharts, sem tabela com número, sem dica com valor', async () => {
    await setHidden(page.context(), true);
    const chartRoutes = [
      '/',
      '/lancamentos',
      '/relatorios',
      '/relatorios/projecao',
      '/relatorios/categoria/[id]',
      '/orcamentos/[id]',
      '/resumo/previsto',
    ].map(resolve);
    for (const route of chartRoutes) {
      await page.goto(route);
      await ready(page);
      // a rosca de categorias fica de propósito (só porcentagens; o total no centro e a legenda saem como máscara)
      expect(
        await page
          .locator('.recharts-wrapper')
          .evaluateAll((els) => els.filter((e) => !e.closest('[aria-label^="Gastos por categoria"]')).length),
        `${route}: gráfico de valores montado`,
      ).toBe(0);
      expect(
        await page.getByRole('button', { name: /Ver em tabela/ }).count(),
        `${route}: Ver em tabela`,
      ).toBe(0);
      const labels = await page
        .locator('[title],[aria-label]')
        .evaluateAll((els) =>
          els.map((e) => `${e.getAttribute('title') ?? ''} ${e.getAttribute('aria-label') ?? ''}`),
        );
      const hints = labels
        .map((t) => ALLOWED.reduce((text, fragment) => text.split(fragment).join(''), t))
        .filter((t) => /\d,\d{2}|R\$\s*\d/.test(t));
      expect(hints, `${route}: dica ou rótulo com valor`).toEqual([]);
    }
  });
});

// ---------- 4. com painéis e formulários (casos 5, 6 e 11 da Cibersecurity) ----------
test.describe('painéis e formulários', () => {
  test('painel aberto só pelo botão, sem tocar no campo: nenhum valor, nem com foco automático nem com Tab', async ({}, testInfo) => {
    const chromium = CHROMIUM(testInfo.project.use.browserName ?? '');
    await setHidden(page.context(), true);
    await page.goto('/');
    await ready(page);
    const dialog = await openPayment(page, await homePending(page, 'QA Ocultar Mercado'));
    await watchLiveRegions(page);
    expectNoLeaks(await allRenderedSamples(page, chromium), ALLOWED);
    await page.keyboard.press('Tab');
    expectNoLeaks(await allRenderedSamples(page, chromium), ALLOWED);
    expectNoLeaks(await liveRegionSamples(page), ALLOWED);
    expect(await maskedFieldsHidden(page)).toEqual([]);
    await expect(dialog.getByRole('button', { name: 'Mostrar valores', exact: true })).toBeVisible(); // olho dentro da folha
    await page.keyboard.press('Escape');
  });

  test('ocultar com o painel de pagamento JÁ aberto: o valor some na hora, dentro da folha', async ({}, testInfo) => {
    const chromium = CHROMIUM(testInfo.project.use.browserName ?? '');
    await setHidden(page.context(), false);
    await page.goto('/');
    await ready(page);
    const dialog = await openPayment(page, await homePending(page, 'QA Ocultar Mercado'));
    await expect(dialog.getByRole('textbox').first()).toHaveValue(/\d/); // visível antes de ocultar
    await dialog.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Mostrar valores', exact: true })).toBeVisible();
    expectNoLeaks(await allRenderedSamples(page, chromium), ALLOWED);
    await page.keyboard.press('Escape');
  });

  test('formulário oculto: exatamente UM campo de valor no envio, com os centavos digitados e nunca a máscara', async () => {
    await setHidden(page.context(), true);
    await page.goto('/lancamentos/novo');
    await ready(page);
    const value = page.getByLabel('Valor', { exact: true });
    await waitHydrated(value);
    await value.click();
    await page.keyboard.type('98765');
    await page.getByLabel('Descrição').fill('QA Ocultar envio');
    await pickCategory(page, 'Contas da casa');
    await page.getByRole('radio', { name: 'Despesa' }).click();
    await page.locator('#date').fill(today());
    const bodies: string[] = [];
    const keepBody = (r: Request) => {
      if (r.method() === 'POST') bodies.push(r.postData() ?? '');
    };
    page.on('request', keepBody);
    await page.getByRole('button', { name: 'Lançar', exact: true }).click();
    await expect(page).toHaveURL(/\/lancamentos(\?|$)/);
    page.off('request', keepBody); // a página é compartilhada pelos testes seguintes
    const amountFields = bodies.flatMap((b) => b.match(/name="[^"]*(?:amount|valor)[^"]*"/gi) ?? []);
    expect(amountFields.length, 'campos de valor no envio').toBe(1);
    expect(bodies.join(' ')).not.toContain('••••');
    expect(bodies.join(' ')).toContain('987,65');
    // o lançamento criado aqui é apagado pelo cleanupOcultar (descrição "QA Ocultar envio")
  });
  test('painéis do B2 abertos só pelo botão (orçamento, fixo, benefício, parcela) e prévia da conferência: nenhum valor', async ({}, testInfo) => {
    test.slow();
    const chromium = CHROMIUM(testInfo.project.use.browserName ?? '');
    const sheets: Array<{ route: string; button: string | RegExp; dialog: string }> = [
      { route: '/orcamentos/[id]', button: 'Mudar o valor', dialog: 'Contas da casa' },
      { route: '/fixos/[id]', button: 'Editar', dialog: 'Alterar a partir de um mês' },
      { route: '/beneficios/[id]', button: 'Editar', dialog: 'Editar cartão de benefícios' },
      { route: '/emprestimos/[id]', button: /^Pagar 1 parcela/, dialog: 'Pagar parcelas' },
    ];
    await setHidden(page.context(), true);
    for (const c of sheets) {
      await page.goto(resolve(c.route));
      await ready(page);
      const sheet = page.getByRole('dialog', { name: c.dialog });
      await expect(async () => {
        if (!(await sheet.isVisible()))
          await page
            .getByRole('button', { name: c.button, exact: typeof c.button === 'string' })
            .click({ timeout: 2_000 });
        await expect(sheet).toBeVisible({ timeout: 1_000 });
      }, c.route).toPass();
      expectNoLeaks(await allRenderedSamples(page, chromium), ALLOWED);
      expect(await maskedFieldsHidden(page), c.route).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    }
    // conferência de saldo: a prévia mostra o saldo do app e a diferença; com o olho ligado saem como máscara
    for (const hidden of [true, false]) {
      await setHidden(page.context(), hidden);
      await page.goto('/conta/conferencia');
      await ready(page);
      await waitHydrated(page.getByLabel('Saldo no banco'));
      await page.getByLabel('Saldo no banco').fill('12345');
      await page.getByRole('button', { name: 'Ver saldo do app nessa data' }).click();
      await expect(page.getByText(/^Saldo do app em/)).toBeVisible();
      const leaks = moneyLeaks(await allRenderedSamples(page, chromium), ALLOWED);
      if (hidden) expect(leaks).toEqual([]);
      else expect(leaks, 'controle: a prévia com o olho desligado mostra dinheiro').not.toEqual([]);
    }
    await setHidden(page.context(), true);
  });
});

// ---------- 5. persistência e cookie (casos 10 da Cibersecurity) ----------
test.describe('persistência', () => {
  test('"Sair" mantém o cookie; contexto novo com o cookie abre oculto; cookie estranho conta como oculto', async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    await setHidden(page.context(), false);
    await page.goto('/');
    await ready(page);
    await eye(page).click();
    await expect(eye(page, 'show')).toBeVisible();
    const state = await page.context().storageState();
    const other = await browser.newContext({ storageState: state, locale: 'pt-BR' });
    const p2 = await other.newPage();
    await p2.goto('/');
    await ready(p2);
    expectNoLeaks(await domSamples(p2), ALLOWED);
    await other.close();
    await page.context().addCookies([{ name: COOKIE, value: 'sim', url: e2eEnv.baseURL }]);
    await page.goto('/');
    await ready(page);
    expectNoLeaks(await domSamples(page), ALLOWED);
    // "Sair" não apaga a escolha; entra de novo para as próximas
    await setHidden(page.context(), true);
    await page.goto('/sair').catch(() => undefined);
    expect((await page.context().cookies()).some((c) => c.name === COOKIE && c.value === '1')).toBe(true);
    // o WebKit do CI às vezes preenche o formulário antes da hidratação e o email volta vazio: tenta de novo, como no beforeAll
    await expect(async () => login(page, e2eEnv.users.rodrigo)).toPass({ timeout: 90_000 });
  });
});

// ---------- 6. os 3 testes exigidos pelo CEO ----------
test.describe('@voltar "Voltar" do navegador', () => {
  test('A → B → ocultar → Voltar → A: nenhum quadro com valor; Avançar idem; mostrar e voltar mantém o estado atual', async ({}, testInfo) => {
    const chromium = CHROMIUM(testInfo.project.use.browserName ?? '');
    await setHidden(page.context(), false);
    await page.goto('/lancamentos');
    await ready(page);
    await expect(page.getByText('1.234,56').first()).toBeVisible(); // A vista com valores (vai para o cache do Next)
    await nav(page).getByRole('link', { name: 'Início', exact: true }).click(); // B
    await expect(page).toHaveURL(/\/$/);
    await ready(page);
    await eye(page).click();
    await expect(eye(page, 'show')).toBeVisible();
    // observador de quadros: grava todo texto novo no DOM durante a volta, e cada pageshow (bfcache)
    await page.evaluate(() => {
      const w = window as unknown as { __frames: string[] };
      w.__frames = [];
      const snap = () => w.__frames.push(document.body.innerText);
      new MutationObserver(snap).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      addEventListener('pageshow', snap);
    });
    await page.goBack();
    await expect(page).toHaveURL(/\/lancamentos/);
    await ready(page);
    const frames = await page.evaluate(() => (window as unknown as { __frames?: string[] }).__frames ?? []);
    testInfo.annotations.push({ type: 'quadros-na-volta', description: String(frames.length) });
    expectNoLeaks(
      [
        ...frames.map((text, i) => ({ where: `voltar:quadro[${i}]`, text })),
        ...(await allRenderedSamples(page, chromium)),
      ],
      ALLOWED,
    );
    await expect(eye(page, 'show')).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(/\/$/);
    expectNoLeaks(await domSamples(page), ALLOWED);
    await page.goBack();
    await expect(page).toHaveURL(/\/lancamentos/);
    expectNoLeaks(await domSamples(page), ALLOWED);
    // sentido inverso: mostrar e voltar para uma tela vista oculta mostra o estado ATUAL (visível)
    await eye(page, 'show').click();
    await page.goForward();
    await expect(page).toHaveURL(/\/$/);
    await expect(eye(page)).toBeVisible();
    await expect(page.getByTestId('balance-main')).toContainText(/\d/);
  });

  test('recarregar do histórico (sem cache do Next) e reabrir a aba: abre oculto, sem quadro com valor', async ({}, testInfo) => {
    const chromium = CHROMIUM(testInfo.project.use.browserName ?? '');
    await setHidden(page.context(), true);
    await page.goto('/cartoes');
    await ready(page);
    await page.goto('/lancamentos');
    await ready(page);
    await page.goBack();
    await page.reload();
    await ready(page);
    expectNoLeaks(await allRenderedSamples(page, chromium), ALLOWED);
  });
});

test.describe('@leitor-de-tela árvore de acessibilidade', () => {
  test('ariaSnapshot das telas: "valor oculto" aparece, número não; botão e atalho com os nomes certos', async () => {
    await setHidden(page.context(), true);
    for (const route of ['/', '/lancamentos', '/cartoes', `/cartoes/faturas/${ids.invoice}`]) {
      await page.goto(route);
      await ready(page);
      const aria = await page.locator('body').ariaSnapshot();
      expect(aria, route).toContain('valor oculto');
      expect(aria, route).toContain('Mostrar valores');
      expectNoLeaks([{ where: `ariaSnapshot:${route}`, text: aria }], ALLOWED);
    }
    await expect(eye(page, 'show')).toHaveAttribute('aria-keyshortcuts', 'V');
  });

  test('Chromium: árvore completa do CDP (nome, descrição e valor) e região viva ao ocultar e mostrar', async ({}, testInfo) => {
    test.skip(!CHROMIUM(testInfo.project.use.browserName ?? ''), 'CDP só existe no Chromium');
    await setHidden(page.context(), false);
    await page.goto('/');
    await ready(page);
    await watchLiveRegions(page);
    await eye(page).click();
    await expect(eye(page, 'show')).toBeVisible();
    const hiddenSamples = [...(await liveRegionSamples(page)), ...(await chromiumAxSamples(page))];
    expect(hiddenSamples.map((s) => s.text).join(' ')).toContain('Valores ocultos');
    expectNoLeaks(hiddenSamples, ALLOWED);
    await eye(page, 'show').click();
    expect((await liveRegionSamples(page)).map((s) => s.text).join(' ')).toContain('Valores visíveis');
  });

  test('campo mascarado: nome = rótulo, descrição "valor oculto…"; Tab não revela; Enter e Espaço revelam', async () => {
    await setHidden(page.context(), true);
    await page.goto('/');
    await ready(page);
    const dialog = await openPayment(page, await homePending(page, 'QA Ocultar Mercado'));
    const field = dialog.locator('[data-slot="money-masked"]').first();
    await expect(field).toHaveAccessibleDescription('valor oculto, ative para mostrar e editar');
    await field.focus();
    await expect(field, 'foco não revela').toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('textbox').first()).toHaveValue(/\d/);
    await page.keyboard.press('Escape');
  });

  test('o que NÃO dá para provar aqui: fala real de VoiceOver, TalkBack e NVDA (roteiro manual do EDU-8)', () => {
    test.info().annotations.push({
      type: 'sem-prova',
      description: 'fala real do leitor; só a árvore de acessibilidade é testada',
    });
  });
});

test.describe('@safari-iphone WebKit 375×812 (projeto iphone-webkit)', () => {
  test('ocultar com toque, navegar, Voltar, recarregar, cookie e olho na ponta direita (alvo ≥ 44px)', async ({}, testInfo) => {
    test.skip(testInfo.project.use.browserName !== 'webkit', 'projeto iphone-webkit');
    await setHidden(page.context(), false);
    await page.goto('/');
    await ready(page);
    const box = (await eye(page).boundingBox())!;
    expectAlvo(Math.min(box.width, box.height));
    expect(box.x + box.width).toBeGreaterThan(375 - 24);
    await eye(page).tap();
    await expect(eye(page, 'show')).toBeVisible();
    await nav(page).getByRole('link', { name: 'Lançamentos', exact: true }).tap();
    await expect(page).toHaveURL(/\/lancamentos/);
    await page.goBack();
    await ready(page);
    expectNoLeaks(await domSamples(page), ALLOWED);
    await page.reload();
    await ready(page);
    expectNoLeaks(await allRenderedSamples(page, false), ALLOWED);
    expect((await page.context().cookies()).some((c) => c.name === COOKIE && c.value === '1')).toBe(true);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
  });

  test('campo de dinheiro: o toque revela e dá o foco no mesmo gesto (o que o WebKit simula; teclado virtual real não)', async ({}, testInfo) => {
    test.skip(testInfo.project.use.browserName !== 'webkit', 'projeto iphone-webkit');
    await setHidden(page.context(), true);
    await page.goto('/');
    await ready(page);
    const dialog = await openPayment(page, await homePending(page, 'QA Ocultar Mercado'));
    await dialog.locator('[data-slot="money-masked"]').first().tap();
    const input = dialog.getByRole('textbox').first();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(/\d/);
    test.info().annotations.push({
      type: 'sem-prova',
      description: 'teclado virtual, ITP de 7 dias e gestos do iOS: só no aparelho',
    });
  });
});

// ---------- 7. capturas fictícias (fora do CI): 375/1440 × claro/escuro × oculto/visível ----------
const CAPTURE_ROUTES = [
  '/',
  '/lancamentos',
  '/cartoes',
  '/cartoes/faturas/[invoiceId]',
  '/ajustes',
  '/orcamentos',
  '/orcamentos/[id]',
  '/relatorios',
  '/emprestimos/[id]',
  '/fixos/[id]',
  '/beneficios/[id]',
  '/resumo/previsto',
];
test.describe('@capturas', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const [w, h] of [
      [375, 812],
      [1440, 900],
    ] as const)
      for (const hidden of [true, false])
        for (const route of CAPTURE_ROUTES) {
          test(`@capturas ${route} ${w} ${scheme} ${hidden ? 'oculto' : 'visivel'}`, async () => {
            await page.setViewportSize({ width: w, height: h });
            await page.emulateMedia({ colorScheme: scheme });
            await setHidden(page.context(), hidden);
            await page.goto(resolve(route));
            await ready(page);
            await page.waitForLoadState('networkidle');
            const name = route.replace(/\[\w+\]/g, 'x').replace(/\W+/g, '_') || 'inicio';
            await page.screenshot({
              path: `test-results/ocultar-valores/${name}-${w}-${scheme}-${hidden ? 'oculto' : 'visivel'}.png`,
              fullPage: true,
            });
          });
        }
});
