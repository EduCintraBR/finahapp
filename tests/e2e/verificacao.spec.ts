import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { and, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { createDb } from '../../src/db/client';
import { bankAccounts, users } from '../../src/db/schema';
import { today } from '../../src/domain/dates';
import { CENTRAL_LOGIN_PASSWORD_MARKER } from '../../src/server/auth/password';
import { createCentralDb } from '../../src/db/central-client';
import {
  accountAudit,
  accounts,
  households,
  invites,
  memberships,
  provisionRetries,
} from '../../src/db/central-schema';
import { newInviteToken } from '../../src/server/titular-invites';
import { totpCode, totpStep } from '../../src/server/auth/totp';
import { e2eEnv, E2E_SCHEMA_VERSION } from './env';
import { fillPassword } from './login';

const { db, client } = createCentralDb(e2eEnv.centralDatabaseUrl, { max: 1 });
test.afterAll(() => client.end());

// O `next dev` compila cada rota no primeiro acesso, e numa máquina carregada isso leva vários segundos.
// Aquece as rotas do cadastro aqui, com prazo próprio, para a compilação não cair no tempo medido dos testes.
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await browser.newPage();
  const url = (path: string) => new URL(path, e2eEnv.baseURL).href;
  await page.goto(url('/convite'), { timeout: 60_000 });
  // Sem tíquete: /verificacao passa por /preparando (GET /api/preparo) e termina no /login.
  await page.goto(url('/verificacao'), { timeout: 60_000 });
  await page.waitForURL(url('/login'), { timeout: 60_000 });
  // Sem Origin, o POST para antes da cota e do banco: só compila a rota.
  const res = await page.request.post(url('/api/preparo'), { timeout: 60_000 });
  expect(res.status()).toBe(403);
  await page.close();
});

const password = 'cinco livros verdes';
const code = (page: Page) => page.getByLabel('Código de 6 dígitos', { exact: true });
const codes = (page: Page) => page.getByTestId('recovery-codes').locator('li');

async function signup(page: Page, name: string) {
  // Com --repeat-each, cada repetição cria a própria conta no mesmo banco.
  const repeat = test.info().repeatEachIndex;
  const email = 'verificacao-' + name + (repeat ? '-' + repeat : '') + '@e2e.test';
  const { token, tokenHash } = newInviteToken();
  await db.insert(invites).values({ tokenHash, kind: 'titular', expiresAt: new Date(Date.now() + 3600000) });
  await page.goto('/convite#' + token);
  await expect(page.getByText('Convite recebido pelo link.')).toBeVisible();
  await page.getByLabel('Seu nome').fill('Pessoa de Teste');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByLabel('Repita a senha').fill(password);
  await page.getByRole('button', { name: 'Criar conta e continuar' }).click();
  await expect(page).toHaveURL('/verificacao');
  await expect(code(page)).toBeEditable();
  const [account] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.email, email));
  return { id: account!.id, email, password };
}

async function confirm(page: Page) {
  const key = await page.getByTestId('totp-secret').textContent();
  const digits = totpCode(key!, totpStep(Date.now()));
  await code(page).fill(digits.slice(0, 3) + ' ' + digits.slice(3));
  await code(page).press('Enter');
  await expect(codes(page)).toHaveCount(10);
  await expect(
    page.getByRole('heading', { name: 'Guarde os seus códigos de recuperação', exact: true }),
  ).toBeFocused();
  await expect(page.getByRole('button', { name: 'Sair', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('totp-secret')).toHaveCount(0);
}

async function proceed(page: Page) {
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
}

test('sem tíquete, não antecipa o preparo nem abre o aplicativo', async ({ page }) => {
  await page.goto('/verificacao');
  await expect(page).toHaveURL('/login');
  await page.goto('/preparando');
  await expect(page.getByText('Preparando sua Família')).toHaveCount(0);
  await expect(page).toHaveURL('/login');
});

// Envia o tíquete de teste explicitamente, mesmo fora do caminho do cookie.
// Assim a prova não depende só da filtragem feita pelo navegador.
async function expectPrivateRoutesDenied(page: Page, name: 'finah-verify' | 'finah-prepare') {
  const ticket = (await page.context().cookies()).find((cookie) => cookie.name === name);
  if (!ticket?.value) throw new Error('Faltou o tíquete de teste');
  const options = { headers: { Cookie: name + '=' + ticket.value }, maxRedirects: 0 };
  for (const path of ['/', '/ajustes']) {
    const res = await page.request.get(path, options);
    expect(res.status()).toBe(307);
    const target = new URL(res.headers().location!, e2eEnv.baseURL);
    expect(target.pathname).toBe('/login');
    expect(target.searchParams.get('callbackUrl')).toBe(path);
  }
  for (const path of ['/api/entries', '/api/preparo/x']) {
    const res = await page.request.get(path, options);
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: 'Não autenticado.' });
  }
}

