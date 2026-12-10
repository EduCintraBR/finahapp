/**
 * @dispositivos — desktop em Chromium 1440×900 (R0c, DESIGN.md §6, §7 e §10): sidebar de 240px com grupos, que
 * recolhe para o trilho de 80px e volta (D96, a escolha fica no aparelho); conteúdo contido em 1216px; atalhos N,
 * [ / ], / e Esc (com retorno do foco e ignorados dentro de campo); sem rolagem lateral. Só navega: não cria dados.
 */
import { expect, test, type Page } from '@playwright/test';
import { addMonths, monthStart, toMonthParam, today } from '../../../src/domain/dates';
import { e2eEnv } from '../env';
import { moreAction } from '../forms';
import { login } from '../login';
import { breakDetail, createSplitEntries, removeSplitEntries, type SplitEntry } from './split-data';

test.describe.configure({ mode: 'serial' });

let page: Page;
const nav = () => page.getByRole('navigation', { name: 'Navegação principal' });
const navWidth = async () => (await nav().boundingBox())!.width;
const panel = () => page.getByRole('dialog', { name: 'Novo lançamento' });

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(150_000);
  page = await browser.newPage();
  // rodando sozinho (--project), o `next dev` ainda está frio: a 1ª hidratação do login pode limpar o que foi
  // digitado; repete o login nesse caso (depois da suíte principal ele entra de primeira)
  await expect(async () => login(page, e2eEnv.users.eduardo)).toPass({ timeout: 120_000 });
});
test.afterAll(async () => page.close());

