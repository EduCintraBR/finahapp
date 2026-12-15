/**
 * EDU-107 — o app com duas pessoas, com uma só e com alguém que saiu da Família.
 * Com 1 pessoa, nada de "Casal" nem de escolher pessoa; quem saiu só aparece onde o dado aponta para ele, com o nome
 * inteiro. A situação volta ao que era no fim (as outras specs não mudam).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { e2eEnv } from './env';
import { waitHydrated } from './forms';
import { login } from './login';
import {
  createLeftPerson,
  entryPerson,
  LEFT_NAME,
  type LeftSeed,
  removeLeftPerson,
  secondPersonSince,
  setSecondPerson,
  templatePeople,
} from './pessoas-seed';

const { eduardo, viviane } = e2eEnv.users;
const LEFT = `${LEFT_NAME} (saiu da Família)`;

let before: Date | null;

test.beforeAll(async () => {
  before = await secondPersonSince();
});

test.afterAll(async () => {
  await setSecondPerson(before);
});

const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );

/** Abre um painel pelo botão; repete o toque até a página hidratar. */
async function openDialog(page: Page, button: string, title = button): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: title });
  await expect(async () => {
    if (!(await dialog.isVisible()))
      await page.getByRole('button', { name: button, exact: true }).click({ timeout: 2_000 });
    await expect(dialog).toBeVisible({ timeout: 1_000 });
  }).toPass();
  return dialog;
}

const optionsOf = (group: Locator) => group.getByRole('link').allInnerTexts();

async function expectCouple(page: Page) {
  await page.goto('/lancamentos/novo');
  await expect(page.getByLabel('De quem é').locator('option')).toHaveText([
    'Casal',
    eduardo.name,
    viviane.name,
  ]);
  await page.goto('/lancamentos');
  const filters = await openDialog(page, 'Mais filtros');
  expect(await optionsOf(filters.getByRole('region', { name: 'De quem é' }))).toEqual([
    'De qualquer um',
    'Do casal',
    `De ${eduardo.name}`,
    `De ${viviane.name}`,
  ]);
  await expect(filters.getByRole('region', { name: 'Quem lançou' })).toBeVisible();
}

async function expectSolo(page: Page) {
  for (const path of ['/lancamentos/novo', '/fixos/novo']) {
    await page.goto(path);
    await expect(page.getByLabel('Descrição', { exact: true })).toBeVisible();
    await expect(page.getByText('De quem é')).toHaveCount(0);
    await expect(page.getByText('Casal', { exact: true })).toHaveCount(0);
    await noSideScroll(page);
  }
  // favorito antigo: sem botão que mostre o filtro, ele não vale
  await page.goto('/lancamentos?dequem=casal');
  const filters = await openDialog(page, 'Mais filtros');
  await expect(filters.getByRole('region', { name: 'Meio' })).toBeVisible();
  await expect(filters.getByRole('region', { name: 'De quem é' })).toHaveCount(0);
  await expect(filters.getByRole('region', { name: 'Quem lançou' })).toHaveCount(0);

  await page.goto('/relatorios');
  const reports = await openDialog(page, 'Filtros', 'Filtrar relatórios');
  await expect(reports.getByLabel('Cartão', { exact: true })).toBeVisible();
  await expect(reports.getByLabel('De quem é')).toHaveCount(0);
  await expect(reports.getByLabel('Quem lançou')).toHaveCount(0);
}

test('de 2 para 1 e de volta para 2: "Casal" e os campos de pessoa somem e voltam', async ({ page }) => {
  await setSecondPerson(new Date());
  await login(page, eduardo);
  await expectCouple(page);
  // quem ainda não confirmou a entrada não conta como pessoa
  await setSecondPerson(null);
  await expectSolo(page);
  await setSecondPerson(new Date());
  await expectCouple(page);
});

