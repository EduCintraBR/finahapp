/**
 * "Baixar CSV" (EDU-30) no celular: o arquivo chega com as linhas da lista; com os valores ocultos a tela pergunta
 * antes; falha e sessão vencida dizem o que houve e não deixam arquivo. Os lançamentos fictícios saem no fim.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Download, type Page } from '@playwright/test';
import { toMonthParam, today } from '../../src/domain/dates';
import { readCsv } from '../read-csv';
import { expectAlvo } from './alvo';
import { createSplitEntries, removeSplitEntries, type SplitEntry } from './dispositivos/split-data';
import { e2eEnv } from './env';
import { login } from './login';

const TAG = 'CSV';
const month = toMonthParam(today());
let entries: SplitEntry[] = [];

test.beforeAll(async () => {
  entries = await createSplitEntries(TAG);
});
test.afterAll(async () => {
  await removeSplitEntries(entries);
});
test.beforeEach(async ({ page }) => {
  await login(page, e2eEnv.users.rodrigo);
});

const open = async (page: Page, path: string) => {
  await page.goto(path);
  await expect(page.locator('html[data-shortcuts="on"]')).toHaveCount(1);
};
const button = (page: Page, of: string) => page.getByRole('button', { name: `Baixar CSV ${of}` });
const entriesButton = (page: Page) => button(page, 'dos lançamentos');
const contents = async (file: Download) => readCsv(await readFile(await file.path(), 'utf8'));
const save = async (page: Page, click: () => Promise<void>) => {
  const [file] = await Promise.all([page.waitForEvent('download'), click()]);
  return file;
};
/** Conta os arquivos que chegarem a partir daqui. */
const countDownloads = (page: Page) => {
  const files: string[] = [];
  page.on('download', (d) => files.push(d.suggestedFilename()));
  return files;
};

test('lançamentos: baixa as linhas do filtro; sem linhas, desligado com o motivo', async ({ page }) => {
  await open(page, `/lancamentos?q=${encodeURIComponent(`Painel ${TAG}`)}`);
  const box = await entriesButton(page).boundingBox();
  expectAlvo(box!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  const file = await save(page, () => entriesButton(page).click());
  expect(file.suggestedFilename()).toBe(`finah-lancamentos-${month}.csv`);
  const [header, ...rows] = await contents(file);
  expect(header!.at(-1)).toBe('Valor');
  expect(rows.map((r) => [r[1], r.at(-2), r.at(-1)]).sort()).toEqual([
    [`Painel ${TAG} 1`, 'Vence hoje', '-12,34'],
    [`Painel ${TAG} 2`, 'Vence hoje', '-56,78'],
  ]);

  await open(page, '/lancamentos?q=nenhum-com-este-nome');
  await expect(entriesButton(page)).toBeDisabled();
  await expect(entriesButton(page)).toHaveAccessibleDescription('Sem lançamentos neste filtro.');
});

test('relatórios: um arquivo por seção, com os filtros e a visão da tela', async ({ page }) => {
  await open(page, '/relatorios?visao=bruto');
  const byCategory = await save(page, () => button(page, 'do gasto por categoria').click());
  expect(byCategory.suggestedFilename()).toBe(`finah-gasto-por-categoria-${month}.csv`);
  expect((await contents(byCategory))[0]).toEqual([
    'Categoria',
    'Gasto Mensal',
    'Gasto Bruto',
    '% do Gasto Bruto',
  ]);
  const evolution = await save(page, () => button(page, 'da evolução').click());
  expect(evolution.suggestedFilename()).toBe(`finah-evolucao-${month}.csv`);
  expect(await contents(evolution)).toHaveLength(13);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('valores ocultos: pergunta antes; cancelar não baixa, e o arquivo vai com os valores', async ({
  page,
}) => {
  await page
    .context()
    .addCookies([{ name: 'finah-hide-values', value: '1', url: e2eEnv.baseURL, sameSite: 'Lax' }]);
  await open(page, `/lancamentos?q=${encodeURIComponent(`Painel ${TAG}`)}`);
  const files = countDownloads(page);
  const dialog = page.getByRole('alertdialog', { name: 'Baixar CSV' });

  await entriesButton(page).click();
  await expect(dialog).toHaveAccessibleDescription(
    'Os valores estão ocultos na tela, mas o arquivo vai com todos os valores. Baixar mesmo assim?',
  );
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toBeHidden();
  await expect(entriesButton(page)).toBeFocused();
  expect(files).toEqual([]);

  await entriesButton(page).click();
  const file = await save(page, () => dialog.getByRole('button', { name: 'Baixar' }).click());
  expect(
    (await contents(file))
      .slice(1)
      .map((r) => r.at(-1))
      .sort(),
  ).toEqual(['-12,34', '-56,78']);
  expect(files).toHaveLength(1);
});

test('falha ou sessão vencida: diz o que houve, sem arquivo; tentar de novo funciona', async ({ page }) => {
  await open(page, `/lancamentos?q=${encodeURIComponent(`Painel ${TAG}`)}`);
  const files = countDownloads(page);
  const error = page.getByText('Não foi possível gerar o arquivo. Tente de novo.');

  await page.route('**/api/exportar/**', (route) => route.fulfill({ status: 500, body: '{"ok":false}' }));
  await entriesButton(page).click();
  await expect(error).toBeVisible();
  expect(files).toEqual([]);
  await page.unroute('**/api/exportar/**');
  await save(page, () => entriesButton(page).click());
  await expect(error).toBeHidden();

  await page.context().clearCookies({ name: 'authjs.session-token' });
  const [response] = await Promise.all([
    page.waitForResponse('**/api/exportar/lancamentos**'),
    entriesButton(page).click(),
  ]);
  expect(response.status()).toBe(401);
  await expect(error).toBeVisible();
  expect(files).toHaveLength(1);
});
