/**
 * D99: "Lançar compra" de dentro da fatura (375px). O botão só aparece na fatura atual em aberto; a compra lançada
 * por ele cai nessa fatura (à vista e a 1ª parcela da parcelada) e volta para ela. Fatura futura (de parcela) e
 * fatura fechada não oferecem o botão. Nenhuma data ou mês fixo: tudo sai de hoje e da regra do cartão.
 */
import { expect, test, type Page } from '@playwright/test';
import { resolveInvoice } from '../../src/domain/card/invoices';
import {
  addDays,
  addMonths,
  compareDates,
  formatDateBR,
  formatMonthLabel,
  toMonthParam,
  today,
} from '../../src/domain/dates';
import { e2eEnv } from './env';
import { login } from './login';
import { pickCategory } from './forms';

test.describe.configure({ mode: 'serial' });

const CARD = 'Cartão Fatura D99';
const LONG = 'Tênis D99 de corrida para treino longo na esteira e na rua, com entrega expressa';
const rule = { closingDay: 13, dueDay: 20 }; // vencimento 20 → fechamento sugerido 13
const brl = (s: string) => new RegExp(`R\\$\\s${s.replace(/\./g, '\\.')}`);

let page: Page;
let current: ReturnType<typeof resolveInvoice>; // a fatura que recebe uma compra feita hoje
let cardUrl = '';
let invoiceUrl = '';
let planUrl = '';

const launch = () => page.getByRole('link', { name: 'Lançar compra' });
const limitBlock = () => page.getByTestId('invoice-limit');
const noHorizontalScroll = async () =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
/** EDU-42: "Adiantar fatura" fica logo abaixo do quadro "Adiantado | Falta pagar" (o espaço fixo do resumo, 20px),
 * com ou sem o bloco do limite, que vem depois dos botões. Medida só na página aberta, sem guardar valor. */
const buttonsRightBelowSummary = async () => {
  const summary = (await page.getByTestId('invoice-paid').locator('xpath=../..').boundingBox())!;
  const pay = (await page.getByRole('button', { name: 'Adiantar fatura' }).boundingBox())!;
  expect(Math.abs(pay.y - (summary.y + summary.height) - 20)).toBeLessThanOrEqual(2);
};

test.beforeAll(async ({ browser }) => {
  current = resolveInvoice(today(), [], rule);
  page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await login(page, e2eEnv.users.eduardo);
});
test.afterAll(async () => page.close());

test('fatura atual em aberto: mostra "Adiantar fatura" e "Lançar compra" lado a lado (UX-4)', async () => {
  await page.goto('/cartoes/novo');
  await page.getByLabel('Nome').fill(CARD);
  await page.getByLabel('Dia do vencimento').fill(String(rule.dueDay));
  await expect(page.getByLabel('Dia do fechamento')).toHaveValue(String(rule.closingDay));
  await page.getByLabel('Limite').fill('1.000,00');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page).toHaveURL(/\/cartoes\/[0-9a-f-]{36}$/);
  cardUrl = page.url();

  // compra 3x pelo fluxo normal: volta para a fatura onde caiu (a atual)
  await page.goto(`/lancamentos/novo?tipo=cartao&cartao=${cardUrl.split('/').pop()}`);
  await pickCategory(page, 'Compras'); // primeiro: espera a página hidratar (o valor digitado antes se perdia)
  await page.getByLabel('Valor total da compra').fill('90,00');
  await page.getByLabel('Parcelas').fill('3');
  await page.getByLabel('Descrição').fill('Mochila');
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\/[0-9a-f-]{36}$/);
  invoiceUrl = page.url();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    `Fatura de ${formatMonthLabel(current.referenceMonth)}`,
  );

  await expect(page.getByRole('button', { name: 'Adiantar fatura' })).toBeVisible(); // D98, na fatura atual
  await expect(launch()).toBeVisible();
  // UX-4: em 375px, lado a lado na mesma linha com ≥ 44px sem estourar a tela
  const pay = (await page.getByRole('button', { name: 'Adiantar fatura' }).boundingBox())!;
  const add = (await launch().boundingBox())!;
  expect(Math.abs(add.y - pay.y)).toBeLessThanOrEqual(2);
  expect(pay.height).toBeGreaterThanOrEqual(44);
  expect(add.height).toBeGreaterThanOrEqual(44);
  expect(add.x + add.width).toBeLessThanOrEqual(375);
  await noHorizontalScroll();
  // EDU-42: o limite de hoje vem depois dos botões
  await expect(limitBlock()).toContainText('Limite do cartão hoje');
  expect((await limitBlock().boundingBox())!.y).toBeGreaterThan(pay.y + pay.height);
  await buttonsRightBelowSummary();
  // fora de 375px: os dois botões precisam caber dentro do resumo da fatura, sem estourar para fora
  for (const width of [820, 1180]) {
    await page.setViewportSize({ width, height: 900 });
    const summaryBox = (await page.getByRole('region', { name: 'Resumo da fatura' }).boundingBox())!;
    const payWide = (await page.getByRole('button', { name: 'Adiantar fatura' }).boundingBox())!;
    const addWide = (await launch().boundingBox())!;
    expect(payWide.x + payWide.width).toBeLessThanOrEqual(summaryBox.x + summaryBox.width + 1);
    expect(addWide.x + addWide.width).toBeLessThanOrEqual(summaryBox.x + summaryBox.width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: 'test-results/fatura-compra-botao.png', fullPage: true });
});

