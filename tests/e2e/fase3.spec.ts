/**
 * Fase 3 no navegador (375px): cartão, compra parcelada, fatura, pagamento, antecipação,
 * estorno total, assinatura no cartão e parcelamento em andamento. O limite disponível é
 * conferido a cada passo (fórmula canônica). Datas relativas a "hoje" (fechamento dia 3).
 */
import { expect, test, type Page } from '@playwright/test';
import { resolveInvoice } from '../../src/domain/card/invoices';
import { addMonths, formatMonthLabel, today } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { login } from './login';
import { panelSettled, pickCategory } from './forms';

test.describe.configure({ mode: 'serial' });

const brl = (s: string) => new RegExp(`R\\$\\s${s.replace(/\./g, '\\.')}`);
let page: Page;
let cardUrl = '';
let planUrl = '';

const available = (p: Page) => p.getByText(/^Disponível/).first();

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, e2eEnv.users.rodrigo);
});

test.afterAll(async () => page.close());

test('cadastrar cartão: fechamento sugerido = vencimento − 7', async () => {
  await page.goto('/cartoes/novo');
  await page.getByLabel('Nome').fill('Nubank Teste');
  await page.getByLabel('Dia do vencimento').fill('10');
  await expect(page.getByLabel('Dia do fechamento')).toHaveValue('3');
  await page.getByLabel('Limite').fill('5.000,00');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(
    page.getByRole('heading', { name: 'Nubank Teste' }).or(page.getByText('Nubank Teste').first()),
  ).toBeVisible();
  cardUrl = page.url();
  await expect(available(page)).toContainText(brl('5.000,00'));
});

