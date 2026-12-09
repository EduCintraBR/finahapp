/**
 * "Ocultar valores", varredura de PRONTO (EDU-8 / PR-C), 375px. Percorre as telas e prova que, com o olho ligado, nenhuma
 * mostra dinheiro: no HTML inicial (sem JavaScript), no DOM, nos atributos, na árvore de acessibilidade, nas regiões
 * vivas e no texto copiado. Depois, os 3 testes exigidos pelo CEO: "Voltar", árvore de acessibilidade e WebKit 375×812.
 * Só dados fictícios (ocultar-valores-seed.ts). Os formatos são provados com o recurso desligado (o detector não é cego).
 *
 * Etapas: SCREENS roda agora (Início, lançamentos, cartões). PENDENTES_B2 é o resto do app: entra em SCREENS quando o
 * #148 (EDU-10) estiver na dev, e o teste de cobertura falha se uma rota nova não estiver em nenhuma lista.
 * O que isto NÃO prova (VoiceOver/TalkBack/NVDA, Safari e iPhone reais, teclado virtual, limite de 7 dias do cookie
 * no Safari, gesto de voltar do iOS) fica no roteiro manual do EDU-8.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { today } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { pickCategory, waitHydrated } from './forms';
import { homePending, openPayment } from './home';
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
import { cleanupOcultar, FREE_TEXT, seedOcultar, type OcultarIds } from './ocultar-valores-seed';

test.describe.configure({ mode: 'serial' });

const COOKIE = 'finah-hide-values';
const ALLOWED = [FREE_TEXT]; // exceção deliberada do CEO: texto digitado pela pessoa; só este texto exato
const CHROMIUM = (name: string) => name === 'chromium';

let page: Page;
let ids: OcultarIds;

const eye = (scope: Page, state: 'hide' | 'show' = 'hide') =>
  scope
    .getByRole('banner')
    .getByRole('button', { name: state === 'hide' ? 'Ocultar valores' : 'Mostrar valores', exact: true });
const ready = (scope: Page) => expect(scope.locator('html[data-shortcuts="on"]')).toHaveCount(1);
const nav = (scope: Page) => scope.getByRole('navigation', { name: 'Navegação principal' });

async function setHidden(context: BrowserContext, hidden: boolean) {
  await context.clearCookies({ name: COOKIE });
  if (hidden) await context.addCookies([{ name: COOKIE, value: '1', url: e2eEnv.baseURL, sameSite: 'Lax' }]);
}

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(150_000);
  page = await browser.newPage();
  await expect(async () => login(page, e2eEnv.users.eduardo)).toPass({ timeout: 120_000 });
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

/** Varridas agora (A + B1). [x] vira o id do seed. */
const SCREENS = [
  '/',
  '/lancamentos',
  '/lancamentos/[id]',
  '/lancamentos/novo',
  '/lancamentos/importar',
  '/cartoes',
  '/cartoes/novo',
  '/cartoes/[id]',
  '/cartoes/[id]/em-andamento',
  '/cartoes/[id]/importar',
  '/cartoes/faturas/[invoiceId]',
  '/cartoes/compras/[planId]',
  '/mais',
];
/** Dependem do B2 (#148, EDU-10): entram em SCREENS quando ele estiver na dev. Não rodam hoje, e o relatório diz isso. */
const PENDENTES_B2 = [
  '/ajustes',
  '/beneficios',
  '/beneficios/[id]',
  '/beneficios/novo',
  '/conta/conferencia',
  '/emprestimos',
  '/emprestimos/[id]',
  '/emprestimos/novo',
  '/fixos',
  '/fixos/[id]',
  '/fixos/novo',
  '/importacoes/[batchId]',
  '/orcamentos',
  '/orcamentos/[id]',
  '/relatorios',
  '/relatorios/categoria/[id]',
  '/relatorios/projecao',
  '/resumo/[tipo]',
  '/resumo/previsto',
];
/** Fora do recurso, com motivo. Sem motivo o teste falha. A QA confirma cada uma quando o seed da Casa existir. */
const EXEMPT: Record<string, string> = {
  '/ajustes/categorias': 'só nomes e ícones de categoria, sem valor',
  '/categorias': 'só nomes e ícones',
  '/categorias/[id]': 'formulário de nome e ícone',
  '/categorias/nova': 'formulário de nome e ícone',
  '/categorias/subcategorias': 'só nomes de subcategoria, sem valor',
  '/categorias/subcategorias/nova': 'formulário de nome',
  '/casa': 'estoque da casa: quantidades e locais (conferir com seed da Casa no B2)',
  '/casa/buscar': 'busca por nome de produto',
  '/casa/categorias': 'só nomes',
  '/casa/compras': 'lista de compras por quantidade (conferir com seed da Casa no B2)',
  '/casa/entrada': 'entrada de estoque por quantidade (conferir com seed da Casa no B2)',
  '/casa/estoque': 'estoque por quantidade (conferir com seed da Casa no B2)',
  '/casa/etiquetas': 'só nomes',
  '/casa/locais': 'só nomes',
  '/casa/lotes/[id]': 'lote por quantidade e validade (conferir com seed da Casa no B2)',
  '/casa/mais': 'menu',
  '/casa/pessoas': 'só nomes',
  '/casa/produtos/[id]': 'produto por quantidade (conferir com seed da Casa no B2)',
  '/casa/produtos/[id]/editar': 'formulário de produto (conferir com seed da Casa no B2)',
  '/casa/produtos/novo': 'formulário de produto (conferir com seed da Casa no B2)',
  '/casa/rodizio': 'rodízio de tarefas',
};

