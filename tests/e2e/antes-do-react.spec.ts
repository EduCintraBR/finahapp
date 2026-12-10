/**
 * Formulário com `<form action>` enviado antes de o React assumir a página (375px). Sem o React, o navegador já envia o
 * formulário para a Server Action, mas a máscara de centavos do campo de valor ainda não roda: o campo fica somente
 * leitura até lá, e o envio leva o valor salvo, nunca o que foi digitado sem a máscara. Dados fictícios do `finah_e2e`;
 * salva o mesmo saldo inicial que já estava, então não muda as specs seguintes.
 */
import { expect, test, type Request } from '@playwright/test';
import { e2eEnv } from './env';
import { typeInto, waitHydrated, withoutReact } from './forms';
import { login } from './login';

test('saldo inicial: digitar e salvar antes de o React assumir a página mantém o valor salvo', async ({
  page,
}) => {
  await login(page, e2eEnv.users.eduardo);
  await page.goto('/ajustes');
  const field = page.getByLabel('Saldo inicial');
  await waitHydrated(field);
  const saved = await field.inputValue();
  expect(saved).toMatch(/^-?[\d.]+,\d{2}$/);

  const posts: string[] = [];
  const onRequest = (request: Request) => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname);
  };
  page.on('request', onRequest);
  try {
    await withoutReact(page, async () => {
      await page.goto('/ajustes', { waitUntil: 'commit' });
      await expect(field).toBeVisible();
      await expect(field).not.toHaveAttribute('data-hydrated', 'true');
      await expect(field).toHaveAttribute('readonly', '');
      await typeInto(field, '9990');
      await expect(field).toHaveValue(saved);

      const sent = page.waitForResponse((r) => r.request().method() === 'POST');
      await page.getByRole('button', { name: 'Salvar saldo inicial' }).click();
      expect((await sent).ok()).toBe(true);
    });
  } finally {
    page.off('request', onRequest);
  }
  // o navegador enviou de fato, sem o React: a Server Action recebeu o valor salvo
  expect(posts).toEqual(['/ajustes']);

  await page.goto('/ajustes');
  await waitHydrated(field);
  await expect(field).not.toHaveAttribute('readonly');
  await expect(field).toHaveValue(saved);
});
