/**
 * Cadastro por convite (EDU-104) em 375px: o token fica no `#` e só sai no corpo do POST, abrir a página não usa o
 * convite, e todo convite que não serve dá a mesma mensagem. Dados fictícios, no central do E2E.
 */
import { expect, type Page, type Request, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { createCentralDb } from '../../src/db/central-client';
import { accounts, invites } from '../../src/db/central-schema';
import { newInviteToken } from '../../src/server/titular-invites';
import { e2eEnv } from './env';
import { expectAlvo } from './alvo';
import { login } from './login';

const HOUR = 3_600_000;
const PASSWORD = 'quatro tijolos azuis';
const REFUSED =
  'Não foi possível usar este convite. Confira o link, o e-mail informado ou fale com quem enviou o convite.';

const { db, client } = createCentralDb(e2eEnv.centralDatabaseUrl, { max: 1 });
test.afterAll(() => client.end());

async function newInvite(values: Partial<typeof invites.$inferInsert> = {}) {
  const { token, tokenHash } = newInviteToken();
  const [row] = await db
    .insert(invites)
    .values({ tokenHash, kind: 'titular', expiresAt: new Date(Date.now() + HOUR), ...values })
    .returning({ id: invites.id });
  const usedAt = async () =>
    (await db.select({ usedAt: invites.usedAt }).from(invites).where(eq(invites.id, row!.id)))[0]!.usedAt;
  return { token, usedAt };
}
const countAccounts = (email: string) => db.$count(accounts, eq(accounts.email, email));

const form = (page: Page) => page.locator('form').filter({ has: page.locator('#passwordRepeat') });
const tokenField = (page: Page) => page.getByLabel('Código ou link do convite');
const submit = (page: Page) => page.getByRole('button', { name: 'Criar conta e continuar' });
/** A faixa acima do botão; o anunciador de rotas do Next também é `role="alert"`. */
const banner = (page: Page) => form(page).getByRole('alert');

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(form(page)).toHaveAttribute('data-hydrated', 'true');
}

async function fill(page: Page, email: string) {
  await page.getByLabel('Seu nome').fill('Pessoa Fictícia');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Repita a senha').fill(PASSWORD);
}

test('com o link: abrir e recarregar não usa o convite; criar a conta usa uma vez, com o token só no corpo', async ({
  page,
}) => {
  const email = 'convite-link@e2e.test';
  const { token, usedAt } = await newInvite();
  const requests: Request[] = [];
  page.on('request', (r) => requests.push(r));

  const response = await page.goto(`/convite#${token}`);
  expect(response!.headers()['referrer-policy']).toBe('no-referrer');
  await page.reload();
  await expect(page.getByText('Convite recebido pelo link.')).toBeVisible();
  await expect(tokenField(page)).toHaveCount(0);
  expect(await page.content()).not.toContain(token);
  expect(await usedAt()).toBeNull();

  await fill(page, email);
  await submit(page).dblclick();
  await expect(page).toHaveURL('/verificacao');
  await expect(page.getByTestId('totp-secret')).toBeVisible();
  expect(await usedAt()).not.toBeNull();
  expect(await countAccounts(email)).toBe(1);

  const posts = requests.filter((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/convite');
  expect(posts).toHaveLength(1);
  expect(posts[0]!.postData()).toContain(token);
  for (const r of requests) {
    const headers = await r.allHeaders();
    // o Playwright devolve o endereço com o `#`, que o navegador não manda na rede
    expect(r.url().split('#')[0], 'endereço').not.toContain(token);
    expect(JSON.stringify(headers), `cabeçalhos de ${r.method()}`).not.toContain(token);
    if (new URL(r.url()).pathname !== '/convite') continue;
    expect(headers.referer).toBeUndefined();
  }
});

test('convite recusado pelo link: mesma mensagem em todos os casos, campo reaberto vazio e com foco, tela no topo', async ({
  page,
}) => {
  const past = new Date(Date.now() - HOUR);
  const links = {
    errado: newInviteToken().token,
    vencido: (await newInvite({ expiresAt: past })).token,
    revogado: (await newInvite({ revokedAt: new Date() })).token,
    'e-mail já cadastrado': (await newInvite()).token,
  };
  for (const [label, token] of Object.entries(links)) {
    await test.step(label, async () => {
      const email = label.startsWith('e-mail') ? e2eEnv.users.rodrigo.email : 'convite-recusado@e2e.test';
      await page.goto('about:blank'); // trocar só o `#` não recarregaria a página
      await open(page, `/convite#${token}`);
      await fill(page, email);
      await submit(page).click();

      await expect(banner(page)).toHaveText(REFUSED);
      await expect(tokenField(page)).toBeFocused();
      await expect(tokenField(page)).toHaveValue('');
      await expect(tokenField(page)).toHaveAccessibleDescription(REFUSED);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
      await expect(page.getByLabel('E-mail')).toHaveValue(email);
      await expect(page.getByLabel('Senha', { exact: true })).toHaveValue(PASSWORD);
      await expect(page.getByRole('link', { name: 'Entrar para continuar.' })).toBeVisible();
    });
  }
  expect(await countAccounts('convite-recusado@e2e.test')).toBe(0);
});

test('em 1440px: convite recusado mantém a faixa acima do botão e não repete a mensagem sob o campo', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, `/convite#${newInviteToken().token}`);
  await fill(page, 'convite-recusado-1440@e2e.test');
  await submit(page).click();

  await expect(banner(page)).toHaveText(REFUSED);
  await expect(page.getByText(REFUSED)).toHaveCount(1);
  await expect(tokenField(page)).toBeVisible();
  await expect(tokenField(page)).toHaveValue('');
  await expect(tokenField(page)).not.toHaveAttribute('aria-invalid', 'true');
  await expect(tokenField(page)).toHaveAccessibleDescription(
    'Cole o link completo que você recebeu ou só o código.',
  );
  await expect(page.getByRole('link', { name: 'Entrar para continuar.' })).toBeVisible();
});