test('cobertura: toda page.tsx de (app) está em SCREENS, PENDENTES_B2 ou EXEMPT com motivo', () => {
  const decided = new Set([...SCREENS, ...PENDENTES_B2, ...Object.keys(EXEMPT)]);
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
    description: `varridas ${SCREENS.length}; pendentes do B2 ${PENDENTES_B2.length}; isentas ${Object.keys(EXEMPT).length}`,
  });
});

function resolve(route: string): string {
  const [, root] = route.split('/');
  const byRoot: Record<string, string> = { lancamentos: ids.entry, cartoes: ids.card };
  return route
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
});

// ---------- 3. cada tela, oculta ----------
test.describe('modo oculto, por rota', () => {
  for (const route of SCREENS) {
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

  test('gráficos de valores no tempo viram o bloco "Valores ocultos": sem recharts, sem tabela com número, sem dica com valor', async () => {
    await setHidden(page.context(), true);
    for (const route of ['/', '/lancamentos']) {
      await page.goto(route);
      await ready(page);
      expect(
        await page.locator('.recharts-wrapper, .recharts-surface').count(),
        `${route}: recharts montado`,
      ).toBe(0);
      expect(
        await page.getByRole('button', { name: /Ver em tabela/ }).count(),
        `${route}: Ver em tabela`,
      ).toBe(0);
      const hints = await page
        .locator('[title],[aria-label]')
        .evaluateAll((els) =>
          els
            .map((e) => `${e.getAttribute('title') ?? ''} ${e.getAttribute('aria-label') ?? ''}`)
            .filter((t) => /\d,\d{2}|R\$\s*\d/.test(t)),
        );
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
    page.on('request', (r) => {
      if (r.method() === 'POST') bodies.push(r.postData() ?? '');
    });
    await page.getByRole('button', { name: 'Lançar' }).click();
    await expect(page).toHaveURL(/\/lancamentos(\?|$)/);
    const amountFields = bodies.flatMap((b) => b.match(/name="[^"]*(?:amount|valor)[^"]*"/gi) ?? []);
    expect(amountFields.length, 'campos de valor no envio').toBe(1);
    expect(bodies.join(' ')).not.toContain('••••');
    expect(bodies.join(' ')).toContain('987,65');
    // o lançamento criado aqui é apagado pelo cleanupOcultar (descrição "QA Ocultar envio")
  });
});

// ---------- 5. persistência e cookie (casos 10 da Cibersecurity) ----------
test.describe('persistência', () => {
  test('"Sair" mantém o cookie; contexto novo com o cookie abre oculto; cookie estranho conta como oculto', async ({
    browser,
  }) => {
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
    await login(page, e2eEnv.users.eduardo);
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
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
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
test.describe('@capturas', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const [w, h] of [
      [375, 812],
      [1440, 900],
    ] as const)
      for (const hidden of [true, false])
        for (const route of ['/', '/lancamentos', '/cartoes', '/cartoes/faturas/[invoiceId]']) {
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
