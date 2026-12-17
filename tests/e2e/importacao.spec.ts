/**
 * Importação da fatura por OFX e por CSV no navegador (375px). O OFX é a fixture anonimizada do Nubank.
 * As datas da fixture são deslocadas para o mês atual, para o teste valer em qualquer data.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { addMonths, diffMonths, formatMonthLabel, monthStart, today } from '../../src/domain/dates';
import { e2eEnv } from './env';
import { login } from './login';

function shiftedFixture(): Buffer {
  const shift = Math.max(0, diffMonths(today(), '2026-10-18'));
  const text = readFileSync(join(process.cwd(), 'tests/fixtures/nubank-card.ofx'), 'latin1').replace(
    /<(DTPOSTED|DTSTART|DTEND|DTASOF)>(\d{4})(\d{2})(\d{2})/g,
    (_, tag: string, y: string, m: string, d: string) => {
      const iso = addMonths(`${y}-${m}-${d}`, shift);
      return `<${tag}>${iso.replace(/-/g, '')}`;
    },
  );
  return Buffer.from(text, 'latin1');
}

test('importar a fatura: criar em lote, confirmar o total da parcela 1/2 e bater com o arquivo', async ({
  page,
}) => {
  await login(page, e2eEnv.users.eduardo);

  await page.goto('/cartoes/novo');
  await page.getByLabel('Nome').fill('Nubank Import');
  await page.getByLabel('Dia do vencimento').fill('16');
  await expect(page.getByLabel('Dia do fechamento')).toHaveValue('9');
  await page.getByLabel('Limite').fill('4.300,00');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page.getByText('Nubank Import').first()).toBeVisible();

  await page.getByRole('link', { name: 'Importar fatura (OFX)' }).click();
  await page.getByLabel('Arquivo da fatura (OFX ou CSV)').setInputFiles({
    name: 'Nubank_fatura.ofx',
    mimeType: 'application/x-ofx',
    buffer: shiftedFixture(),
  });
  await page.getByRole('button', { name: 'Importar e revisar' }).click();
  await expect(page).toHaveURL(/\/importacoes\//);
  await expect(page.getByText('10 a revisar')).toBeVisible();

  await page.getByRole('button', { name: /Criar as \d+ novas/ }).click();
  await expect(
    page.getByText(/Faltam revisar uma a uma: Farmacia Exemplo \(confirme o total da compra\)/),
  ).toBeVisible();

  const farmacia = page.getByRole('article').filter({ hasText: 'Farmacia Exemplo - Parcela 1/2' });
  await expect(farmacia.getByLabel('Valor total da compra')).toHaveValue('174,76');
  await farmacia.getByLabel('Valor total da compra').fill('174,75');
  await farmacia.getByRole('button', { name: 'Criar lançamento' }).click();

  await expect(page.getByText('bate centavo a centavo')).toBeVisible();
  await expect(page.getByText(/A pagar no app: R\$\s818,61/)).toBeVisible();

  // reimportar o mesmo arquivo é bloqueado
  await page.getByRole('link', { name: 'Importações' }).click();
  await page.getByLabel('Arquivo da fatura (OFX ou CSV)').setInputFiles({
    name: 'Nubank_fatura.ofx',
    mimeType: 'application/x-ofx',
    buffer: shiftedFixture(),
  });
  await page.getByRole('button', { name: 'Importar e revisar' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'já foi importado' })).toBeVisible();
});

test('importar a fatura por CSV: escolher o mês, revisar até o fim e não aceitar o mesmo arquivo de novo', async ({
  page,
}) => {
  await login(page, e2eEnv.users.eduardo);

  await page.goto('/cartoes/novo');
  await page.getByLabel('Nome').fill('Nubank CSV');
  await page.getByLabel('Dia do vencimento').fill('16');
  await expect(page.getByLabel('Dia do fechamento')).toHaveValue('9');
  await page.getByLabel('Limite').fill('4.300,00');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page.getByText('Nubank CSV').first()).toBeVisible();
  await page.getByRole('link', { name: 'Importar fatura (OFX)' }).click();

  // a fatura em que a compra de hoje cai: o cartão fecha no dia 9, então a partir dele já é a do mês seguinte
  const date = today();
  const month = Number(date.slice(8)) < 9 ? monthStart(date) : addMonths(monthStart(date), 1);
  const file = {
    name: 'fatura.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'date,category,title,amount',
        `${date},restaurante,Restaurante Exemplo CSV,36.13`,
        `${date},saúde,Drogaria Exemplo CSV,39.00`,
        `${date},compras,Loja Exemplo CSV,100.00`,
      ].join('\n'),
    ),
  };
  const send = async () => {
    await page.getByLabel('Arquivo da fatura (OFX ou CSV)').setInputFiles(file);
    await page.getByLabel('Mês da fatura (só para CSV)').selectOption(month.slice(0, 7));
    await page.getByRole('button', { name: 'Importar e revisar' }).click();
  };
  await send();
  await expect(page).toHaveURL(/\/importacoes\//);
  await expect(
    page.getByText(`Mês da fatura: ${formatMonthLabel(month)}, 3 linhas, 3 a revisar`),
  ).toBeVisible();

  const line = (name: string) => page.getByRole('article').filter({ hasText: name });
  await line('Drogaria Exemplo CSV').getByRole('button', { name: 'Ignorar linha' }).click();
  await expect(page.getByText('3 linhas, 2 a revisar')).toBeVisible();
  await line('Loja Exemplo CSV').getByRole('button', { name: 'Criar lançamento' }).click();
  await expect(page.getByText('3 linhas, 1 a revisar')).toBeVisible();
  await page.getByRole('button', { name: 'Criar as 1 novas' }).click();
  await expect(page.getByText('3 linhas, 0 a revisar')).toBeVisible();

  await page.getByRole('link', { name: 'Importações' }).click();
  await send();
  await expect(page.getByRole('alert').filter({ hasText: 'já foi importado' })).toBeVisible();
});

test('importação: linha ou lote que não existe mostra o erro e não muda nada', async ({ page }) => {
  await login(page, e2eEnv.users.eduardo);

  await page.goto('/cartoes/novo');
  await page.getByLabel('Nome').fill('Cartão Aviso');
  await page.getByLabel('Dia do vencimento').fill('16');
  await expect(page.getByLabel('Dia do fechamento')).toHaveValue('9');
  await page.getByLabel('Limite').fill('4.300,00');
  await page.getByRole('button', { name: 'Cadastrar cartão' }).click();
  await expect(page.getByText('Cartão Aviso').first()).toBeVisible();
  await page.getByRole('link', { name: 'Importar fatura (OFX)' }).click();

  const date = today();
  const month = Number(date.slice(8)) < 9 ? monthStart(date) : addMonths(monthStart(date), 1);
  await page.getByLabel('Arquivo da fatura (OFX ou CSV)').setInputFiles({
    name: 'aviso.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'date,category,title,amount',
        `${date},compras,Loja Aviso 1,10.00`,
        `${date},compras,Loja Aviso 2,20.00`,
      ].join('\n'),
    ),
  });
  await page.getByLabel('Mês da fatura (só para CSV)').selectOption(month.slice(0, 7));
  await page.getByRole('button', { name: 'Importar e revisar' }).click();
  await expect(page.getByText('2 linhas, 2 a revisar')).toBeVisible();

  // a tela só manda ids que existem: trocar o valor imita uma página velha
  const missing = '00000000-0000-4000-8000-000000000000';
  const swap = (el: HTMLElement | SVGElement, value: string) => void ((el as HTMLInputElement).value = value);
  const first = page.getByRole('checkbox', { name: 'Marcar esta linha' }).first();
  await first.check();
  await first.evaluate(swap, missing);
  await page.getByRole('button', { name: 'Ignorar as marcadas' }).click();
  const lineError = page.getByRole('alert').filter({ hasText: 'não faz parte desta importação' });
  await expect(lineError).toBeVisible();
  await expect(lineError).toContainText('Nada foi ignorado.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.reload();
  await expect(page.getByText('2 linhas, 2 a revisar')).toBeVisible();

  const createAll = page.getByRole('button', { name: 'Criar as 2 novas' });
  await page
    .locator('form')
    .filter({ has: createAll })
    .locator('input[name=batchId]')
    .evaluate(swap, missing);
  await createAll.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Importação não encontrada.' })).toBeVisible();

  await page.reload();
  await expect(page.getByText('2 linhas, 2 a revisar')).toBeVisible();
});