test('C19: nenhum dos dois tíquetes abre páginas ou APIs privadas', async ({ page }) => {
  await signup(page, 'privadas');
  await expectPrivateRoutesDenied(page, 'finah-verify');
  await confirm(page);
  await proceed(page);
  await expect(page.getByText('Preparando sua Família')).toBeVisible();
  await expectPrivateRoutesDenied(page, 'finah-prepare');
});

test('mesma chave ao recarregar, erro com foco e dez códigos até a confirmação de guarda', async ({
  page,
}) => {
  await signup(page, 'guardar');
  const secret = page.getByTestId('totp-secret');
  const key = await secret.textContent();
  const qr = page.getByRole('img', { name: /QR code/ });
  const src = await qr.getAttribute('src');
  await page.reload();
  await expect(code(page)).toBeEditable();
  await expect(secret).toHaveText(key!);
  await expect(qr).toHaveAttribute('src', src!);
  await code(page).fill('123');
  await code(page).press('Enter');
  await expect(code(page)).toHaveAccessibleDescription('Digite os 6 dígitos do aplicativo autenticador.');
  const step = totpStep(Date.now());
  const valid = [-1, 0, 1, 2].map((offset) => totpCode(key!, step + offset));
  const invalid = ['000000', '111111', '222222', '333333', '444444'].find((v) => !valid.includes(v))!;
  await code(page).fill(invalid);
  await code(page).press('Enter');
  await expect(page.getByText(/Código inválido/)).toBeVisible();
  await expect(code(page)).toBeFocused();
  await expect(code(page)).toHaveValue('');
  await expect(secret).toHaveText(key!);
  await confirm(page);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('checkbox')).toBeFocused();
  await expect(page.getByText(/Marque que você guardou/)).toBeVisible();
  await page.context().clearCookies({ name: 'finah-prepare' });
  await expect(codes(page)).toHaveCount(10);
  await proceed(page);
  await expect(page).toHaveURL('/login');
});

test('sair e retomar pelo login mantém prazo e informa a troca da chave', async ({ page }) => {
  const user = await signup(page, 'retomar');
  const deadline = await page.getByText(/^Termine até/).textContent();
  await page.getByRole('button', { name: 'Sair e continuar depois' }).click();
  await expect(page).toHaveURL('/login');
  await expect
    .poll(async () => (await page.context().cookies()).some((c) => c.name === 'finah-verify'))
    .toBe(false);
  await fillPassword(page, user);
  await expect(page.getByText(/Falta só ligar/)).toBeVisible();
  await expect(page.getByText(/apague a entrada antiga/)).toBeVisible();
  await expect(page.getByText(/^Termine até/)).toHaveText(deadline!);
  await page.context().clearCookies({ name: 'finah-verify' });
  await code(page).fill('123456');
  await code(page).press('Enter');
  await expect(page.getByText(/Esta etapa venceu/)).toBeVisible();
  await expect(page.getByTestId('totp-secret')).toHaveCount(0);
});

