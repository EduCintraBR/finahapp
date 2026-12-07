/**
 * Aporte (D69) depois de mudar o valor, 375px: o aviso de saldo pede o aporte com a falta daquele valor. Se a pessoa
 * muda o valor (ou a data) depois disso, o aporte antigo não pode ir junto, senão o servidor grava um aporte maior
 * que a falta nova (ele aceita qualquer aporte que cubra a falta). O bloco some até o servidor recalcular a falta.
 * O bloco também some quando sai da tela e volta (fechar o painel, desmarcar "Já paguei"): o formulário esquece a
 * resposta antiga. Cobre Lançar e Parcelas de empréstimo; Pagar/Adiantar fatura usa o mesmo `useFundingRequest`.
 * Devolve o saldo da conta (e apaga o empréstimo) no fim, para não mudar as specs seguintes.
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from './env';
import { login } from './login';
import { moreAction, pickCategory, waitHydrated } from './forms';

/** saldo da Início em centavos: "R$ 1.234,56", "−R$ 10,00" ou "− R$ 10,00" */
async function balanceCents(page: Page) {
  await page.goto('/');
  const text = (await page.getByTestId('balance-main').innerText()).trim();
  const value = Number(text.replace(/\D/g, ''));
  return /^[-−]/.test(text) ? -value : value;
}

/** centavos → "1.234,56", como o campo do aporte mostra */
const decimalBR = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2 }).format(cents / 100);

test('Lançar: baixar o valor depois do aviso de saldo recalcula o aporte, sem mandar o antigo', async ({
  page,
}) => {
  await login(page, e2eEnv.users.eduardo);
  const bal = await balanceCents(page);
  expect(bal, 'precisa de saldo positivo').toBeGreaterThan(0);

  await page.goto('/lancamentos/novo');
  const value = page.getByLabel('Valor', { exact: true });
  await waitHydrated(value);
  await value.fill(String(bal + 50_000)); // faltam R$ 500,00
  await page.getByLabel('Descrição').fill('Conta do aporte recalculado');
  await pickCategory(page, 'Contas da casa');
  await page.getByLabel('Já paguei').check();
  await page.getByRole('button', { name: 'Lançar' }).click();

  const fields = page.getByTestId('funding-fields');
  const alert = page.locator('main').getByRole('alert');
  await expect(fields.getByLabel('Valor do aporte')).toHaveValue('500,00');
  await expect(alert).toContainText('500,00');
  await expect(alert).toHaveCount(1); // a falta aparece uma vez só: no bloco do aporte, sem o aviso vermelho repetido
  await expect(fields.getByRole('alert')).toHaveCount(1);
  await fields.getByLabel('De onde veio').fill('Poupança');

  // baixa o valor: agora faltam R$ 100,00; o bloco do aporte e o aviso antigo de saldo somem juntos
  await value.fill(String(bal + 10_000));
  await expect(fields).toBeHidden();
  await expect(alert).toHaveCount(0);
  await page.getByRole('button', { name: 'Lançar' }).click();
  // o servidor pede de novo, com a falta nova; a observação digitada continua
  await expect(fields.getByLabel('Valor do aporte')).toHaveValue('100,00');
  await expect(fields.getByLabel('De onde veio')).toHaveValue('Poupança');

  // desmarcar e remarcar "Já paguei" tira o bloco da tela: ele e o aviso antigo não voltam
  const paid = page.getByLabel('Já paguei');
  await paid.uncheck();
  await expect(fields).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  await paid.check();
  await expect(fields).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(fields.getByLabel('Valor do aporte')).toHaveValue('100,00');
  await fields.getByLabel('De onde veio').fill('Poupança');
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(/\/lancamentos(\?|$)/);

  // gravou o aporte da falta nova: saldo + R$ 100,00 − (saldo + R$ 100,00) = 0
  await expect(page.getByRole('link', { name: /Aporte · Conta do aporte recalculado/ })).toContainText(
    '100,00',
  );
  expect(await balanceCents(page)).toBe(0);

  // devolve o saldo (uma receita recebida do mesmo valor)
  await page.goto('/lancamentos/novo');
  await waitHydrated(value);
  await page.getByRole('radio', { name: 'Receita' }).click();
  await value.fill(String(bal));
  await page.getByLabel('Descrição').fill('Devolve o saldo do teste de aporte');
  await pickCategory(page, 'Salário CLT');
  await page.getByLabel('Recebi').check();
  await page.getByRole('button', { name: 'Lançar' }).click();
  await expect(page).toHaveURL(/\/lancamentos(\?|$)/);
  expect(await balanceCents(page)).toBe(bal);
});

test('Parcelas: fechar o painel, marcar menos parcelas e reabrir não traz o aporte antigo', async ({
  page,
}) => {
  await login(page, e2eEnv.users.eduardo);
  const bal = await balanceCents(page);
  expect(bal, 'precisa de saldo positivo').toBeGreaterThan(0);

  // depois de receber R$ 100,00, cada parcela passa R$ 500,00 do saldo
  const each = bal + 10_000 + 50_000;
  await page.goto('/emprestimos/novo');
  const received = page.getByLabel('Valor recebido');
  await waitHydrated(received);
  await page.getByLabel('Nome', { exact: true }).fill('Empréstimo do teste de aporte');
  await received.fill('10000');
  await page.getByLabel('Total a pagar').fill(String(2 * each));
  await page.getByLabel('Parcelas').fill('2');
  await page.getByRole('button', { name: 'Cadastrar empréstimo' }).click();
  await expect(page).toHaveURL(/\/emprestimos\/[0-9a-f-]{36}/);
  const loanUrl = page.url();

  const payButton = page.getByRole('button', { name: /^Pagar \d+ parcelas?/ });
  const sheet = page.getByRole('dialog', { name: 'Pagar parcelas' });
  const openPay = () =>
    expect(async () => {
      if (!(await sheet.isVisible())) await payButton.click();
      await expect(sheet).toBeVisible({ timeout: 1_000 });
    }).toPass();
  const fields = sheet.getByTestId('funding-fields');

  // as 2 parcelas: o servidor pede o aporte de uma parcela + R$ 500,00
  await expect(async () => {
    await page.getByRole('button', { name: /^Todas/ }).click();
    await expect(payButton).toHaveText(/Pagar 2 parcelas/, { timeout: 1_000 });
  }).toPass();
  await openPay();
  await sheet.getByRole('button', { name: 'Registrar pagamento' }).click();
  await expect(fields.getByLabel('Valor do aporte')).toHaveValue(decimalBR(each + 50_000));
  await fields.getByLabel('De onde veio').fill('Poupança');

  // fecha, marca só a 1ª e reabre: o aporte antigo (maior) não volta
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await page.getByRole('checkbox', { name: /^2\/2/ }).uncheck();
  await expect(payButton).toHaveText(/Pagar 1 parcela/);
  await openPay();
  await expect(fields).toHaveCount(0);
  await expect(sheet.getByRole('alert')).toHaveCount(0);
  // ao confirmar, o servidor recalcula: falta só R$ 500,00 (com o aporte antigo, teria pago e sobrado no saldo)
  await sheet.getByRole('button', { name: 'Registrar pagamento' }).click();
  await expect(fields.getByLabel('Valor do aporte')).toHaveValue('500,00');

  // nada foi pago: apaga o empréstimo e o saldo volta
  await page.keyboard.press('Escape');
  await page.goto(loanUrl);
  await moreAction(page, 'Excluir empréstimo');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click();
  await expect(page).toHaveURL(/\/emprestimos$/);
  expect(await balanceCents(page)).toBe(bal);
});
