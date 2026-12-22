import { defineConfig, devices } from '@playwright/test';
import { e2eEnv } from './tests/e2e/env';

/**
 * E2E no navegador contra `next dev` na porta 3100 e um banco SEPARADO (finah_e2e), recriado a cada execução.
 * Precisa do Postgres do Compose no ar: `docker compose up -d db`.
 * Projetos: `celular` (a suíte principal, Chromium 375px) e os smokes `@dispositivos` do shell (`ipad-webkit` e
 * `desktop-chromium`, em tests/e2e/dispositivos/, com o tour guiado em cada um), que só navegam e rodam depois. A
 * varredura do "Ocultar valores" roda também em `iphone-webkit` e `varredura-1280`.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 60_000,
  // rotas que o `next dev` ainda não compilou levam vários segundos num CI frio
  expect: { timeout: 15_000 },
  globalSetup: './tests/e2e/global-setup.ts',
  use: {
    baseURL: e2eEnv.baseURL,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      // a suíte de sempre: iPhone em 375px, Chromium
      name: 'celular',
      testIgnore: 'dispositivos/**',
      grepInvert: /@capturas/, // as capturas do "Ocultar valores" rodam à parte (playwright.capturas.config.ts)
      use: { ...devices['iPhone 13'], browserName: 'chromium', viewport: { width: 375, height: 812 } },
    },
    {
      // @dispositivos (R0c): smoke do shell no iPad, em WebKit (o motor do Safari), retrato e paisagem. Toque e sem
      // ponteiro fino: as regras `pointer-fine:` ficam desligadas, como no aparelho.
      name: 'ipad-webkit',
      testMatch: ['dispositivos/ipad.spec.ts', 'dispositivos/tour-ipad.spec.ts'],
      use: {
        ...devices['iPad Pro 11'],
        browserName: 'webkit',
        viewport: { width: 820, height: 1180 },
      },
    },
    {
      // "Ocultar valores" (EDU-8): a varredura de telas e os testes de "Voltar", acessibilidade e toque, no motor do Safari
      name: 'iphone-webkit',
      testMatch: 'valores-ocultos-varredura.spec.ts',
      grepInvert: /@capturas/,
      use: { ...devices['iPhone 13'], browserName: 'webkit', viewport: { width: 375, height: 812 } },
    },
    {
      // @dispositivos (R0c): smoke do shell no desktop em Chromium 1440×900, com mouse e teclado
      name: 'desktop-chromium',
      testMatch: ['dispositivos/desktop.spec.ts', 'dispositivos/tour-desktop.spec.ts'],
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 1440, height: 900 } },
    },
    {
      // a varredura do "Ocultar valores" também no desktop: menu lateral, colunas e dicas que o celular não monta
      name: 'varredura-1280',
      testMatch: 'valores-ocultos-varredura.spec.ts',
      grepInvert: /@capturas/,
      use: { ...devices['Desktop Chrome'], browserName: 'chromium', viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: 'pnpm exec next dev --port 3100',
    // /login não depende do banco: o webServer sobe ANTES do globalSetup criar o finah_e2e.
    url: `${e2eEnv.baseURL}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DATABASE_URL: e2eEnv.databaseUrl,
      CENTRAL_DATABASE_URL: e2eEnv.centralDatabaseUrl,
      AUTH_SECRET: e2eEnv.authSecret,
      // O POST de preparo confere a origem. O navegador local usa HTTP.
      AUTH_URL: e2eEnv.baseURL,
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_DIST_DIR: '.next-e2e',
    },
  },
});