test('o formulário vem travado no cartão, avisa a fatura e limita a data à janela dela', async () => {
  await launch().click();
  await expect(page).toHaveURL(/\/lancamentos\/novo\?tipo=cartao&cartao=[0-9a-f-]{36}&fatura=[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Lançar compra');
  await expect(page.getByTestId('invoice-target')).toHaveText(
    new RegExp(
      `^Cai na fatura de ${formatMonthLabel(current.referenceMonth)}, fecha ${formatDateBR(current.closingDate).slice(0, 5)}$`,
      'i',
    ),
  );
  // sem a escolha de tipo e sem trocar de cartão
  await expect(page.getByRole('radiogroup', { name: 'Tipo' })).toHaveCount(0);
  await expect(page.getByLabel('Cartão', { exact: true })).toHaveValue(CARD);
  await expect(page.getByLabel('Cartão', { exact: true })).toHaveAttribute('readonly', '');
  // data: hoje por padrão; vai até a véspera do fechamento e não começa depois de hoje
  const date = page.getByLabel('Data da compra');
  await expect(date).toHaveValue(today());
  await expect(date).toHaveAttribute('max', addDays(current.closingDate, -1));
  expect(compareDates((await date.getAttribute('min'))!, today())).toBeLessThanOrEqual(0);
  // voltar leva para a fatura
  await expect(
    page.getByRole('link', { name: `Fatura de ${formatMonthLabel(current.referenceMonth)}` }),
  ).toHaveAttribute('href', new URL(invoiceUrl).pathname);
  await noHorizontalScroll();
  await page.screenshot({ path: 'test-results/fatura-compra-form.png', fullPage: true });
});

test('compra à vista lançada da fatura cai nela e volta para ela; total e limite atualizam', async () => {
  await pickCategory(page, 'Compras');
  await page.getByLabel('Valor total da compra').fill('50,00');
  await page.getByLabel('Descrição').fill('Farmácia D99');

  // o dia do fechamento já é da próxima fatura: o formulário não envia
  await page.getByLabel('Data da compra').fill(current.closingDate);
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(/\/lancamentos\/novo\?/);
  await page.getByLabel('Data da compra').fill(today());

  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(invoiceUrl);
  await expect(page.getByRole('link', { name: /Farmácia D99/ })).toBeVisible();
  await expect(page.getByTestId('invoice-remaining')).toContainText(brl('80,00')); // 30,00 (1/3) + 50,00
  await page.goto(cardUrl);
  await expect(page.getByText(/^Disponível/).first()).toContainText(brl('860,00')); // 1.000 − 90 − 50
  // EDU-41: a fatura mostra o mesmo número da tela do cartão
  await page.goto(invoiceUrl);
  await expect(limitBlock().getByText(/^Disponível/)).toContainText(brl('860,00'));
  await expect(limitBlock()).toContainText(brl('1.000,00'));
});

test('compra parcelada lançada da fatura: a 1ª parcela cai nela, as outras nas seguintes', async () => {
  await page.goto(invoiceUrl);
  await launch().click();
  await pickCategory(page, 'Compras');
  await page.getByLabel('Valor total da compra').fill('40,00');
  await page.getByLabel('Parcelas').fill('2');
  await page.getByLabel('Descrição').fill(LONG); // longa: passa de 2 linhas em 375px (caso seguinte)
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(invoiceUrl);
  await expect(page.getByTestId('invoice-remaining')).toContainText(brl('100,00')); // 80,00 + 20,00

  await page.getByRole('link', { name: /Tênis D99/ }).click();
  await expect(page).toHaveURL(/\/cartoes\/compras\//);
  planUrl = page.url();
  const next = formatMonthLabel(addMonths(current.referenceMonth, 1));
  await expect(page.getByRole('link', { name: /^1\/2/ })).toContainText(
    formatMonthLabel(current.referenceMonth),
  );
  await expect(page.getByRole('link', { name: /^2\/2/ })).toContainText(next);
});

test('descrição longa em 375px: o título corta em 2 linhas e a etiqueta da parcela continua à vista', async () => {
  await page.goto(invoiceUrl);
  const item = page.getByRole('link', { name: /Tênis D99/ });
  const title = item.getByText(LONG);
  // a descrição passa mesmo do corte; senão o teste não provaria nada
  expect(await title.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  // `toBeVisible` não vê corte: a etiqueta precisa caber em todo ancestral que esconde o que passa dele
  const clippedBy = await item.getByText('1/2', { exact: true }).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const out: string[] = [];
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflowY === 'visible') continue;
      const b = p.getBoundingClientRect();
      if (
        box.top < b.top - 1 ||
        box.bottom > b.bottom + 1 ||
        box.left < b.left - 1 ||
        box.right > b.right + 1
      )
        out.push(p.className);
    }
    return out;
  });
  expect(clippedBy).toEqual([]);
  await noHorizontalScroll();
});