test('compra parcelada em 3x pelo botão +, resto do arredondamento na 1ª', async () => {
  await page.goto('/lancamentos/novo?tipo=cartao');
  await expect(page.getByRole('radio', { name: 'Cartão' })).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Valor total da compra').fill('100,00');
  await page.getByLabel('Parcelas').fill('3');
  await expect(page.getByText(/1ª de R\$\s33,34 \+ 2× de R\$\s33,33/)).toBeVisible();
  await page.getByLabel('Descrição').fill('Tênis');
  await pickCategory(page, 'Compras');
  await page.getByRole('button', { name: 'Lançar' }).click();

  // depois de lançar volta para a fatura onde a compra caiu (os detalhes só abrem se você tocar nela)
  await expect(page).toHaveURL(/\/cartoes\/faturas\//);
  await expect(page.getByRole('heading', { level: 3 }).first()).toBeVisible(); // itens separados por dia
  await page.getByRole('link', { name: /Tênis/ }).first().click();
  await expect(page).toHaveURL(/\/cartoes\/compras\//);
  planUrl = page.url();
  for (const p of ['1/3', '2/3', '3/3']) await expect(page.getByText(p, { exact: true })).toBeVisible();
  await page.goto(cardUrl);
  await expect(available(page)).toContainText(brl('4.900,00'));
});

test('fatura da 1ª parcela, ainda aberta: adiantar (D98) libera o limite', async () => {
  await page.goto(planUrl);
  await page.getByRole('link', { name: /^1\/3/ }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\//);
  await expect(page.getByText('Aberta').first()).toBeVisible();
  await page.getByRole('button', { name: 'Adiantar fatura' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Valor a adiantar')).toHaveValue('33,34');
  await dialog.getByRole('button', { name: 'Confirmar adiantamento' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('invoice-paid')).toContainText(brl('33,34'));
  await page.goto(cardUrl);
  await expect(available(page)).toContainText(brl('4.933,34'));
});

test('fatura adiantada: a linha do adiantamento cabe na tela e o Desfazer devolve o que falta pagar', async () => {
  // esta página (browser.newPage) não herda o celular da configuração: fixa os 375px aqui
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(planUrl);
  await page.getByRole('link', { name: /^1\/3/ }).click();
  const desfazer = page.getByRole('button', { name: 'Desfazer', exact: true });
  await expect(desfazer).toBeVisible();
  // regressão: o botão de texto ocupava 100% da linha e saía da tela (375px)
  const box = (await desfazer.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expect(page.getByText(/por Rodrigo/)).toBeVisible();

  await desfazer.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Desfazer adiantamento' }).click();
  await expect(page.getByRole('button', { name: 'Desfazer', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Adiantar fatura' })).toBeVisible();

  // refaz o adiantamento: os próximos testes seguem com a fatura quitada até agora
  await page.getByRole('button', { name: 'Adiantar fatura' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirmar adiantamento' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('invoice-paid')).toContainText(brl('33,34'));
});

test('antecipar a última parcela, paga avulsa com desconto', async () => {
  await page.goto(planUrl);
  await page.getByText('Antecipar parcelas').click();
  await panelSettled(page.getByRole('dialog', { name: 'Antecipar parcelas' }));
  await expect(page.getByRole('checkbox', { name: /3\/3/ })).toBeChecked();
  await page.getByLabel('Valor pago').fill('30,00');
  const direct = page.getByRole('radio', { name: 'Pago avulso (Pix)' });
  await direct.click();
  await expect(direct).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Antecipar' }).click();
  await expect(page.getByText('Antecipação registrada.')).toBeVisible();
  await page.reload();
  await expect(page.getByText(/economia/)).toContainText(brl('3,33'));
  await page.goto(cardUrl);
  await expect(available(page)).toContainText(brl('4.966,67')); // libera o bruto (33,33)
});

test('cancelar a compra toda (Modo B): o que já foi pago volta como crédito', async () => {
  await page.goto(planUrl);
  await page.getByText('Estorno / devolução').click();
  await panelSettled(page.getByRole('dialog', { name: 'Estorno / devolução' }));
  const cancelAll = page.getByRole('radio', { name: /Cancelar a compra toda/ });
  await cancelAll.click();
  await expect(cancelAll).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Cancelar compra' }).click();
  await expect(page.getByText('Cancelada').first()).toBeVisible();
  // o crédito cai na fatura aberta atual (a mesma da 1ª parcela), não numa fatura distante.
  // O mês sai da regra do cartão (fechamento dia 3, invariante 5) e da própria linha da 1ª parcela,
  // nunca de um mês fixo: no dia do fechamento a fatura atual já é a do mês seguinte (e vira o ano).
  const firstInvoice = formatMonthLabel(
    resolveInvoice(today(), [], { closingDay: 3, dueDay: 10 }).referenceMonth,
  );
  await expect(page.getByRole('link', { name: /^1\/3/ })).toContainText(`fatura de ${firstInvoice}`);
  const credit = page.getByRole('link', { name: /Estorno Tênis/ });
  await expect(credit).toContainText(brl('30,00'));
  await expect(credit).toContainText(`fatura de ${firstInvoice}`);
  await page.goto(cardUrl);
  // parcelas não cobradas canceladas; crédito = antecipação paga (30,00); pagamento de 33,34 continua valendo
  await expect(available(page)).toContainText(brl('5.063,34'));
  await expect(available(page)).toContainText('crédito na fatura');
});

test('assinatura no cartão vira compra no dia da cobrança', async () => {
  await page.goto('/fixos/novo');
  await page.getByLabel('Descrição').fill('Streaming');
  await page.getByLabel(/^Valor/).fill('55,90');
  await page.getByLabel('Dia do vencimento').fill(String(Number(today().slice(8))));
  await pickCategory(page, 'Assinaturas');
  await page.getByLabel('Meio').selectOption({ label: 'Cartão de crédito' });
  await page.getByLabel('Cartão', { exact: true }).selectOption({ label: 'Nubank Teste' });
  await page.getByRole('button', { name: 'Cadastrar' }).click();
  await expect(page.getByText('Histórico', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Streaming/ })).toBeVisible();
  await page.goto(cardUrl);
  await expect(available(page)).toContainText(brl('5.007,44'));
});

test('parcelamento em andamento: só as parcelas restantes', async () => {
  await page.goto(`${cardUrl}/em-andamento`);
  await page.getByLabel('Descrição').fill('Geladeira');
  await page.getByLabel('Valor total da compra').fill('1.000,00');
  // compra de 8 meses atrás: a 9ª de 10 parcelas é a deste mês (sem data fixa que envelhece)
  await page.getByLabel('Data da compra').fill(addMonths(today(), -8));
  await page.getByLabel('Parcela atual', { exact: true }).fill('9');
  await page.getByLabel('Total de parcelas').fill('10');
  await pickCategory(page, 'Casa e manutenção');
  await page.getByRole('button', { name: 'Cadastrar parcelamento' }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\//);
  await page
    .getByRole('link', { name: /Geladeira/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/cartoes\/compras\//);
  await expect(page.getByText('9/10', { exact: true })).toBeVisible();
  await expect(page.getByText('10/10', { exact: true })).toBeVisible();
  await expect(page.getByText('1/10', { exact: true })).toHaveCount(0);
  await page.goto(cardUrl);
  await expect(available(page)).toContainText(brl('4.807,44'));
});

test('Home mostra o cartão com a fatura atual e o limite', async () => {
  await page.goto('/');
  const card = page.getByRole('link', { name: /^Nubank Teste/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText(brl('4.807,44'));
});

test('compra excluída some da fatura', async () => {
  await page.goto('/lancamentos/novo?tipo=cartao');
  await page.getByLabel('Valor total da compra').fill('12,00');
  await page.getByLabel('Descrição').fill('Lançada errado');
  await pickCategory(page, 'Compras');
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(/\/cartoes\/faturas\//);
  await expect(page.getByText('Lançada errado')).toBeVisible();
  const invoiceUrl = page.url();
  await page.getByRole('link', { name: /Lançada errado/ }).click();
  await expect(page).toHaveURL(/\/cartoes\/compras\//); // espera a navegação antes de guardar a URL
  const purchaseUrl = page.url();

  await page.goto(purchaseUrl);
  await page.getByText('Editar', { exact: true }).click();
  await page.getByRole('button', { name: 'Excluir compra' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click();
  await expect(page).toHaveURL(/\/cartoes\/[0-9a-f-]{36}$/);

  await page.goto(invoiceUrl);
  await expect(page.getByText('Lançada errado')).toHaveCount(0);
});
