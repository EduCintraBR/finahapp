/**
 * D98: adiantar a fatura atual em aberto (375px). Adiantamento parcial e total, nova compra depois de quitar,
 * Desfazer, e o efeito em saldo, limite e "A pagar" sem contar duas vezes. Fatura futura não oferece adiantar;
 * fatura fechada continua com "Pagar fatura". Nenhuma data ou mês fixo: tudo sai de hoje e da regra do cartão.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { resolveInvoice } from '../../src/domain/card/invoices';
import { addMonths, monthStart, toMonthParam, today } from '../../src/domain/dates';
import { tryParseBRL } from '../../src/domain/money';
import { e2eEnv } from './env';
import { visibleText } from './home';
import { login } from './login';
import { pickCategory } from './forms';

test.describe.configure({ mode: 'serial' });

const CARD = 'Cartão Adiantar D98';
const rule = { closingDay: 13, dueDay: 20 }; // vencimento 20 → fechamento sugerido 13
const brl = (s: string) => new RegExp(`R\\$\\s${s.replace(/\./g, '\\.')}`);

let page: Page;
let current: ReturnType<typeof resolveInvoice>; // a fatura que recebe uma compra feita hoje
// "A pagar" do mês em que a fatura atual vence (sem ?mes= quando é o mês corrente)
let dueQs = '';
let cardUrl = '';
let invoiceUrl = '';
let balanceBefore = 0;
let rulerPayBefore = 0;

const advanceBtn = () => page.getByRole('button', { name: 'Adiantar fatura' });
const payBtn = () => page.getByRole('button', { name: 'Pagar fatura' });
const remaining = () => page.getByTestId('invoice-remaining');
const available = () => page.getByText(/^Disponível/).first();
const noHorizontalScroll = async () =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

/** Quantidade de itens "a pagar" na régua do mês do vencimento da fatura (0 quando não há). */
async function rulerPayCount(): Promise<number> {
  await page.goto(`/${dueQs}`);
  const label = (await page.getByTestId('month-ruler').getAttribute('aria-label')) ?? '';
  const m = /(\d+)\s+a pagar/.exec(label);
  return m ? Number(m[1]) : 0;
}

/** Saldo da conta na Início, em centavos. */
async function balance(): Promise<number> {
  await page.goto('/');
  const text = (await visibleText(page.getByTestId('balance-main'))).replace(/\s+/g, ' ');
  const m = /(−|-)?R\$\s?([\d.]+,\d{2})/.exec(text)!;
  const r = tryParseBRL(m[2]!);
  if (!r.ok) throw new Error(`saldo ilegível: ${text}`);
  return m[1] ? -r.value : r.value;
}

/** A linha da fatura deste cartão em "A pagar" do mês do vencimento. */
async function toPayLine() {
  await page.goto(`/resumo/a-pagar${dueQs}`);
  return page.getByTestId('invoice-line').filter({ hasText: CARD });
}

async function advance(amount?: string) {
  await advanceBtn().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('advance-notice')).toContainText('Ainda entram compras até');
  if (amount) await dialog.getByLabel('Valor a adiantar').fill(amount);
  await dialog.getByRole('button', { name: 'Confirmar adiantamento' }).click();
  await expect(dialog).toBeHidden();
}

test.beforeAll(async ({ browser }) => {
  const hoje = today();
  current = resolveInvoice(hoje, [], rule);
  dueQs = monthStart(current.dueDate) === monthStart(hoje) ? '' : `?mes=${toMonthParam(current.dueDate)}`;
  page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await login(page, e2eEnv.users.eduardo);
});
test.afterAll(async () => page.close());