test('código colado: `?token=` não vale, os erros saem juntos no campo e o recusado continua para conferir', async ({
  page,
}) => {
  const email = 'convite-colado@e2e.test';
  const { token, usedAt } = await newInvite();
  await open(page, `/convite?token=${token}`);
  await expect(tokenField(page)).toHaveValue('');

  await page.getByLabel('E-mail').fill('nome@exemplo');
  await page.getByLabel('Senha', { exact: true }).fill('curta');
  await submit(page).click();
  await expect(tokenField(page)).toHaveAccessibleDescription('Cole o link ou o código do convite.');
  await expect(tokenField(page)).toBeFocused();
  await expect(page.getByLabel('Seu nome')).toHaveAccessibleDescription('Informe o seu nome.');
  await expect(page.getByLabel('E-mail')).toHaveAccessibleDescription('Informe um e-mail válido.');
  await expect(page.getByLabel('Senha', { exact: true })).toHaveAccessibleDescription(
    'A senha precisa de pelo menos 12 caracteres.',
  );
  await expect(page.getByLabel('Repita a senha')).toHaveAccessibleDescription(
    'As duas senhas não são iguais.',
  );

  await fill(page, email);
  const wrong = newInviteToken().token;
  await tokenField(page).fill(wrong);
  await submit(page).click();
  await expect(banner(page)).toHaveText(REFUSED);
  await expect(tokenField(page)).toHaveValue(wrong);
  expect(await usedAt()).toBeNull();

  await tokenField(page).fill(`  ${e2eEnv.baseURL}/convite#${token} `);
  await submit(page).click();
  await expect(page).toHaveURL('/verificacao');
  expect(await countAccounts(email)).toBe(1);
});

test('"Usar outro" troca a caixa pelo campo; sem rede, o que foi digitado fica', async ({ page }) => {
  const { token, usedAt } = await newInvite();
  await open(page, `/convite#${token}`);
  await fill(page, 'convite-sem-rede@e2e.test');
  await page.getByRole('button', { name: 'Usar outro' }).click();
  await expect(tokenField(page)).toBeFocused();
  await tokenField(page).fill(newInviteToken().token);
  await submit(page).click();
  await expect(banner(page)).toHaveText(REFUSED);
  // o link trocado não volta sozinho depois da recusa
  await expect(page.getByText('Convite recebido pelo link.')).toHaveCount(0);

  await page.route('**/convite', (route) => route.abort());
  await submit(page).click();
  await expect(banner(page)).toHaveText(
    'Não foi possível criar a conta agora. Confira a internet e tente de novo.',
  );
  await expect(page.getByLabel('Seu nome')).toHaveValue('Pessoa Fictícia');
  expect(await usedAt()).toBeNull();
});

test('375px: sem rolagem lateral, nem com texto a 200%, e alvos de 44px', async ({ page }) => {
  await open(page, `/convite#${newInviteToken().token}`);
  const targets = [
    page.getByRole('button', { name: 'Usar outro' }),
    page.getByRole('button', { name: 'Mostrar senha' }).first(),
    submit(page),
    page.getByRole('link', { name: 'Entrar' }),
    page.getByRole('link', { name: 'Política de privacidade' }),
  ];
  for (const target of targets) {
    const box = (await target.boundingBox())!;
    expectAlvo(Math.min(box.width, box.height), await target.innerText(), { soft: true });
  }
  const overflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await overflow()).toBe(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  expect(await overflow()).toBe(0);
});

test('com sessão aberta: avisa, não usa o convite e só sai quando a pessoa pede', async ({ page }) => {
  const { token, usedAt } = await newInvite();
  await login(page, e2eEnv.users.rodrigo);
  const tickets = [
    { name: 'finah-verify', path: '/verificacao' },
    { name: 'finah-prepare', path: '/api/preparo' },
  ];
  await page.context().addCookies(
    tickets.map((ticket) => ({
      ...ticket,
      domain: new URL(e2eEnv.baseURL).hostname,
      value: 'ficticio',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict' as const,
    })),
  );
  const remaining = async () =>
    (await page.context().cookies()).filter((cookie) =>
      tickets.some((ticket) => ticket.name === cookie.name),
    );
  await page.goto(`/convite#${token}`);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Você já está conectado' })).toBeVisible();
  await expect(form(page)).toHaveCount(0);
  expect(await usedAt()).toBeNull();

  expect(await remaining()).toHaveLength(2);
  await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/convite'),
    page.getByRole('button', { name: 'Sair desta conta' }).click(),
  ]);
  await expect(page).toHaveURL('/login');
  expect(await remaining()).toHaveLength(0);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
});

test.describe('sem JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('mostra o aviso e não dá para enviar', async ({ page }) => {
    await page.goto('/convite');
    const notice = page.locator('noscript p'); // o `getByText` não procura dentro de <noscript>
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText('Ative o JavaScript neste navegador para usar o convite com segurança.');
    await expect(submit(page)).toBeDisabled();
  });
});