test('sidebar de 240px com grupos; conteúdo contido em 1216px; sem rolagem lateral', async () => {
  for (const path of ['/', '/lancamentos', '/relatorios', '/cartoes', '/orcamentos']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    expect(await navWidth(), path).toBe(240);
    const content = (await page.locator('main > div').first().boundingBox())!;
    expect(content.width, `${path}: largura do conteúdo`).toBeLessThanOrEqual(1216);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      `${path}: rolagem lateral`,
    ).toBeLessThanOrEqual(0);
  }
  for (const name of [
    'Início',
    'Lançamentos',
    'Relatórios',
    'Cartões',
    'Orçamentos',
    'Importar extrato',
    'Ajustes',
  ])
    await expect(nav().getByRole('link', { name, exact: true })).toBeVisible();
  await expect(nav().getByRole('button', { name: /^Lançar/ })).toBeVisible();
  await expect(nav().getByRole('link', { name: 'Orçamentos', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('Início: Pendentes e Gastos são colunas independentes; a lista longa não empurra os Gastos', async () => {
  await page.goto('/');
  const pending = page.getByRole('region', { name: 'Pendentes' });
  const spend = page.getByRole('region', { name: 'Gastos do mês' });
  await expect(spend).toBeVisible();
  const top = async () => (await spend.boundingBox())!.y + (await page.evaluate(() => window.scrollY));
  const before = await top();
  const pendingBox = (await pending.boundingBox())!;
  expect(pendingBox.x, 'Pendentes na coluna da direita').toBeGreaterThan((await spend.boundingBox())!.x);
  // o banco do E2E pode ter poucos pendentes: alonga a lista como se "Ver todos" abrisse muitos
  await pending.evaluate((el) => (el.style.minHeight = '1600px'));
  expect(await top(), 'os Gastos não descem com a lista').toBe(before);
  // e o que vem depois na coluna da direita (Cartões…) desce para baixo da lista, sem sobrepor
  const cards = page.getByRole('region', { name: 'Cartões' });
  const pendingBottom = (await pending.boundingBox())!.y + 1600;
  expect((await cards.boundingBox())!.y).toBeGreaterThanOrEqual(pendingBottom);
  await pending.evaluate((el) => (el.style.minHeight = ''));
});

test('recolhe para o trilho e expande de novo; a escolha fica no aparelho', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Recolher menu' }).click();
  await expect.poll(navWidth).toBe(80);
  await expect(page.getByRole('button', { name: 'Expandir menu' })).toHaveAttribute('aria-expanded', 'false');
  await expect(nav().getByRole('link', { name: 'Mais', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
  expect(await navWidth()).toBe(80);

  await page.getByRole('button', { name: 'Expandir menu' }).click();
  await expect.poll(navWidth).toBe(240);
  await expect(page.getByRole('button', { name: 'Recolher menu' })).toHaveAttribute('aria-expanded', 'true');
});

test('atalhos: N abre o painel do (+) e Esc fecha devolvendo o foco', async () => {
  await page.goto('/lancamentos');
  const lancar = nav().getByRole('button', { name: /^Lançar/ });
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await lancar.focus();
  await page.keyboard.press('n');
  await expect(panel()).toBeVisible();
  await expect(panel().getByRole('link', { name: /Despesa/ })).toBeFocused();
  // com o painel aberto, os outros atalhos não valem
  await page.keyboard.press(']');
  await expect(page).toHaveURL(/\/lancamentos$/);
  await page.keyboard.press('Escape');
  await expect(panel()).toBeHidden();
  await expect(lancar).toBeFocused();
});

test('atalhos: [ e ] trocam o mês; / vai à busca de Lançamentos; dentro do campo, as teclas são texto', async () => {
  const current = monthStart(today());
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Próximo mês' })).toBeVisible();
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await page.keyboard.press(']');
  await expect(page).toHaveURL(new RegExp(`[?&]mes=${toMonthParam(addMonths(current, 1))}`));
  await page.keyboard.press('[');
  // de volta ao mês atual: o ?mes= sai da URL (espera a navegação antes da próxima tecla)
  await expect(page).not.toHaveURL(/[?&]mes=/);
  await page.keyboard.press('[');
  await expect(page).toHaveURL(new RegExp(`[?&]mes=${toMonthParam(addMonths(current, -1))}`));

  await page.keyboard.press('/');
  await expect(page).toHaveURL(/\/lancamentos/);
  const search = page.getByRole('searchbox', { name: 'Buscar descrição' });
  await expect(search).toBeFocused();
  await page.keyboard.type('n[');
  await expect(search).toHaveValue('n[');
  await expect(panel()).toHaveCount(0);
});

test('Ajustes lista os atalhos de teclado, e o V da lista oculta e mostra os valores ali mesmo', async () => {
  await page.goto('/ajustes');
  const section = page.getByRole('region', { name: 'Atalhos de teclado' });
  await expect(section).toBeVisible();
  await expect(section.locator('kbd')).toHaveText(['N', '/', '[', ']', 'V', 'Esc']);
  await expect(section.locator('dd')).toHaveText([
    'Novo lançamento (na Casa, entrada de estoque)',
    'Buscar em Lançamentos',
    'Mês anterior e próximo mês',
    'Ocultar ou mostrar os valores',
    'Fecha o painel ou a janela aberta',
  ]);

  const eye = page.locator('[data-shortcut="hide-values"]');
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await expect(eye).toHaveAttribute('aria-label', 'Ocultar valores');
  await page.keyboard.press('v');
  await expect(eye).toHaveAttribute('aria-label', 'Mostrar valores');
  await page.keyboard.press('v'); // volta ao normal: o cookie vale para o resto da suíte
  await expect(eye).toHaveAttribute('aria-label', 'Ocultar valores');
});

test.describe('D-UI-8: lista e detalhe lado a lado', () => {
  let rows: SplitEntry[] = [];
  const pane = () => page.getByRole('complementary', { name: 'Detalhe do lançamento' });
  const row = (e: SplitEntry) => page.locator(`main a[data-entry-id="${e.id}"]`);
  const noSideScroll = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);

  test.beforeAll(async () => {
    rows = await createSplitEntries('desktop');
  });
  test.afterAll(async () => removeSplitEntries(rows));

  test('clicar abre o painel ao lado, com foco nele; trocar de linha não empilha histórico', async () => {
    await page.goto('/lancamentos');
    await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1); // hidratou: o clique abre o painel
    await expect(pane()).toHaveCount(0); // começa fechado, a tabela na largura toda
    // `locator.click()` rola a linha até a tela ANTES de clicar, e numa lista longa isso parecia rolagem do app. Aqui a
    // linha já está à vista e o clique é do mouse, na coordenada: qualquer rolagem daqui em diante é do app.
    await page.setViewportSize({ width: 1440, height: 600 }); // baixa: a página rola mesmo com poucos lançamentos
    await row(rows[0]!).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const y = await page.evaluate(() => window.scrollY);
    expect(y).toBeGreaterThan(0); // no topo, o teste não pegaria um "voltar ao topo"
    const box = (await row(rows[0]!).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page).toHaveURL(new RegExp(`[?&]detalhe=${rows[0]!.id}`));
    await expect(pane().getByRole('heading', { level: 2, name: rows[0]!.description })).toBeFocused();
    await expect(row(rows[0]!)).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Próximo mês' })).toBeVisible(); // seletor de mês segue no topo
    expect(await page.evaluate(() => window.scrollY)).toBe(y);
    await page.setViewportSize({ width: 1440, height: 900 });
    const close = (await pane().getByRole('link', { name: 'Fechar' }).boundingBox())!;
    expect(close.width).toBeGreaterThanOrEqual(44);
    expect(close.height).toBeGreaterThanOrEqual(44);
    await noSideScroll();

    await row(rows[1]!).click();
    await expect(page).toHaveURL(new RegExp(`[?&]detalhe=${rows[1]!.id}`));
    await expect(pane().getByRole('heading', { level: 2 })).toHaveText(rows[1]!.description);
    await expect(pane()).toContainText('56,78');
    await expect(pane()).not.toContainText('12,34');
    await page.goBack();
    await expect(page).not.toHaveURL(/detalhe=/);
    await expect(pane()).toHaveCount(0);
  });

  test('com o painel aberto: / vai à busca, ] troca o mês e fecha, N abre o (+) e o Esc fecha em dois níveis', async () => {
    await page.goto(`/lancamentos?detalhe=${rows[0]!.id}`);
    await expect(pane()).toBeVisible(); // F5 / link direto mantém o painel
    await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
    await page.keyboard.press('/');
    await expect(page.getByRole('searchbox', { name: 'Buscar descrição' })).toBeFocused();
    await expect(pane()).toBeVisible();
    await page.keyboard.press('Escape'); // no campo, o Esc é do campo: o painel fica
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/detalhe=/);
    await expect(pane()).toBeVisible();

    await pane().getByRole('heading', { level: 2 }).click();
    await page.keyboard.press(']');
    await expect(page).toHaveURL(/[?&]mes=/);
    await expect(page).not.toHaveURL(/detalhe=/);

    await page.goto(`/lancamentos?detalhe=${rows[0]!.id}`);
    await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
    await pane().getByRole('heading', { level: 2 }).click();
    await page.keyboard.press('n');
    await expect(panel()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel()).toBeHidden();
    await expect(pane()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(pane()).toHaveCount(0);
    await expect(page).not.toHaveURL(/detalhe=/);
    await expect(row(rows[0]!)).toBeFocused();
  });

  test('Fechar e depois Voltar do navegador não reabre o painel', async () => {
    await page.goto('/lancamentos');
    await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
    await row(rows[0]!).click();
    await expect(pane().getByRole('heading', { level: 2, name: rows[0]!.description })).toBeFocused();
    await pane().getByRole('link', { name: 'Fechar' }).click();
    await expect(pane()).toHaveCount(0);
    await page.goBack();
    await page.waitForTimeout(500);
    await expect(page).not.toHaveURL(/detalhe=/);
    await expect(pane()).toHaveCount(0);
  });

  test('o anel de foco (2px, a 2px do elemento) cabe no painel, que corta o que passa dele', async () => {
    await page.goto(`/lancamentos?detalhe=${rows[0]!.id}`);
    await expect(pane().getByRole('button', { name: 'Confirmar pagamento' })).toBeVisible();
    const cut = await pane().evaluate((aside) => {
      const a = aside.getBoundingClientRect();
      return [...aside.querySelectorAll<HTMLElement>('a[href], button, h2')]
        .map((el) => ({ el, b: el.getBoundingClientRect() }))
        .filter(({ b }) => b.width > 0)
        .filter(({ b }) => b.left - 4 < a.left || b.right + 4 > a.right || b.top - 4 < a.top)
        .map(({ el }) => el.getAttribute('aria-label') ?? el.textContent);
    });
    expect(cut).toEqual([]);
  });

  test('falha ao carregar o detalhe fica no painel; "Tentar de novo" abre no 1º clique', async () => {
    try {
      await breakDetail(true);
      await page.goto(`/lancamentos?detalhe=${rows[0]!.id}`);
      await expect(pane().getByRole('alert')).toContainText('Não deu para abrir este lançamento agora.');
      await expect(row(rows[0]!)).toBeVisible(); // a lista continua de pé
    } finally {
      await breakDetail(false);
    }
    await pane().getByRole('button', { name: 'Tentar de novo' }).click();
    await expect(pane().getByRole('heading', { level: 2, name: rows[0]!.description })).toBeVisible();
    await expect(pane().getByRole('alert')).toHaveCount(0);
  });

  test('lançamento que não existe fica no painel, sem derrubar a lista', async () => {
    await page.goto('/lancamentos?detalhe=00000000-0000-0000-0000-000000000000');
    await expect(pane()).toContainText('Lançamento não encontrado');
    await expect(row(rows[0]!)).toBeVisible();
    await noSideScroll();
  });

  test('em 1280px com a sidebar, sem rolagem lateral; baixa e exclusão no painel', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/lancamentos?detalhe=${rows[1]!.id}`);
    await expect(pane()).toBeVisible();
    await noSideScroll();

    // dar baixa atualiza o painel e a lista no lugar
    await pane().getByRole('button', { name: 'Confirmar pagamento' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirmar pagamento' });
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(pane().getByText('Pago', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`[?&]detalhe=${rows[1]!.id}`));

    // editar salva, fecha o modal e mantém o painel atualizado
    await pane().getByRole('button', { name: 'Editar' }).click();
    const editSheet = page.getByRole('dialog', { name: 'Editar lançamento' });
    await editSheet.getByLabel('Descrição').fill(`${rows[1]!.description} (editado)`);
    await editSheet.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(editSheet).toBeHidden();
    await expect(pane().getByRole('heading', { level: 2 })).toHaveText(`${rows[1]!.description} (editado)`);
    await expect(page).toHaveURL(new RegExp(`[?&]detalhe=${rows[1]!.id}`));

    // excluir fecha o painel e fica na lista
    await moreAction(page, 'Excluir');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click();
    await expect(page).not.toHaveURL(/detalhe=/);
    await expect(page).toHaveURL(/\/lancamentos/);
    await expect(pane()).toHaveCount(0);
    await expect(row(rows[1]!)).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
  });
});