test('fatura atual em aberto mostra "Adiantar fatura" (não "Pagar fatura")', async () => {
  rulerPayBefore = await rulerPayCount();
  await page.goto('/cartoes/novo');
  await page.getByLabel('Nome').fill(CARD);
  await page.getByLabel('Dia do vencimento').fill(String(rule.dueDay));
  await expect(page.getByLabel('Dia do fechamento')).toHaveValue(String(rule.closingDay));
  await page.getByLabel('Limite').fill('1.000,00');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page).toHaveURL(/\/cartoes\/[0-9a-f-]{36}$/);
  cardUrl = page.url();

  await page.goto(`/lancamentos/novo?tipo=cartao&cartao=${cardUrl.split('/').pop()}`);
  await pickCategory(page, 'Compras'); // primeiro: espera a página hidratar
  await page.getByLabel('Valor total da compra').fill('100,00');
  await page.getByLabel('Descrição').fill('Mercado D98');
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\/[0-9a-f-]{36}$/);
  invoiceUrl = page.url();

  await expect(page.getByText('Aberta', { exact: true }).first()).toBeVisible();
  await expect(advanceBtn()).toBeVisible();
  await expect(payBtn()).toHaveCount(0);
  await expect(page.getByText('Falta pagar (até agora)')).toBeVisible();
  await noHorizontalScroll();
  // a fatura com saldo soma +1 na régua do mês do vencimento (listInvoicesDue)
  expect(await rulerPayCount()).toBe(rulerPayBefore + 1);
  balanceBefore = await balance();
});

