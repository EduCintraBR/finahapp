/**
 * Família com o banco atrasado (`households.schema_version` diferente da imagem, ou nula) só vê "Em manutenção" e o
 * Sair (EDU-128). A versão é trocada direto no central do E2E e volta no fim de cada teste.
 */
import { expect, type Page, test } from '@playwright/test';
import { createCentralDb } from '../../src/db/central-client';
import { households } from '../../src/db/central-schema';
import { EXPECTED_SCHEMA_VERSION } from '../../src/db/schema-version';
import { E2E_DB, e2eEnv } from './env';
import { login } from './login';

async function setSchemaVersion(schemaVersion: string | null) {
  const { db, client } = createCentralDb(e2eEnv.centralDatabaseUrl, { max: 1 });
  try {
    await db.update(households).set({ schemaVersion });
  } finally {
    await client.end();
  }
}

test.afterEach(() => setSchemaVersion(EXPECTED_SCHEMA_VERSION));

const notice = (page: Page) => page.getByTestId('maintenance-state');

async function expectOnlyNotice(page: Page) {
  await expect(notice(page).getByRole('heading', { name: 'Em manutenção' })).toBeVisible();
  await expect(notice(page).getByRole('button', { name: 'Sair' })).toBeVisible();
  await expect(page.getByTestId('error-state')).toHaveCount(0);
}

test('Família atrasada ou sem versão: só o aviso em qualquer tela, sem detalhe interno, e o Sair funciona', async ({
  page,
}) => {
  const old = '0000_versao_antiga';
  await login(page, e2eEnv.users.eduardo);
  for (const version of [null, old]) {
    await setSchemaVersion(version);
    for (const path of ['/', '/ajustes', '/lancamentos']) {
      await page.goto(path);
      await expectOnlyNotice(page);
      await expect(page.getByRole('navigation')).toHaveCount(0);
      const html = await page.content();
      for (const secret of [old, EXPECTED_SCHEMA_VERSION, E2E_DB]) expect(html).not.toContain(secret);
    }
  }
  await notice(page).getByRole('button', { name: 'Sair' }).click();
  await expect(page).toHaveURL(/\/login/);
});

test('Família que fica atrasada com o app aberto vê o aviso ao ir para Ajustes; atualizada, volta ao normal', async ({
  page,
}) => {
  await login(page, e2eEnv.users.eduardo);
  await setSchemaVersion(null);
  await page
    .getByRole('link', { name: /ajustes$/ })
    .first()
    .click();
  await expectOnlyNotice(page);
  await expect(page.getByText('Conta principal')).toHaveCount(0);

  await setSchemaVersion(EXPECTED_SCHEMA_VERSION);
  await page.goto('/ajustes');
  await expect(page.getByRole('heading', { name: 'Ajustes', exact: true })).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});