test('cadastro vencido substitui o formulário', async ({ page }) => {
  const user = await signup(page, 'vencido');
  await db
    .update(invites)
    .set({ usedAt: sql`now()-interval '73 hours'` })
    .where(eq(invites.usedByAccountId, user.id));
  await page.reload();
  await expect(page.getByText(/Este cadastro venceu/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Já tenho um convite novo' })).toHaveAttribute(
    'href',
    '/convite',
  );
  await expect(code(page)).toHaveCount(0);
  // B2: a tela apaga o tíquete vencido ao abrir, sem redirecionar.
  await expect
    .poll(async () => (await page.context().cookies()).some((c) => c.name === 'finah-verify'))
    .toBe(false);
  await expect(page.getByText(/Este cadastro venceu/)).toBeVisible();
});

test('Guardei com códigos trocados em outra aba não grava nada e volta a pedir códigos novos', async ({
  page,
}) => {
  await signup(page, 'trocados');
  await confirm(page);
  const posts: { acao: string; conjunto?: string }[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/preparo') && r.method() === 'POST') posts.push(r.postDataJSON());
  });

  // Outra aba gera códigos novos enquanto esta ainda mostra os da confirmação.
  const other = await page.context().newPage();
  await other.goto('/preparando');
  await other.getByRole('button', { name: 'Gerar novos códigos' }).click();
  await expect(codes(other)).toHaveCount(10);

  await proceed(page);
  await expect(
    page.getByText('Foram gerados códigos novos em outra tela, e os que estavam aqui deixaram de valer.'),
  ).toBeVisible();
  await expect(codes(page)).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Falta guardar os seus códigos de recuperação' }),
  ).toBeFocused();
  await expect(page.getByRole('button', { name: 'Gerar novos códigos' })).not.toHaveAttribute(
    'aria-disabled',
    /.*/,
  );
  expect(posts).toHaveLength(1);
  expect(posts[0]!.acao).toBe('guardei');
  expect(posts[0]!.conjunto).toMatch(/^[A-Za-z0-9_-]{22}$/);

  // Nada foi gravado: o conjunto da outra aba continua valendo.
  await proceed(other);
  await expect(other.getByText('Preparando sua Família')).toBeVisible();
  await other.close();
});

test('recarregar antes do Guardei não mostra os códigos de novo e pede códigos novos, que trocam os anteriores', async ({
  page,
}) => {
  const user = await signup(page, 'recarregar');
  const key = await page.getByTestId('totp-secret').textContent();
  await confirm(page);
  const lost = await codes(page).allTextContents();
  await page.reload();
  await expect(page).toHaveURL('/preparando');
  await expect(codes(page)).toHaveCount(0);
  await expect(page.getByText('Falta guardar os seus códigos de recuperação')).toBeVisible();
  await expect(page.getByText('Preparando sua Família')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page).toHaveURL('/login');
  expect((await page.context().cookies()).some((c) => c.name === 'finah-prepare')).toBe(false);

  // Volta pelo login com o autenticador e chega ao mesmo ponto: sem Guardei, a Família não começa.
  await fillPassword(page, user);
  await page.getByLabel('Código').fill(totpCode(key!, totpStep(Date.now()) + 1));
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL('/preparando');
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/preparo') && r.method() === 'POST') posts.push(r.postDataJSON().acao);
  });
  await page.getByRole('button', { name: 'Gerar novos códigos' }).click();
  await expect(codes(page)).toHaveCount(10);
  await expect(
    page.getByRole('heading', { name: 'Guarde os seus novos códigos de recuperação' }),
  ).toBeFocused();
  await expect(page.getByRole('button', { name: 'Sair', exact: true })).toHaveCount(0);
  const fresh = await codes(page).allTextContents();
  expect(fresh.filter((c) => lost.includes(c))).toEqual([]);
  await proceed(page);
  await expect(page.getByText('Preparando sua Família')).toBeVisible();
  await expect(codes(page)).toHaveCount(0);
  expect(posts).toEqual(['novos-codigos', 'guardei']);
});

