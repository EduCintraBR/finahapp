/**
 * Toda rota do app exige sessão (src/proxy.ts), na própria resposta: os pedidos aqui não seguem o redirecionamento,
 * como um navegador seguiria. Os cookies são montados com o segredo do E2E, sem passar pela tela de login.
 */
import { readdirSync } from 'node:fs';
import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { encode } from 'next-auth/jwt';
import { createCentralDb } from '../../src/db/central-client';
import { accounts, memberships } from '../../src/db/central-schema';
import { e2eEnv } from './env';

const COOKIE = 'authjs.session-token';
const ID = '00000000-0000-4000-8000-000000000000';

/** Todas as páginas de src/app/(app): uma tela nova entra no teste sozinha. */
const ROUTES = readdirSync('src/app/(app)', { recursive: true, encoding: 'utf8' })
  .filter((f) => /(^|\/)page\.tsx$/.test(f))
  .map(
    (f) => `/${f.replace(/\/?page\.tsx$/, '')}`.replace(/\/\([^)]+\)/g, '').replace(/\[[^\]]+\]/g, ID) || '/',
  )
  .sort();

/** As formas em que o Next pede uma tela: documento, navegação e pré-carregamento no cliente. */
const REQUESTS: [string, Record<string, string>][] = [
  ['documento', {}],
  ['RSC', { RSC: '1' }],
  ['prefetch', { RSC: '1', 'Next-Router-Prefetch': '1' }],
  [
    'prefetch de segmento',
    { RSC: '1', 'Next-Router-Prefetch': '1', 'Next-Router-Segment-Prefetch': '/_tree' },
  ],
];

const get = (request: APIRequestContext, path: string, headers: Record<string, string> = {}) =>
  request.get(path, { headers, maxRedirects: 0 });

/** Redireciona para `target` e não traz tela nenhuma junto (o corpo é, no máximo, o próprio endereço). */
async function expectOnlyRedirect(res: APIResponse, target: string, label: string) {
  expect.soft(res.status(), `${label}: status`).toBe(307);
  const location = new URL(res.headers().location ?? '/sem-location', e2eEnv.baseURL);
  expect.soft(location.origin, `${label}: origem`).toBe(e2eEnv.baseURL);
  expect.soft(`${location.pathname}${location.search}`, `${label}: destino`).toBe(target);
  expect.soft((await res.body()).length, `${label}: tamanho do corpo`).toBeLessThan(500);
}
const loginFor = (path: string) => `/login?${new URLSearchParams({ callbackUrl: path })}`;

test('sem sessão, todas as telas do app só redirecionam para o login', async ({ request }) => {
  test.setTimeout(180_000);
  expect(ROUTES).toEqual(
    expect.arrayContaining([
      '/',
      '/ajustes',
      '/lancamentos',
      '/cartoes',
      '/casa',
      '/conta/conferencia',
      '/relatorios',
    ]),
  );
  for (const path of ROUTES)
    for (const [kind, headers] of REQUESTS)
      await expectOnlyRedirect(await get(request, path, headers), loginFor(path), `${kind} ${path}`);
});

test('sem sessão, a navegação no cliente (RSC) termina no login, mesmo seguindo os redirecionamentos', async ({
  request,
}) => {
  test.setTimeout(180_000);
  // o Next pode responder ao RSC com um 1º redirecionamento para a mesma rota com `?_rsc=`: vale o corpo do fim
  for (const path of ROUTES)
    for (const [kind, headers] of REQUESTS.filter(([, h]) => h.RSC))
      for (const url of [path, `${path}?_rsc=abc12`]) {
        const res = await request.get(url, { headers: { ...headers, 'Next-Url': path } });
        const label = `${kind} ${url}`;
        expect.soft(new URL(res.url()).pathname, `${label}: fim`).toBe('/login');
        const body = await res.text();
        for (const text of ['Conta principal', 'Navegação principal', e2eEnv.users.rodrigo.name])
          expect.soft(body.includes(text), `${label}: traz "${text}"`).toBe(false);
      }
});

test('sem sessão: outros métodos e endereço inexistente; o retorno guarda os filtros', async ({
  request,
}) => {
  await expectOnlyRedirect(await request.post('/', { maxRedirects: 0 }), loginFor('/'), 'POST /');
  await expectOnlyRedirect(await get(request, '/nao-existe'), loginFor('/nao-existe'), '/nao-existe');
  const filtered = '/lancamentos?mes=2026-11&q=mercado';
  await expectOnlyRedirect(await get(request, filtered), loginFor(filtered), filtered);
});

