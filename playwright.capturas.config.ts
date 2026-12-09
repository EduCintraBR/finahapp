import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** Fora do CI: `pnpm exec playwright test -c playwright.capturas.config.ts`. */
export default defineConfig({
  ...base,
  projects: [
    {
      name: 'capturas',
      testMatch: 'valores-ocultos-varredura.spec.ts',
      grep: /@capturas/,
      use: { ...devices['Desktop Chrome'], browserName: 'chromium' },
    },
  ],
});
