/**
 * Tour guiado (EDU-163) no celular. Cinco paradas na barra inferior; Próximo/Concluir, Voltar a partir da 2ª, Pular
 * tour até a 4ª, Esc pula; tocar fora não faz nada. Com o usuário do seed (já viu) o tour só abre por Ajustes, "Ver o
 * tour de novo", que não grava nada. O início automático e o "visto" (EDU-162) usam a Família nova da EDU-106.
 */
import { expect, type Page, test } from '@playwright/test';
import { e2eEnv } from './env';
import { waitHydrated } from './forms';
import { login } from './login';
import { createNewHouseholdTourPending, dropNewHousehold, newPerson } from './primeiro-passo-seed';

async function openTour(page: Page) {
  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Ver o tour de novo' }).click();
  await page.waitForURL((url) => url.pathname === '/');
  const card = page.getByTestId('tour-card');
  await expect(card.getByRole('heading', { name: 'Saldo e mês' })).toBeVisible();
  return card;
}

test.describe('usuário que já viu', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, e2eEnv.users.eduardo);
  });

  test('o Início não abre o tour sozinho', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('balance-main')).toBeVisible();
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
  });

  test('completo: cinco paradas, contador, Voltar, e Concluir fecha sem aviso', async ({ page }) => {
    const card = await openTour(page);
    await expect(card).toContainText('1 de 5');
    await expect(card.getByRole('button', { name: 'Voltar' })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Próximo' })).toBeFocused();

    // tocar fora não pula nem fecha
    await page.mouse.click(5, 5);
    await expect(card.getByRole('heading', { name: 'Saldo e mês' })).toBeVisible();

    const titles = ['Novo lançamento', 'Lançamentos', 'Relatórios', 'Mais'];
    for (const [i, title] of titles.entries()) {
      await card.getByRole('button', { name: 'Próximo' }).click();
      await expect(card.getByRole('heading', { name: title })).toBeVisible();
      await expect(card).toContainText(`${i + 2} de 5`);
    }
    // última parada: sem "Pular tour" (Concluir faz o mesmo) e sem número no texto
    await expect(card.getByRole('button', { name: 'Pular tour' })).toHaveCount(0);
    await expect(card.getByText('Em Ajustes você vê este tour de novo.')).toBeVisible();

    await card.getByRole('button', { name: 'Voltar' }).click();
    await expect(card.getByRole('heading', { name: 'Relatórios' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Pular tour' })).toBeVisible();
    await card.getByRole('button', { name: 'Próximo' }).click();
    await card.getByRole('button', { name: 'Concluir' }).click();

    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('tour-frame')).toHaveCount(0);
    await expect(page.getByText('Para ver de novo: Ajustes, Ver o tour de novo.')).toHaveCount(0);
  });

  test('a moldura acompanha o alvo: na parada Lançamentos fica em volta do botão da barra', async ({
    page,
  }) => {
    const card = await openTour(page);
    await card.getByRole('button', { name: 'Próximo' }).click();
    await card.getByRole('button', { name: 'Próximo' }).click();
    await expect(card.getByRole('heading', { name: 'Lançamentos' })).toBeVisible();
    const target = (await page.locator('[data-nav-form="bar"] [data-tour="lancamentos"]').boundingBox())!;
    const frame = page.getByTestId('tour-frame');
    await expect(async () => {
      const box = (await frame.boundingBox())!;
      expect(box.x).toBeLessThanOrEqual(target.x);
      expect(box.x + box.width).toBeGreaterThanOrEqual(target.x + target.width);
    }).toPass();
    // o cartão fica acima da barra
    const cardBox = (await card.boundingBox())!;
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(target.y);
  });

  test('Pular tour fecha e mostra o aviso de como rever', async ({ page }) => {
    const card = await openTour(page);
    await card.getByRole('button', { name: 'Próximo' }).click();
    await card.getByRole('button', { name: 'Pular tour' }).click();
    await expect(card).toHaveCount(0);
    await expect(
      page.getByRole('status').filter({ hasText: 'Para ver de novo: Ajustes, Ver o tour de novo.' }),
    ).toBeVisible();
  });

  test('Esc pula, como Pular tour', async ({ page }) => {
    const card = await openTour(page);
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(page.getByText('Para ver de novo: Ajustes, Ver o tour de novo.')).toBeVisible();
  });

  test('tela baixa (375x560): a parada 1 destaca só o topo do saldo e o cartão cabe acima da barra', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 560 });
    const card = await openTour(page);
    await expect(page.getByTestId('tour-frame')).toHaveAttribute('data-compact', '');
    const navTop = (await page.locator('[data-nav-form="bar"]').boundingBox())!.y;
    await expect(async () => {
      const box = (await card.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(navTop);
    }).toPass();
    await expect(card.getByRole('button', { name: 'Próximo' })).toBeInViewport({ ratio: 1 });
  });
});

test.describe('pessoa nova', () => {
  test.beforeAll(() => createNewHouseholdTourPending());
  test.afterAll(dropNewHousehold);

  test('depois do "Vamos começar" o tour abre sozinho, esconde Primeiros passos e não volta', async ({
    page,
  }) => {
    await login(page, newPerson, { heading: 'Vamos começar' });
    // "Vamos começar" vem antes do tour
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
    await waitHydrated(page.getByLabel('Saldo na conta'));
    await page.getByLabel('Saldo na conta').pressSequentially('000');
    await page.getByRole('button', { name: 'Salvar saldo' }).click();

    const card = page.getByTestId('tour-card');
    await expect(card.getByRole('heading', { name: 'Saldo e mês' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeHidden();
    await card.getByRole('button', { name: 'Pular tour' }).click();
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeVisible();

    // pular conta como visto: ao voltar ao Início, não abre de novo
    await page.reload();
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeVisible();
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
  });
});