/** Monta cookies de sessão do Rodrigo (do central): válidos, ou com o defeito pedido em `over`. */
async function tokenFactory() {
  const { db, client } = createCentralDb(e2eEnv.centralDatabaseUrl, { max: 1 });
  const [user] = await db.select().from(accounts).where(eq(accounts.email, e2eEnv.users.rodrigo.email));
  await client.end();
  const token = (
    over: { sv?: number; maxAge?: number; secret?: string; extra?: Record<string, unknown> } = {},
  ) =>
    encode({
      salt: COOKIE,
      secret: over.secret ?? e2eEnv.authSecret,
      maxAge: over.maxAge ?? 600,
      token: { sub: user!.id, sv: over.sv ?? user!.sessionVersion, ...over.extra },
    });
  return { token, accountId: user!.id, sessionVersion: user!.sessionVersion };
}

test('cookie inválido, adulterado, vencido ou revogado não abre nenhuma tela', async ({ request }) => {
  const { token, sessionVersion } = await tokenFactory();
  const valid = await token();
  // troca um caractere no meio do conteúdo cifrado
  const at = Math.floor(valid.length / 2);
  const tampered = valid.slice(0, at) + (valid[at] === 'A' ? 'B' : 'A') + valid.slice(at + 1);

  // controle: o mesmo cookie, sem defeito, abre a tela
  const ok = await get(request, '/ajustes', { Cookie: `${COOKIE}=${valid}` });
  expect(ok.status()).toBe(200);
  expect(await ok.text()).toContain('Sair de todos os aparelhos');

  const cases: [string, string, (path: string) => string][] = [
    ['lixo', 'nao-e-um-token', loginFor],
    ['adulterado', tampered, loginFor],
    ['outro segredo', await token({ secret: 'outro-segredo-qualquer-0123456789abcdef' }), loginFor],
    ['vencido', await token({ maxAge: -3600 }), loginFor],
    // versão antiga = trocou a senha ou saiu de todos os aparelhos: /sair limpa o cookie
    ['revogado', await token({ sv: sessionVersion - 1 }), () => '/sair'],
  ];
  for (const [name, cookie, target] of cases)
    for (const path of ['/', '/ajustes', '/lancamentos'])
      for (const [kind, headers] of REQUESTS)
        await expectOnlyRedirect(
          await get(request, path, { ...headers, Cookie: `${COOKIE}=${cookie}` }),
          target(path),
          `${name}, ${kind} ${path}`,
        );
});

test('a sessão é renovada só em carga de página; cookie inválido é apagado sempre', async ({ request }) => {
  const { token } = await tokenFactory();
  const valid = await token();
  /** Os Set-Cookie da sessão na resposta de `path`: 'renova' (com valor) ou 'apaga' (vazio). */
  const sessionCookies = async (path: string, dest: string | null, cookie: string) => {
    const res = await get(request, path, {
      Cookie: `${COOKIE}=${cookie}`,
      ...(dest ? { 'Sec-Fetch-Dest': dest } : {}),
    });
    const found = res
      .headersArray()
      .filter((h) => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith(`${COOKIE}=`))
      .map((h) => (h.value.startsWith(`${COOKIE}=;`) ? 'apaga' : 'renova'));
    return { status: res.status(), found };
  };
  for (const path of ['/', '/ajustes', '/lancamentos']) {
    for (const dest of ['document', null])
      expect(await sessionCookies(path, dest, valid), `${path} ${dest}`).toEqual({
        status: 200,
        found: ['renova'],
      });
    expect(await sessionCookies(path, 'empty', valid), `${path} empty`).toEqual({ status: 200, found: [] });
    for (const dest of ['document', 'empty', null])
      expect(await sessionCookies(path, dest, 'nao-e-um-token'), `${path} ${dest}, inválido`).toEqual({
        status: 307,
        found: ['apaga'],
      });
  }
});

test('sair pelo botão de Ajustes apaga o cookie e volta a pedir login', async ({ page }) => {
  const { token } = await tokenFactory();
  await page.context().addCookies([{ name: COOKIE, value: await token(), url: e2eEnv.baseURL }]);
  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  expect((await page.context().cookies()).some((c) => c.name.startsWith(COOKIE))).toBe(false);
  await page.goto('/lancamentos');
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
});

test('sem sessão, o que é público continua no ar e as APIs respondem 401', async ({ request }) => {
  for (const path of [
    '/login',
    '/api/health',
    '/api/auth/csrf',
    '/manifest.webmanifest',
    '/sw.js',
    '/icon.svg',
  ])
    expect((await get(request, path)).status(), path).toBe(200);
  expect((await get(request, '/api/nao-existe')).status()).toBe(401);
  const out = await get(request, '/sair');
  expect(out.status()).toBeGreaterThanOrEqual(302);
  expect(out.status()).toBeLessThanOrEqual(307);
  expect(new URL(out.headers().location!, e2eEnv.baseURL).pathname).toBe('/login');
});

