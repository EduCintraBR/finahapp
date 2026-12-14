/**
 * "Ocultar valores" nas telas de planejamento, relatórios, importação e Ajustes, 375px. Duas provas: nenhum valor aparece
 * no que a pessoa vê nem nos rótulos do leitor de tela, e salvar um campo oculto sem tocar nele grava os mesmos centavos.
 * O nome do arquivo o põe no fim da suíte: ele cria orçamento, fixo, benefício e empréstimo, que as outras specs esperam
 * não encontrar. Todos os dados são fictícios.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { addMonths, diffMonths, today } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { pickCategory, waitHydrated } from './forms';
import { login } from './login';
import { expectNoMoney } from './money';

test.describe.configure({ mode: 'serial' });

let page: Page;
let loanUrl = '';
let budgetUrl = '';
let templateUrl = '';
let benefitUrl = '';

const CATEGORY = 'Viagens'; // nenhum outro teste usa: o gasto dela é só o deste arquivo
const eye = (scope: Page | Locator, name: 'Ocultar valores' | 'Mostrar valores') =>
  scope.getByRole('button', { name, exact: true });
const tag = (field: Locator) => field.evaluate((el) => el.tagName);
// layout hidratado E rota carregada: antes do clique no olho o streaming já terminou (sem esqueleto)
const ready = async () => {
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
  await expect(page.locator('main [role="status"]', { hasText: 'Carregando' })).toHaveCount(0, {
    timeout: 30_000,
  });
};

async function open(path: string, hidden: boolean) {
  await page.goto(path);
  await ready();
  const button = eye(page, hidden ? 'Ocultar valores' : 'Mostrar valores');
  if (await button.isVisible()) await button.click();
  await expect(eye(page, hidden ? 'Mostrar valores' : 'Ocultar valores')).toBeVisible();
}

/** `expectNoMoney` e mais o texto à vista linha a linha, que pega o valor partido em dois elementos. */
async function noMoney(scope: Locator, where: string) {
  await test.step(where, () => expectNoMoney(scope));
  const lines = (await scope.innerText()).split('\n');
  expect(
    lines.filter((t) => /R\$\s*[-−]?\d|\d,\d{2}(?![\d%])/.test(t)),
    where,
  ).toEqual([]);
}

/** Abre um painel; repete o toque até a página hidratar. */
async function openSheet(button: string | RegExp, dialog: string) {
  const sheet = page.getByRole('dialog', { name: dialog });
  await expect(async () => {
    if (!(await sheet.isVisible()))
      await page.getByRole('button', { name: button, exact: true }).click({ timeout: 2_000 });
    await expect(sheet).toBeVisible({ timeout: 1_000 });
  }).toPass();
  return sheet;
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await login(page, e2eEnv.users.eduardo);
});
test.afterAll(async () => page.close());

test('prepara os dados, com os valores visíveis', async () => {
  await open('/emprestimos/novo', false);
  await waitHydrated(page.getByLabel('Valor recebido'));
  await page.getByLabel('Nome', { exact: true }).fill('Empréstimo no escuro');
  await page.getByLabel('Valor recebido').fill('400000');
  await page.getByLabel('Total a pagar').fill('456789');
  await page.getByLabel('Parcelas').fill('3');
  await page.getByRole('button', { name: 'Cadastrar empréstimo' }).click();
  await expect(page).toHaveURL(/\/emprestimos\/[0-9a-f-]{36}/);
  loanUrl = page.url();

  await page.goto('/lancamentos/novo');
  const value = page.getByLabel('Valor', { exact: true });
  await waitHydrated(value);
  await value.fill('23456');
  await page.getByLabel('Descrição').fill('Viagem no escuro');
  await pickCategory(page, CATEGORY);
  await page.getByRole('button', { name: 'Lançar', exact: true }).click();
  await expect(page).toHaveURL(/\/lancamentos(\?|$)/);

  await page.goto('/orcamentos');
  const sheet = await openSheet('Novo orçamento', 'Novo orçamento');
  await sheet.getByLabel('O que acompanhar').selectOption({ label: CATEGORY });
  await sheet.getByLabel('Limite por mês').fill('12345');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(sheet).toBeHidden();
  await page
    .getByRole('link')
    .filter({ hasText: CATEGORY })
    .filter({ has: page.getByRole('progressbar') })
    .click();
  await expect(page).toHaveURL(/\/orcamentos\/[0-9a-f-]{36}/);
  budgetUrl = page.url();

  await page.goto('/fixos/novo');
  await waitHydrated(page.getByLabel('Valor', { exact: true }));
  await page.getByLabel('Descrição').fill('Fixo no escuro');
  await page.getByLabel('Valor', { exact: true }).fill('7654');
  await page.getByLabel('Dia do vencimento').fill('15');
  await pickCategory(page, 'Contas da casa');
  await page.getByRole('button', { name: 'Cadastrar' }).click();
  await expect(page.getByText('Histórico', { exact: true })).toBeVisible();
  templateUrl = page.url();

  await page.goto('/cartoes/novo');
  await waitHydrated(page.getByLabel('Limite'));
  await page.getByLabel('Nome').fill('Cartão no escuro');
  await page.getByLabel('Dia do vencimento').fill('20');
  await page.getByLabel('Limite').fill('100000');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page).toHaveURL(/\/cartoes\/[0-9a-f-]{36}$/);

  await page.goto('/beneficios/novo');
  await waitHydrated(page.getByLabel('Crédito mensal').first());
  await page.getByRole('button', { name: 'Remover carteira' }).click();
  await page.getByLabel('Nome do cartão').fill('Benefício no escuro');
  await page.getByLabel('Nome da carteira').first().fill('Refeição no escuro');
  await page.getByLabel('Crédito mensal').first().fill('65432');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page).toHaveURL(/\/beneficios\/[0-9a-f-]{36}/);
  benefitUrl = page.url();
});

