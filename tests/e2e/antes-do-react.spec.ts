/**
 * Formulário com `<form action>` enviado antes de o React assumir a página (375px). Sem o React, o navegador já envia o
 * formulário para a Server Action, mas a máscara de centavos do campo de valor ainda não roda: o campo fica somente
 * leitura até lá, e o envio leva o valor salvo, nunca o que foi digitado sem a máscara. Dados fictícios do `finah_e2e`;
 * salva o mesmo saldo inicial que já estava, então não muda as specs seguintes.
 */
import { expect, test, type Request } from '@playwright/test';
import { e2eEnv } from './env';
import { typeInto, waitHydrated, withoutReact } from './forms';
import { login, loginForm } from './login';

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

test('login: digitar e enviar antes de o React assumir a página não envia nada e não perde o que vem depois', async ({
  page,
}) => {
  // dados fictícios, que nunca chegam a entrar: só provam que nada vai para o endereço da página
  const email = 'ninguem@exemplo.test';
  const password = 'senha-ficticia-123';
  const form = loginForm(page);
  const emailField = page.getByLabel('Email');
  const passwordField = page.getByLabel('Senha');
  const button = page.getByRole('button', { name: 'Continuar' });

  const sent: string[] = [];
  const onRequest = (request: Request) => {
    const url = new URL(request.url());
    if (request.method() === 'POST' || url.searchParams.has('email') || url.searchParams.has('password'))
      sent.push(`${request.method()} ${url.pathname}${url.search}`);
  };
  page.on('request', onRequest);
  try {
    await withoutReact(page, async (release) => {
      await page.goto('/login', { waitUntil: 'commit' });
      await expect(emailField).toBeVisible();
      await expect(form).not.toHaveAttribute('data-hydrated', 'true');
      await expect(emailField).toHaveAttribute('readonly', '');
      await expect(passwordField).toHaveAttribute('readonly', '');
      await expect(button).toBeDisabled();

      await typeInto(emailField, email);
      await typeInto(passwordField, password);
      await expect(emailField).toHaveValue('');
      await expect(passwordField).toHaveValue('');
      // tenta enviar pelo Enter e pelo toque no botão travado
      await page.keyboard.press('Enter');
      await button.tap({ force: true });

      release();
      await expect(form).toHaveAttribute('data-hydrated', 'true');
    });
  } finally {
    page.off('request', onRequest);
  }

  expect(sent).toEqual([]);
  const url = new URL(page.url());
  expect(url.pathname).toBe('/login');
  expect(url.searchParams.has('email')).toBe(false);
  expect(url.searchParams.has('password')).toBe(false);
  expect(page.url()).not.toContain(encodeURIComponent(email));
  expect(page.url()).not.toContain(password);

  // com o React no comando, o que se digita fica
  await expect(emailField).not.toHaveAttribute('readonly');
  await expect(passwordField).not.toHaveAttribute('readonly');
  await expect(button).toBeEnabled();
  await emailField.pressSequentially(email);
  await passwordField.pressSequentially(password);
  await expect(emailField).toHaveValue(email);
  await expect(passwordField).toHaveValue(password);
});
