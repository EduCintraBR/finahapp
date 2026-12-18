/**
 * EDU-130: campo de dinheiro aceita R$ 0,00, continua podendo ser esvaziado, salva zero sem sinal de menos
 * e recusa zero no servidor onde o valor precisa ser maior que zero.
 *
 * Massa fictícia no finah_e2e; desfaz a conferência criada e restaura o saldo inicial para não interferir nas
 * outras specs, em qualquer ordem e em qualquer dia do mês (inclusive dia 1º).
 */
import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { createDb } from '../../src/db/client';
import { balanceCheckpoints, bankAccounts } from '../../src/db/schema';
import { addDays, formatDateBR, today, type ISODate } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { pickCategory, waitHydrated } from './forms';
import { login } from './login';

test.describe.configure({ mode: 'serial' });

let checkpointDate: ISODate;
let savedAccount: { id: string; openingBalanceCents: number; openingBalanceDate: string } | null = null;
let createdCheckpointId: string | null = null;

test.beforeAll(async () => {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  try {
    const [account] = await db.select().from(bankAccounts).where(eq(bankAccounts.isPrimary, true));
    savedAccount = {
      id: account!.id,
      openingBalanceCents: account!.openingBalanceCents,
      openingBalanceDate: account!.openingBalanceDate,
    };
    const existing = new Set(
      (
        await db
          .select({ d: balanceCheckpoints.checkpointDate })
          .from(balanceCheckpoints)
          .where(eq(balanceCheckpoints.bankAccountId, account!.id))
      ).map((r) => r.d),
    );
    // escolhe um dia livre (<= hoje); se o único dia disponível já tiver conferência (ex.: dia 1º depois da fase2),
    // recua 1 dia na abertura só durante este arquivo e restaura no afterAll
    let d = today();
    while (existing.has(d)) d = addDays(d, -1);
    checkpointDate = d;
    if (checkpointDate < account!.openingBalanceDate) {
      await db
        .update(bankAccounts)
        .set({ openingBalanceDate: checkpointDate })
        .where(eq(bankAccounts.id, account!.id));
    }
  } finally {
    await client.end();
  }
});

test.afterAll(async () => {
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  try {
    if (createdCheckpointId) {
      await db.delete(balanceCheckpoints).where(eq(balanceCheckpoints.id, createdCheckpointId));
    }
    if (savedAccount) {
      await db
        .update(bankAccounts)
        .set({
          openingBalanceCents: savedAccount.openingBalanceCents,
          openingBalanceDate: savedAccount.openingBalanceDate,
        })
        .where(eq(bankAccounts.id, savedAccount.id));
    }
  } finally {
    await client.end();
  }
});

test.beforeEach(async ({ page }) => {
  await login(page, e2eEnv.users.rodrigo);
});

test('Conferir saldo: digitar 0 mostra 0,00, apagar esvazia, salvar 0,00 persiste ao reabrir', async ({
  page,
}) => {
  await page.goto('/conta/conferencia');
  const field = page.getByLabel('Saldo no banco');
  await waitHydrated(field);

  // digitar 0 mostra 0,00 (sem a correção, o campo voltava a ficar vazio)
  await field.click();
  await field.pressSequentially('0');
  await expect(field).toHaveValue('0,00');

  // apagar um dígito de 0,00 esvazia o campo (não volta para 0,00)
  await page.keyboard.press('Backspace');
  await expect(field).toHaveValue('');

  // apagar um dígito de 0,01 também esvazia o campo
  await field.pressSequentially('1');
  await expect(field).toHaveValue('0,01');
  await page.keyboard.press('Backspace');
  await expect(field).toHaveValue('');

  // digitar 0 e depois 5 mostra 0,05
  await field.pressSequentially('05');
  await expect(field).toHaveValue('0,05');
  await field.fill('');
  await expect(field).toHaveValue('');

  // salva a conferência com 0,00 (só registrar, sem alterar lançamentos)
  await page.getByLabel('Data').fill(checkpointDate);
  await field.click();
  await field.pressSequentially('0');
  await expect(field).toHaveValue('0,00');
  await page.getByRole('button', { name: 'Ver saldo do app nessa data' }).click();
  await expect(page.getByText(/Saldo do app em/)).toBeVisible();
  await page.getByRole('button', { name: 'Só registrar' }).click();
  await expect(page.getByText('Conferência registrada.')).toBeVisible();

  // guarda o id para limpar no afterAll
  const { db, client } = createDb(e2eEnv.databaseUrl, { max: 1 });
  try {
    const [cp] = await db
      .select({ id: balanceCheckpoints.id, balance: balanceCheckpoints.statementBalanceCents })
      .from(balanceCheckpoints)
      .where(eq(balanceCheckpoints.checkpointDate, checkpointDate));
    expect(cp?.balance).toBe(0);
    createdCheckpointId = cp?.id ?? null;
  } finally {
    await client.end();
  }

  // ao reabrir a tela, a conferência salva mostra R$ 0,00 (não vazio nem negativo)
  await page.goto('/conta/conferencia');
  const history = page.locator('[data-slot="list-group"]').filter({
    has: page.getByRole('heading', { name: 'Conferências anteriores' }),
  });
  const row = history.getByRole('listitem').filter({ hasText: formatDateBR(checkpointDate) });
  await expect(row).toBeVisible();
  const value = row.locator('> div > span').last();
  await expect(value).toHaveText(/^R\$\s*0,00$/);
});

test('Ajustes (saldo inicial): salvar -0 grava 0 sem sinal e reabre mostrando 0,00, não vazio', async ({
  page,
}) => {
  await page.goto('/ajustes');
  const field = page.getByLabel('Saldo inicial');
  await waitHydrated(field);

  await field.fill('');
  await field.click();
  await field.pressSequentially('-0');
  await expect(field).toHaveValue('-0,00');

  await page.getByRole('button', { name: 'Salvar saldo inicial' }).click();
  await expect(page.getByText('Saldo inicial atualizado.')).toBeVisible();

  // ao reabrir, o campo vem preenchido com 0,00 (sem sinal de menos e não vazio)
  await page.goto('/ajustes');
  await waitHydrated(field);
  await expect(field).toHaveValue('0,00');
});

test('Lançamento novo: 0,00 é recusado pelo servidor e campo vazio segue obrigatório', async ({ page }) => {
  await page.goto('/lancamentos/novo');
  const field = page.locator('#amount');
  await waitHydrated(field);

  await field.click();
  await field.pressSequentially('0');
  await expect(field).toHaveValue('0,00');
  await page.getByLabel('Descrição').fill('Teste valor zero');
  await pickCategory(page, 'Mercado');
  await page.getByRole('button', { name: 'Lançar' }).click();

  await expect(
    page.getByRole('alert').filter({ hasText: 'O valor precisa ser maior que zero.' }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/lancamentos\/novo/);

  // apagar um dígito de 0,00 esvazia o campo e o obrigatório do navegador continua valendo
  await field.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Backspace');
  await expect(field).toHaveValue('');
  expect(await field.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
});