test('adiantar uma parte: sai do saldo uma vez, libera o limite e abate o "A pagar"', async () => {
  await page.goto(invoiceUrl);
  // mais do que falta pagar: o formulário recusa
  await advanceBtn().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Valor a adiantar')).toHaveValue('100,00');
  await dialog.getByLabel('Valor a adiantar').fill('150,00');
  await dialog.getByRole('button', { name: 'Confirmar adiantamento' }).click();
  await expect(dialog.getByText(/não pode passar do que falta pagar agora/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await advance('40,00');
  await expect(page.getByTestId('invoice-paid')).toContainText(brl('40,00'));
  await expect(page.getByText('Adiantado', { exact: true }).first()).toBeVisible();
  await expect(remaining()).toContainText(brl('60,00'));
  await expect(page.getByText('Aberta', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Pagamentos e adiantamentos')).toBeVisible();
  await noHorizontalScroll();
  await page.screenshot({ path: 'test-results/fatura-adiantada.png', fullPage: true });

  expect(await balance()).toBe(balanceBefore - 4_000);
  await page.goto(cardUrl);
  await expect(available()).toContainText(brl('940,00')); // 1.000 − 100 + 40
  await expect(await toPayLine()).toContainText(brl('60,00')); // só o que falta, não o total
});

test('adiantar o resto: falta R$ 0,00, a fatura segue Aberta e o botão some', async () => {
  await page.goto(invoiceUrl);
  await advance(); // sugestão = o que falta (60,00)
  await expect(remaining()).toContainText(brl('0,00'));
  await expect(page.getByText('Aberta', { exact: true }).first()).toBeVisible();
  await expect(advanceBtn()).toHaveCount(0);
  expect(await balance()).toBe(balanceBefore - 10_000);
  await expect(await toPayLine()).toHaveCount(0);
  // quitada: sai da régua do mês do vencimento
  expect(await rulerPayCount()).toBe(rulerPayBefore);
});

test('compra nova depois de quitar volta a somar no que falta e o botão volta', async () => {
  await page.goto(`/lancamentos/novo?tipo=cartao&cartao=${cardUrl.split('/').pop()}`);
  await pickCategory(page, 'Compras');
  await page.getByLabel('Valor total da compra').fill('50,00');
  await page.getByLabel('Parcelas').fill('2');
  await page.getByLabel('Descrição').fill('Farmácia D98');
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(invoiceUrl);
  await expect(remaining()).toContainText(brl('25,00')); // 1ª de 2 parcelas
  await expect(advanceBtn()).toBeVisible();
  await page.goto(cardUrl);
  await expect(available()).toContainText(brl('950,00')); // 1.000 − 150 + 100
});

test('Desfazer um adiantamento devolve saldo, limite e o que falta pagar', async () => {
  await page.goto(invoiceUrl);
  // a linha do adiantamento de 40,00 (cada linha tem a data, o selo, o valor e o Desfazer)
  const row = page
    .locator('div.flex.items-center.gap-3')
    .filter({ hasText: /R\$\s40,00/ })
    .filter({ has: page.getByRole('button', { name: 'Desfazer', exact: true }) });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Adiantado');
  await row.getByRole('button', { name: 'Desfazer', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('Desfazer este adiantamento?');
  await confirm.getByRole('button', { name: 'Desfazer adiantamento' }).click();
  await expect(remaining()).toContainText(brl('65,00')); // 25,00 + 40,00
  await expect(page.getByTestId('invoice-paid')).toContainText(brl('60,00'));
  expect(await balance()).toBe(balanceBefore - 6_000);
  await page.goto(cardUrl);
  await expect(available()).toContainText(brl('910,00')); // 1.000 − 150 + 60
  await expect(await toPayLine()).toContainText(brl('65,00'));
});

test('fatura futura (2ª parcela), mesmo Aberta, não oferece adiantar nem pagar', async () => {
  await page.goto(invoiceUrl);
  await page.getByRole('link', { name: /Farmácia D98/ }).click();
  await expect(page).toHaveURL(/\/cartoes\/compras\//);
  await page.getByRole('link', { name: /^2\/2/ }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\/[0-9a-f-]{36}$/);
  expect(page.url()).not.toBe(invoiceUrl);
  await expect(page.getByText('Aberta', { exact: true }).first()).toBeVisible();
  await expect(advanceBtn()).toHaveCount(0);
  await expect(payBtn()).toHaveCount(0);
  await expect(page.getByText('Falta pagar', { exact: true })).toBeVisible();
});

test('fatura fechada continua com "Pagar fatura", sem o selo de adiantado', async () => {
  // parcelamento em andamento com a parcela atual (2/3) na fatura anterior à atual: essa já fechou
  await page.goto(`${cardUrl}/em-andamento`);
  await pickCategory(page, 'Casa e manutenção');
  await page.getByLabel('Descrição').fill('Sofá D98');
  await page.getByLabel('Valor total da compra').fill('30,00');
  await page.getByLabel('Data da compra').fill(addMonths(today(), -3));
  await page.getByLabel('Parcela atual', { exact: true }).fill('2');
  await page.getByLabel('Total de parcelas').fill('3');
  await page
    .getByLabel('Fatura em que a parcela atual cai')
    .selectOption(toMonthParam(addMonths(current.referenceMonth, -1)));
  await page.getByRole('button', { name: 'Cadastrar parcelamento' }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/^(Fechada|Atrasada)$/).first()).toBeVisible();
  await expect(advanceBtn()).toHaveCount(0);
  await expect(payBtn()).toBeVisible();
  await expect(page.getByText('Falta pagar', { exact: true })).toBeVisible();

  // paga (fica fora dos pendentes dos outros testes): é pagamento, não adiantamento
  await payBtn().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('advance-notice')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Confirmar pagamento' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Paga', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Pagamentos', { exact: true })).toBeVisible();
  await expect(page.getByText('Adiantado', { exact: true })).toHaveCount(0);
  await noHorizontalScroll();
});

test('tela do cartão (UX-11): adianta a fatura atual direto do bloco do topo', async () => {
  // o teste anterior pôs a 3ª parcela do sofá (R$ 10,00) na fatura atual: os valores vêm da tela, não fixos
  const cents = async (l: Locator) => {
    const m = (await l.textContent())!.match(/([\d.]+,\d{2})/)!;
    return Number(m[1]!.replace(/\./g, '').replace(',', ''));
  };
  const asBrl = (c: number) =>
    brl(`${Math.floor(c / 100).toLocaleString('pt-BR')},${String(c % 100).padStart(2, '0')}`);
  await page.goto(cardUrl);
  const remainingCard = page.getByTestId('card-invoice-remaining');
  const paidCard = page.getByTestId('card-invoice-paid');
  await expect(remainingCard).toContainText(brl('75,00')); // 65,00 + 10,00 do sofá
  const due = await cents(remainingCard);
  const paid = await cents(paidCard);
  const free = await cents(available());
  await expect(advanceBtn()).toBeVisible();
  // UX-12: "Lançar compra" do bloco "Fatura atual" leva o mesmo &fatura= da tela da fatura
  await expect(page.getByRole('link', { name: 'Lançar compra' })).toHaveAttribute(
    'href',
    new RegExp(
      `^/lancamentos/novo\\?tipo=cartao&cartao=${cardUrl.split('/').pop()}&fatura=${invoiceUrl.split('/').pop()}$`,
    ),
  );
  await noHorizontalScroll();

  await advance(); // sugestão = o que falta
  await expect(remainingCard).toContainText(brl('0,00'));
  await expect(paidCard).toContainText(asBrl(paid + due));
  await expect(advanceBtn()).toHaveCount(0);
  await expect(available()).toContainText(asBrl(free + due));
  await noHorizontalScroll();
});