test('preparo acompanha demora, falha, pedido único e limites do banco de teste', async ({ page }) => {
  // O passo da demora sozinho pode levar até 40 s (abaixo); o total do teste precisa caber.
  test.setTimeout(90_000);
  const user = await signup(page, 'preparo');
  await confirm(page);
  await proceed(page);
  const retry = page.getByRole('button', { name: 'Tentar de novo' });
  await expect(page.getByText('Preparando sua Família')).toBeVisible();
  // O relógio do "demorando" conta do marco mais recente: ativação do 2FA e "Guardei" gravado.
  await db
    .update(accounts)
    .set({ totpEnabledAt: sql`now()-interval '3 minutes'` })
    .where(eq(accounts.id, user.id));
  await db
    .update(accountAudit)
    .set({ createdAt: sql`now()-interval '3 minutes'` })
    .where(
      and(
        eq(accountAudit.accountId, user.id),
        sql`${accountAudit.after}='{"mfa":"recovery_codes_saved"}'::jsonb`,
      ),
    );
  // A tela só muda quando uma consulta responde: uma por vez, com até 15 s cada (AbortSignal.timeout(15000))
  // e 2,5 s entre elas: no pior caso, 15 + 2,5 + 15 s. O `next dev` do E2E ainda pode parar vários segundos
  // gravando o cache. Prazo só deste passo.
  await expect(page.getByText('Está demorando mais que o normal')).toBeVisible({ timeout: 40_000 });
  await expect(retry).toHaveCount(0);
  const [row] = await db
    .insert(households)
    .values({ provisionFailedAt: new Date(), provisionAttempts: 3 })
    .returning({ id: households.id });
  const householdId = row!.id;
  await db.insert(memberships).values({ householdId, accountId: user.id, role: 'titular' });
  await expect(retry).toBeVisible();
  await page.route('**/api/preparo', (route) => route.abort(), { times: 1 });
  await retry.click();
  await expect(page.getByText(/Não foi possível enviar/)).toBeVisible();
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/preparo') && r.method() === 'POST') posts.push(r.postDataJSON().acao);
  });
  // Voltar à aba inicia uma leitura. Segure a resposta até o clique.
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    '**/api/preparo',
    async (route) => {
      await waiting;
      await route.continue();
    },
    { times: 1 },
  );
  const reading = page.waitForRequest((r) => r.url().endsWith('/api/preparo') && r.method() === 'GET');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await reading;
  try {
    await retry.dblclick();
    await expect(page.getByRole('button', { name: 'Tentando…' })).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByText('Preparando sua Família')).toBeVisible();
  expect(posts).toEqual(['tentar']);
  await db
    .update(households)
    .set({ provisionFailedAt: sql`clock_timestamp()` })
    .where(eq(households.id, householdId));
  await expect(page.getByText(/cerca de 10 minutos/)).toBeVisible();
  await expect(retry).toHaveCount(0);
  await db
    .insert(provisionRetries)
    .values([1, 2].map(() => ({ householdId, requestedByAccountId: user.id })));
  await db
    .update(households)
    .set({ provisionFailedAt: sql`clock_timestamp()` })
    .where(eq(households.id, householdId));
  await page.reload();
  await expect(page.getByText(/limite de 3 tentativas/)).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test('sem rede no Guardei, mantém os códigos na tela e envia de novo', async ({ page }) => {
  await signup(page, 'rede');
  await confirm(page);
  const shown = await codes(page).allTextContents();
  await page.route('**/api/preparo', (route) => route.abort(), { times: 1 });
  await proceed(page);
  await expect(
    page.getByText('Não foi possível confirmar agora. Confira a internet e tente de novo.'),
  ).toBeVisible();
  await expect(page).toHaveURL('/verificacao');
  expect(await codes(page).allTextContents()).toEqual(shown);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page).toHaveURL('/preparando');
  await expect(page.getByText('Preparando sua Família')).toBeVisible();
  await expect(page.getByText('Falta guardar os seus códigos de recuperação')).toHaveCount(0);
});

test('com o limite de pedidos, espera o Retry-After e segue sem perder o tíquete', async ({ page }) => {
  await signup(page, 'limite');
  await confirm(page);
  await page.route(
    '**/api/preparo',
    (route) => route.fulfill({ status: 429, headers: { 'Retry-After': '2', 'Cache-Control': 'no-store' } }),
    { times: 1 },
  );
  await proceed(page);
  await expect(page.getByText('Muitas tentativas. Tente de novo em instantes.')).toBeVisible();
  const again = page.getByRole('button', { name: 'Continuar', exact: true });
  // Parado sem perder o foco: aria-disabled, não disabled.
  await expect(again).toHaveAttribute('aria-disabled', 'true');
  await expect(again).toBeEnabled();
  await expect(again).not.toHaveAttribute('aria-disabled', /.*/, { timeout: 5000 });
  expect((await page.context().cookies()).some((c) => c.name === 'finah-prepare')).toBe(true);
  await again.click();
  await expect(page.getByText('Preparando sua Família')).toBeVisible();
});

test('aba escondida não consulta o preparo; a volta da aba consulta de novo', async ({ page }) => {
  await signup(page, 'aba');
  await confirm(page);
  await proceed(page);
  await expect(page.getByText('Preparando sua Família')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // Espera a consulta que já estava em andamento terminar, depois conta.
  await page.waitForTimeout(3000);
  let reads = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/api/preparo')) reads++;
  });
  await page.waitForTimeout(6000);
  expect(reads).toBe(0);
  const back = page.waitForRequest((r) => r.url().endsWith('/api/preparo') && r.method() === 'GET');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await back;
});