test('fatura atual 100% adiantada (D98): "Adiantar fatura" some, "Lançar compra" continua', async () => {
  await page.goto(invoiceUrl);
  await page.getByRole('button', { name: 'Adiantar fatura' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirmar adiantamento' }).click(); // sugestão = o que falta
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('invoice-remaining')).toContainText(brl('0,00'));
  await expect(page.getByRole('button', { name: 'Adiantar fatura' })).toHaveCount(0);
  await expect(launch()).toBeVisible();
  await noHorizontalScroll();
});

test('fatura futura (2ª parcela), mesmo "Aberta", não oferece "Lançar compra"', async () => {
  await page.goto(planUrl);
  await page.getByRole('link', { name: /^2\/2/ }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\/[0-9a-f-]{36}$/);
  expect(page.url()).not.toBe(invoiceUrl);
  await expect(page.getByText('Aberta', { exact: true }).first()).toBeVisible();
  // futura: nem adiantar (D98) nem pagar, e nem lançar compra
  await expect(page.getByRole('button', { name: /^(Adiantar|Pagar) fatura$/ })).toHaveCount(0);
  await expect(launch()).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('Total'); // a página já veio
  await expect(limitBlock()).toHaveCount(0); // EDU-42: fatura futura, sem limite
});

test('fatura fechada não oferece "Lançar compra" (nem depois de paga)', async () => {
  // parcelamento em andamento com a parcela atual (2/3) na fatura anterior à atual: essa já fechou
  await page.goto(`${cardUrl}/em-andamento`);
  await pickCategory(page, 'Casa e manutenção');
  await page.getByLabel('Descrição').fill('Geladeira D99');
  await page.getByLabel('Valor total da compra').fill('30,00');
  await page.getByLabel('Data da compra').fill(addMonths(today(), -3));
  await page.getByLabel('Parcela atual', { exact: true }).fill('2');
  await page.getByLabel('Total de parcelas').fill('3');
  await page
    .getByLabel('Fatura em que a parcela atual cai')
    .selectOption(toMonthParam(addMonths(current.referenceMonth, -1)));
  await page.getByRole('button', { name: 'Cadastrar parcelamento' }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    formatMonthLabel(addMonths(current.referenceMonth, -1)),
  );
  await expect(page.getByText(/^(Fechada|Atrasada)$/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pagar fatura' })).toBeVisible();
  await expect(launch()).toHaveCount(0);
  await expect(limitBlock()).toContainText('Limite do cartão hoje'); // fechada por pagar: com o limite de hoje

  // paga (fica fora dos pendentes dos outros testes) e continua sem o botão
  await page.getByRole('button', { name: 'Pagar fatura' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirmar pagamento' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Paga', { exact: true }).first()).toBeVisible();
  await expect(launch()).toHaveCount(0);
  await expect(limitBlock()).toHaveCount(0); // paga: sem limite
  await noHorizontalScroll();
});

test('link antigo para uma fatura que não é a atual cai no formulário normal, sem trava', async () => {
  const closedId = page.url().split('/').pop();
  await page.goto(`/lancamentos/novo?tipo=cartao&cartao=${cardUrl.split('/').pop()}&fatura=${closedId}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Novo lançamento');
  await expect(page.getByTestId('invoice-target')).toHaveCount(0);
  await expect(page.getByLabel('Cartão', { exact: true })).not.toHaveAttribute('readonly', '');
});

test('cartão adicional sem limite: a fatura não mostra limite e os botões ficam no mesmo lugar (EDU-42)', async () => {
  // mede em 375px, como a fatura com limite do 1º teste; o teste anterior não pode ter deixado outra largura
  expect(page.viewportSize()).toEqual({ width: 375, height: 812 });
  await page.goto('/cartoes/novo');
  await page.getByLabel('Nome').fill('Adicional D99');
  await page.getByLabel('Dia do vencimento').fill(String(rule.dueDay));
  await page.getByLabel('Cartão adicional de outra pessoa (titular)').check();
  await page.getByLabel('Titular', { exact: true }).fill('Titular D99');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page).toHaveURL(/\/cartoes\/[0-9a-f-]{36}$/);
  const extraUrl = page.url();

  await page.goto(`/lancamentos/novo?tipo=cartao&cartao=${extraUrl.split('/').pop()}`);
  await pickCategory(page, 'Compras');
  await page.getByLabel('Valor total da compra').fill('15,00');
  await page.getByLabel('Descrição').fill('Pão D99');
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\/[0-9a-f-]{36}$/);
  const pay = page.getByRole('button', { name: 'Adiantar fatura' });
  await expect(pay).toBeVisible();
  await expect(launch()).toBeVisible();
  await expect(limitBlock()).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(/Comprometido|Limite compartilhado/);
  await buttonsRightBelowSummary(); // o mesmo lugar da fatura com limite do 1º teste
  await noHorizontalScroll();
});