test.describe('com alguém que saiu da Família', () => {
  let left: LeftSeed;

  test.beforeEach(async ({ page }) => {
    await removeLeftPerson();
    left = await createLeftPerson();
    await setSecondPerson(null);
    await login(page, eduardo);
  });

  test.afterEach(async () => {
    await removeLeftPerson();
  });

  test('o nome inteiro aparece na lista, sem corte, do celular ao computador', async ({ page }) => {
    for (const second of [null, new Date()]) {
      await setSecondPerson(second);
      for (const [width, height] of [
        [375, 812],
        [820, 1180],
        [1180, 820],
        [1440, 900],
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.goto('/lancamentos');
        const row = page.locator(`main a[data-entry-id="${left.entryId}"]`);
        await expect(row).toBeVisible();
        // textos visíveis com o nome: nenhum com reticências nem mais largo que a própria caixa
        const names = await row.evaluate(
          (el, name) =>
            [...el.querySelectorAll<HTMLElement>('span')]
              .filter((s) => s.getClientRects().length > 0)
              .filter(
                (s) =>
                  [...s.childNodes].some((n) => n.nodeType === Node.TEXT_NODE) && s.innerText.includes(name),
              )
              .map((s) => ({
                ellipsis: getComputedStyle(s).textOverflow === 'ellipsis',
                cut: s.clientWidth > 0 && s.scrollWidth > s.clientWidth,
              })),
          LEFT,
        );
        const where = `${width}px, ${second ? 'duas pessoas' : 'uma pessoa'}`;
        expect(names.length, where).toBeGreaterThan(0);
        expect(names, where).toEqual(names.map(() => ({ ellipsis: false, cut: false })));
        await noSideScroll(page);
      }
    }
  });

  test('em "Mais filtros", o nome de quem saiu quebra linha e aparece inteiro', async ({ page }) => {
    await page.goto('/lancamentos');
    const filters = await openDialog(page, 'Mais filtros');
    for (const name of [`De ${LEFT}`, `Lançado por ${LEFT}`]) {
      const option = filters.getByRole('link', { name, exact: true });
      // a opção cabe no painel (a lista rola para baixo e cortaria o que passa da direita) e o texto cabe na opção
      const fit = await option.evaluate((el) => {
        const list = el.closest('section')!;
        return {
          right: el.getBoundingClientRect().right <= list.getBoundingClientRect().right + 1,
          text: el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 8, // 8: alvo de toque
        };
      });
      expect(fit, name).toEqual({ right: true, text: true });
    }
  });

  test('com 1 pessoa, o filtro só oferece quem saiu; editar mantém o "de quem é"', async ({ page }) => {
    await page.goto('/lancamentos');
    const filters = await openDialog(page, 'Mais filtros');
    expect(await optionsOf(filters.getByRole('region', { name: 'De quem é' }))).toEqual([
      'De qualquer um',
      `De ${LEFT}`,
    ]);
    expect(await optionsOf(filters.getByRole('region', { name: 'Quem lançou' }))).toEqual([
      'Qualquer um',
      `Lançado por ${LEFT}`,
    ]);
    await filters.getByRole('link', { name: `De ${LEFT}`, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`dequem=${left.personId}`));
    await expect(page.locator(`main a[data-entry-id="${left.entryId}"]`)).toBeVisible();

    await page.goto(`/lancamentos/${left.entryId}`);
    await expect(page.getByRole('definition').filter({ hasText: LEFT })).toBeVisible();
    const edit = await openDialog(page, 'Editar', 'Editar lançamento');
    await waitHydrated(edit.getByLabel('Valor', { exact: true }));
    await expect(edit.getByText(LEFT)).toBeVisible(); // texto, não campo
    await expect(edit.getByRole('combobox', { name: 'De quem é' })).toHaveCount(0);
    await edit.getByLabel('Descrição', { exact: true }).fill('Pessoas conta editada');
    await edit.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(edit).toBeHidden();
    expect(await entryPerson(left.entryId)).toEqual({
      description: 'Pessoas conta editada',
      beneficiaryId: left.personId,
    });
  });

  test('"Tirar o nome" do fixo: a frase fica na tela e a mudança seguinte é aceita', async ({ page }) => {
    await page.goto(`/fixos/${left.templateId}`);
    await expect(page.getByText(`De ${LEFT}. As próximas contas ainda saem com esse nome.`)).toBeVisible();
    await page.getByRole('button', { name: 'Tirar o nome' }).click();
    await expect(page.getByText('Pronto. As próximas contas saem sem pessoa.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tirar o nome' })).toHaveCount(0);
    expect(await templatePeople()).toEqual([null]);

    // o formulário de mudança não guarda mais o nome de quem saiu
    const edit = await openDialog(page, 'Editar', 'Alterar a partir de um mês');
    await waitHydrated(edit.getByLabel('Valor', { exact: true }));
    await expect(edit.getByText(LEFT)).toHaveCount(0);
    await edit.getByRole('button', { name: 'Aplicar mudança' }).click();
    await expect(edit).toBeHidden();
    expect((await templatePeople()).every((id) => id === null)).toBe(true);

    await page.goto('/fixos');
    await expect(page.getByText('Pessoas fixo').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tirar o nome' })).toHaveCount(0);
  });
});