test('Ajustes: a chave é o mesmo estado do olho e o saldo inicial fica oculto', async () => {
  await open('/ajustes', false);
  const setting = page.getByRole('switch', { name: 'Ocultar valores' });
  await expect(setting).not.toBeChecked();
  // historico.spec.ts muda o saldo inicial do banco compartilhado: este teste grava o seu, alto o bastante para as
  // parcelas pagas adiante não dependerem do que as outras specs gastaram
  await waitHydrated(page.getByLabel('Saldo inicial'));
  await page.getByLabel('Saldo inicial').fill('10000056');
  await page.getByRole('button', { name: 'Salvar saldo inicial' }).click();
  await expect(page.getByText('Saldo inicial atualizado.')).toBeVisible();
  await page.reload();
  await ready();
  await expect(page.getByLabel('Saldo inicial')).toHaveValue('100.000,56');
  await setting.check();
  await expect(eye(page, 'Mostrar valores')).toBeVisible();
  expect(await tag(page.getByLabel('Saldo inicial'))).toBe('BUTTON');
  await expect(page.getByText('O que não é escondido:')).toBeVisible();
  await expect(page.getByText(/^A escolha fica num cookie deste navegador por até 1 ano/)).toBeVisible();
  await noMoney(page.locator('main'), '/ajustes');
  await page.reload();
  await ready();
  await expect(setting).toBeChecked();

  // salvar sem tocar no valor grava o mesmo saldo
  await page.getByRole('button', { name: 'Salvar saldo inicial' }).click();
  await expect(page.getByText('Saldo inicial atualizado.')).toBeVisible();
  await eye(page, 'Mostrar valores').click();
  await expect(setting).not.toBeChecked();
  await page.reload();
  await expect(page.getByLabel('Saldo inicial')).toHaveValue('100.000,56');
});