// Família nova (EDU-106): o Início abre em "Vamos começar", que só aparece com a conta principal da Família lida.
async function expectNewHome(page: Page) {
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'Vamos começar', exact: true })).toBeVisible();
  await expect(page.getByText('Conta principal não configurada')).toHaveCount(0);
  await expect(page.getByLabel('Saldo na conta')).toHaveValue('');
}

async function sessionVersion(id: string) {
  const [row] = await db
    .select({ version: accounts.sessionVersion })
    .from(accounts)
    .where(eq(accounts.id, id));
  return row!.version;
}

// Libera os dois POSTs juntos, sem simular respostas nem escolher a aba vencedora.
async function simultaneousExchange(page: Page, other: Page, id: string) {
  const before = await sessionVersion(id);
  let release!: () => void;
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests = new Set<Page>();
  const tabs = [page, other];
  for (const tab of tabs) {
    await tab.route('**/api/preparo', async (route) => {
      if (route.request().method() === 'POST') {
        requests.add(tab);
        if (requests.size === 2) release();
        await both;
      }
      await route.continue();
    });
  }
  return async () => {
    try {
      const responses = await Promise.all(
        tabs.map((tab) =>
          tab.waitForResponse((r) => r.url().endsWith('/api/preparo') && r.request().method() === 'POST'),
        ),
      );
      expect(responses.map((r) => r.status()).sort()).toEqual([200, 401]);
      for (const res of responses) expect(res.request().postDataJSON()).toEqual({ acao: 'entrar' });
      await Promise.all(tabs.map(expectNewHome));
      expect(await sessionVersion(id)).toBe(before + 1);
    } finally {
      release();
    }
  };
}

// Banco descartável e exclusivo deste teste. A criação pelo provisioner é testada em separado.
for (const when of ['antes', 'depois', 'em duas abas'] as const) {
  test('abre o Início uma vez se a Família ficar pronta ' + when + ' de continuar', async ({ page }) => {
    // O nome vira parte do e-mail: sem espaços.
    const user = await signup(page, 'pronta-' + when.replaceAll(' ', '-'));
    await confirm(page);
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/preparo') && request.method() === 'POST')
        posts.push(request.postDataJSON().acao);
    });
    if (when !== 'antes') {
      await proceed(page);
      await expect(page.getByText('Preparando sua Família')).toBeVisible();
    }

    const other = when === 'em duas abas' ? await page.context().newPage() : null;
    if (other) {
      await other.goto('/preparando');
      await expect(other.getByText('Preparando sua Família')).toBeVisible();
    }
    const checkExchange = other && (await simultaneousExchange(page, other, user.id));
    const name = 'finah_e2e_' + randomUUID().replaceAll('-', '');
    const admin = postgres(e2eEnv.adminUrl, { max: 1 });
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      try {
        const url = new URL(e2eEnv.databaseUrl);
        url.pathname = '/' + name;
        const family = createDb(url.href, { max: 1 });
        try {
          await migrate(family.db, { migrationsFolder: 'drizzle' });
          await family.db.insert(users).values({
            id: user.id,
            email: user.email,
            name: 'Pessoa de Teste',
            passwordHash: CENTRAL_LOGIN_PASSWORD_MARKER,
          });
          await family.db
            .insert(bankAccounts)
            .values({ name: 'Conta principal', isPrimary: true, openingBalanceDate: today() });
        } finally {
          await family.client.end();
        }
        const [household] = await db
          .insert(households)
          .values({ dbName: name, status: 'active', schemaVersion: E2E_SCHEMA_VERSION })
          .returning({ id: households.id });
        await db
          .insert(memberships)
          .values({ accountId: user.id, householdId: household!.id, role: 'titular' });
        if (when === 'antes') await proceed(page);
        if (checkExchange) await checkExchange();
        else {
          await expectNewHome(page);
          expect(posts).toEqual(['guardei', 'entrar']);
        }
        await page.goto('/preparando');
        await expect(page).toHaveURL('/');
      } finally {
        await db.delete(memberships).where(eq(memberships.accountId, user.id));
        await db.delete(households).where(eq(households.dbName, name));
        await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`;
      }
    } finally {
      await other?.close();
      await admin.end();
    }
  });
}
