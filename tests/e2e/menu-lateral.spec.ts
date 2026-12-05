/**
 * Menu lateral (D96) no celular: o botão de recolher a sidebar só existe a partir de 1280px, onde há sidebar. O
 * recolher/expandir e o trilho do iPad são cobertos pelos smokes @dispositivos (tests/e2e/dispositivos/).
 * Só navega: não cria nem altera dados.
 */
import { expect, test } from '@playwright/test';
import { e2eEnv } from './env';
import { login } from './login';

test('celular: sem botão de recolher o menu; a navegação é a barra inferior', async ({ page }) => {
  await login(page, e2eEnv.users.eduardo);
  await expect(page.getByRole('button', { name: /(Recolher|Expandir) menu/ })).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: 'Navegação principal' });
  const box = (await nav.boundingBox())!;
  expect(box.y + box.height).toBeCloseTo(812, 0);
  expect(box.width).toBe(375);
});