test('nenhuma tela mostra valor, e o gráfico de valores dá lugar ao aviso', async () => {
  test.slow(); // abre 14 telas, e o `next dev` compila cada uma na primeira visita
  await open('/', true);
  const screens: { path: string; chart?: boolean }[] = [
    { path: '/resumo/previsto', chart: true },
    { path: '/resumo/a-pagar' },
    { path: '/relatorios', chart: true },
    { path: '/relatorios?visao=bruto', chart: true },
    { path: '/relatorios/projecao' },
    { path: '/orcamentos' },
    { path: budgetUrl, chart: true },
    { path: '/emprestimos' },
    { path: loanUrl },
    { path: '/fixos' },
    { path: templateUrl },
    { path: benefitUrl },
  ];
  for (const { path, chart } of screens) {
    await page.goto(path);
    await ready();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const main = page.locator('main');
    await expect(main, path).toContainText('••••');
    await noMoney(main, path);
    // /orcamentos só tem gráfico com teto do mês, que orcamentos.spec.ts deixa cadastrado
    if (chart) await expect(page.locator('[data-slot=hidden-chart]'), path).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
  }

  // orçamento estourado: a palavra e a porcentagem ficam, sem os reais
  await page.goto('/orcamentos');
  await expect(page.getByTestId('budget-alerts')).toContainText(`${CATEGORY} passou do orçamento (190%)`);
  // a fatia abre o detalhe da categoria
  await page.goto('/relatorios');
  await page
    .getByRole('main')
    .getByRole('link', { name: new RegExp(CATEGORY) })
    .last()
    .click();
  await expect(page).toHaveURL(/\/relatorios\/categoria\//);
  await expect(page.getByTestId('category-total').first()).toContainText('••••');
  await noMoney(page.locator('main'), 'detalhe da categoria');
});

test('total previsto: a cor da máscara é a mesma com zero e com valor', async () => {
  test.slow(); // 18 cargas de página
  const empty = addMonths(today(), -36).slice(0, 7); // mês sem nenhum lançamento
  const totals = [
    { path: '/', id: 'kpi-a-pagar' },
    { path: '/', id: 'kpi-a-receber' },
    { path: '/lancamentos', id: 'kpi-a-pagar' },
    { path: '/lancamentos', id: 'kpi-a-receber' },
    { path: '/resumo/a-pagar', id: 'detail-total' },
    { path: '/resumo/a-receber', id: 'detail-total' },
  ];
  // Fora do template do streaming: o Next guarda uma cópia do conteúdo em <div hidden id="S:n"> até
  // trocá-la pelo esqueleto, e essa cópia (com "R$ 0,00" sem máscara) fazia o seletor achar 2 spans.
  // Não filtra por visibilidade: em 375px o resumo de /lancamentos fica recolhido (display:none) e o
  // teste confere o DOM mesmo assim. Dois spans fora do template (duplicata ou vazamento) ainda reprovam.
  const amount = (id: string) =>
    page.locator(
      `[data-testid="${id}"]:is(span):not([hidden] *), [data-testid="${id}"] span.tabular-nums:not([hidden] *)`,
    );
  for (const { path, id } of totals) {
    await open(`${path}?mes=${empty}`, false);
    await expect(amount(id), path).toHaveText(/^R\$\s0,00$/);
    await expect(amount(id), path).not.toHaveClass(/text-muted-foreground/);
    await open(`${path}?mes=${empty}`, true);
    await expect(amount(id), path).toHaveClass(/text-muted-foreground/);
    await page.goto(path);
    await expect(amount(id), path).toHaveClass(/text-muted-foreground/);
  }
});

test('previsto: sem simulação não há veredito de saldo; com ela, a frase fica sem o valor', async () => {
  await open('/resumo/previsto', true);
  await expect(page.getByTestId('forecast-negative')).toHaveCount(0);
  await expect(page.getByText(/enhum dia negativo/)).toHaveCount(0);
  await expect(page.getByTestId('forecast-lowest')).toContainText('••••');

  await page.getByLabel('Cartão', { exact: true }).selectOption({ label: 'Cartão no escuro' });
  await page.getByLabel('Valor', { exact: true }).fill('99999999');
  await page.getByLabel('Parcelas').selectOption({ label: '3x' }); // sair do campo oculta o que foi digitado
  const result = page.getByTestId('simulation-result');
  await expect(result).toContainText(/A conta fica negativa em .* \(R\$\s••••/);
  await expect(result).toContainText(/Passa do limite livre do cartão \(R\$\s••••/);
  await expect(result.locator('.text-destructive')).toHaveCount(0);
  await noMoney(page.locator('main'), 'simulação');
});

test('conferir saldo: o saldo do app e a diferença saem com a máscara', async () => {
  // uma conferência por dia, e fase2.spec.ts já registra a de hoje: esta fica no dia do saldo inicial
  await page.goto('/ajustes');
  const date = await page.getByLabel('Em', { exact: true }).inputValue();
  await open('/conta/conferencia', true);
  await page.getByLabel('Data', { exact: true }).fill(date);
  await page.getByLabel('Saldo no banco').fill('123');
  await page.getByRole('button', { name: 'Ver saldo do app nessa data' }).click();
  await expect(page.getByText(/^Saldo do app em/)).toBeVisible();
  await noMoney(page.locator('main'), 'prévia da conferência');
  await page.getByRole('button', { name: 'Só registrar' }).click();
  await expect(page.getByText('Conferência registrada.')).toBeVisible();
  await expect(page.locator('main')).toContainText(/Diferença de R\$\s••••.* registrada, sem ajuste/);
  await page.reload();
  await expect(page.locator('main')).toContainText(/Diferença de R\$\s••••.* sem ajuste/);
  await noMoney(page.locator('main'), 'conferências anteriores');
});

test('salvar com o valor oculto não muda os centavos: orçamento, fixo e benefício', async () => {
  const cases = [
    { url: budgetUrl, button: 'Mudar o valor', dialog: CATEGORY, label: 'Limite por mês', value: '123,45' },
    {
      url: templateUrl,
      button: 'Editar',
      dialog: 'Alterar a partir de um mês',
      label: 'Valor',
      value: '76,54',
    },
    {
      url: benefitUrl,
      button: 'Editar',
      dialog: 'Editar cartão de benefícios',
      label: 'Crédito mensal, Refeição no escuro',
      value: '654,32',
    },
  ];
  for (const c of cases) {
    await open(c.url, true);
    let sheet = await openSheet(c.button, c.dialog);
    expect(await tag(sheet.getByLabel(c.label, { exact: true })), c.url).toBe('BUTTON');
    await expect(eye(sheet, 'Mostrar valores')).toBeVisible();
    await noMoney(sheet, c.dialog);
    await sheet.getByRole('button', { name: /^(Salvar|Aplicar mudança)/ }).click();
    await expect(sheet).toBeHidden();
    await open(page.url(), false);
    sheet = await openSheet(c.button, c.dialog);
    await expect(sheet.getByLabel(c.label, { exact: true })).toHaveValue(c.value);
    await page.keyboard.press('Escape');
  }
});

test('pagar parcela com o valor sugerido oculto grava a soma das parcelas', async () => {
  await open(loanUrl, true);
  const sheet = await openSheet(/^Pagar 1 parcela/, 'Pagar parcelas');
  const paid = sheet.getByLabel('Valor que paguei');
  expect(await tag(paid)).toBe('BUTTON');
  await expect(sheet.getByTestId('pay-preview')).toContainText('sem desconto');
  await noMoney(sheet, 'Pagar parcelas');

  // o olho do painel mostra o mesmo valor; digitar outro muda a prévia, e limpar o painel volta à sugestão
  await eye(sheet, 'Mostrar valores').click();
  await expect(paid).toHaveValue('1.522,63');
  await paid.fill('150000');
  await expect(sheet.getByTestId('pay-preview')).toContainText(/desconto de R\$\s22,63/);
  await paid.fill('0');
  await eye(sheet, 'Ocultar valores').click();
  await expect(sheet.getByTestId('pay-preview')).toContainText('O valor pago precisa ser maior que zero.');
  await noMoney(sheet, 'Pagar parcelas com valor zero oculto');
  await eye(sheet, 'Mostrar valores').click();
  await paid.fill('152263');
  await eye(sheet, 'Ocultar valores').click();
  await sheet.getByRole('button', { name: 'Registrar pagamento' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText(/Pagamento registrado: R\$\s••••/)).toBeVisible();
  await noMoney(page.locator('body'), 'depois de pagar');

  // a segunda vai sem tocar no campo
  await page.getByRole('checkbox', { name: /^2\/3/ }).check();
  const second = await openSheet(/^Pagar 1 parcela/, 'Pagar parcelas');
  expect(await tag(second.getByLabel('Valor que paguei'))).toBe('BUTTON');
  await second.getByRole('button', { name: 'Registrar pagamento' }).click();
  await expect(second).toBeHidden();
  await eye(page, 'Mostrar valores').click();
  await expect(page.getByTestId('loan-paid')).toContainText('3.045,26');
  await expect(page.getByTestId('loan-remaining')).toContainText('1.522,63');
});

test('revisão do extrato importado: linhas, totais e seletor de fatura sem valor', async () => {
  const shift = Math.max(0, diffMonths(today(), '2026-10-18'));
  // outro arquivo para o app: o mesmo extrato já entrou em importacao-conta.spec.ts
  const text = readFileSync(join(process.cwd(), 'tests/fixtures/nubank-account.ofx'), 'utf8')
    .replace(
      /<(DTPOSTED|DTSTART|DTEND|DTASOF)>(\d{4})(\d{2})(\d{2})/g,
      (_, t: string, y: string, m: string, d: string) =>
        `<${t}>${addMonths(`${y}-${m}-${d}`, shift).replace(/-/g, '')}`,
    )
    .replace(/<FITID>1/g, '<FITID>9');
  await open('/lancamentos/importar', true);
  await page.getByLabel('Arquivo do extrato (OFX ou CSV)').setInputFiles({
    name: 'extrato-no-escuro.ofx',
    mimeType: 'application/x-ofx',
    buffer: Buffer.from(text, 'utf8'),
  });
  await page.getByRole('button', { name: 'Importar e revisar' }).click();
  await expect(page).toHaveURL(/\/importacoes\//);
  await expect(page.getByText(/no app:.*no arquivo:/)).toContainText('••••');
  await noMoney(page.locator('main'), 'revisão do extrato');
});
