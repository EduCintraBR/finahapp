/**
 * Aporte (D69) depois de mudar o valor, 375px: o aviso de saldo pede o aporte com a falta daquele valor. Se a pessoa
 * muda o valor (ou a data) depois disso, o aporte antigo não pode ir junto, senão o servidor grava um aporte maior
 * que a falta nova (ele aceita qualquer aporte que cubra a falta). O bloco some até o servidor recalcular a falta.
 * Usa o formulário de Lançar; Pagar/Adiantar fatura e Parcelas usam o mesmo `FundingFields`.
 * Devolve o saldo da conta no fim, para não mudar as specs seguintes.
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from './env';
import { login } from './login';
import { pickCategory, waitHydrated } from './forms';

/** saldo da Início em centavos: "R$ 1.234,56", "−R$ 10,00" ou "− R$ 10,00" */
async function balanceCents(page: Page) {
  await page.goto('/');
  const text = (await page.getByTestId('balance-main').innerText()).trim();
  const value = Number(text.replace(/\D/g, ''));
  return /^[-−]/.test(text) ? -value : value;
}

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
  await expect(fields.getByLabel('Valor do aporte')).toHaveValue('500,00');
  await fields.getByLabel('De onde veio').fill('Poupança');

  // baixa o valor: agora faltam R$ 100,00, e o aporte de R$ 500,00 não vai junto
  await value.fill(String(bal + 10_000));
  await expect(fields).toBeHidden();
  await page.getByRole('button', { name: 'Lançar' }).click();
  // o servidor pede de novo, com a falta nova; a observação digitada continua
  await expect(fields.getByLabel('Valor do aporte')).toHaveValue('100,00');
  await expect(fields.getByLabel('De onde veio')).toHaveValue('Poupança');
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