test('/privacy abre sem sessão, com sessão e com cookie que não vale mais, sem redirecionar', async ({
  request,
}) => {
  const { token, sessionVersion } = await tokenFactory();
  const cookies: [string, string | null][] = [
    ['sem sessão', null],
    ['com sessão', await token()],
    ['revogado', await token({ sv: sessionVersion - 1 })],
    ['lixo', 'nao-e-um-token'],
  ];
  for (const [name, cookie] of cookies)
    for (const [kind, headers] of REQUESTS) {
      // RSC sem o `?_rsc=` certo leva um redirecionamento do Next para a mesma rota: vale onde termina
      const res = await request.get('/privacy', {
        headers: { ...headers, ...(cookie ? { Cookie: `${COOKIE}=${cookie}` } : {}) },
        maxRedirects: headers.RSC ? 1 : 0,
      });
      const label = `${name}, ${kind}`;
      expect.soft(res.status(), `${label}: status`).toBe(200);
      expect.soft(new URL(res.url()).pathname, `${label}: fim`).toBe('/privacy');
      expect
        .soft((await res.text()).includes(e2eEnv.users.rodrigo.name), `${label}: traz o nome`)
        .toBe(false);
    }
  expect((await get(request, '/privacy?x=1')).status()).toBe(200);
});

test('sem sessão, só o caminho exato de /privacy é público', async ({ request }) => {
  for (const path of ['/privacy/x', '/privacyx', '/Privacy', '/%70rivacy', '/privacy%2fx', '/privacy;x'])
    for (const [kind, headers] of REQUESTS) {
      const res = await get(request, path, headers);
      const label = `${kind} ${path}`;
      expect.soft(res.status(), `${label}: status`).toBe(307);
      expect
        .soft(
          new URL(res.headers().location ?? '/sem-location', e2eEnv.baseURL).pathname,
          `${label}: destino`,
        )
        .toBe('/login');
    }
  // a barra final é tirada pelo Next antes do proxy
  const slash = await get(request, '/privacy/');
  expect(slash.status()).toBe(308);
  expect(new URL(slash.headers().location!, e2eEnv.baseURL).pathname).toBe('/privacy');
});

test('/privacy tem o mesmo CSP e os mesmos cabeçalhos do login e não carrega nada de fora', async ({
  page,
}) => {
  const outside: string[] = [];
  const errors: string[] = [];
  page.on('request', (r) => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== e2eEnv.baseURL) outside.push(r.url());
  });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const security = async (path: string) => {
    const h = (await page.goto(path))!.headers();
    return [
      h['content-security-policy']?.replace(/'nonce-[^']+'/, "'nonce'"),
      h['x-content-type-options'],
      h['x-frame-options'],
      h['referrer-policy'],
      h['cross-origin-opener-policy'],
      h['cross-origin-resource-policy'],
      h['permissions-policy'],
    ];
  };
  const login = await security('/login');
  expect(login[0]).toContain("'nonce'");
  await page.getByRole('link', { name: 'Política de privacidade' }).click();
  await expect(page).toHaveURL('/privacy');
  expect(await security('/privacy')).toEqual(login);
  await expect(page.getByRole('heading', { level: 1, name: 'Privacidade' })).toBeVisible();
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);

  await page.getByRole('link', { name: 'Voltar para o app' }).first().click();
  await expect(page).toHaveURL(/\/login/);
});

test('sem sessão, o login volta para a tela pedida', async ({ page }) => {
  await page.goto('/lancamentos?mes=2026-11');
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
  await expect(page.locator('input[name="callbackUrl"]')).toHaveValue('/lancamentos?mes=2026-11');
});

test('EDU-82: vínculo removido ou conta bloqueada derrubam a sessão; householdId no cookie/URL é ignorado', async ({
  request,
}) => {
  const { token, accountId } = await tokenFactory();
  const fakeHousehold = '00000000-0000-4000-8000-999999999999';
  const forged = await token({ extra: { householdId: fakeHousehold } });

  // Cookie com householdId extra ou query string com outro householdId não muda nada: a sessão segue válida
  // para a Família real do vínculo.
  const okRes = await get(request, `/ajustes?householdId=${fakeHousehold}`, {
    Cookie: `${COOKIE}=${forged}; householdId=${fakeHousehold}`,
  });
  expect(okRes.status()).toBe(200);

  const { db, client } = createCentralDb(e2eEnv.centralDatabaseUrl, { max: 1 });
  try {
    await db.update(memberships).set({ leftAt: new Date() }).where(eq(memberships.accountId, accountId));
    await expectOnlyRedirect(
      await get(request, '/ajustes', { Cookie: `${COOKIE}=${forged}` }),
      '/sair',
      'vínculo encerrado',
    );
    await db.update(memberships).set({ leftAt: null }).where(eq(memberships.accountId, accountId));

    await db.update(accounts).set({ status: 'blocked' }).where(eq(accounts.id, accountId));
    await expectOnlyRedirect(
      await get(request, '/ajustes', { Cookie: `${COOKIE}=${forged}` }),
      '/sair',
      'conta bloqueada',
    );
  } finally {
    await db.update(memberships).set({ leftAt: null }).where(eq(memberships.accountId, accountId));
    await db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, accountId));
    await client.end();
  }
});
