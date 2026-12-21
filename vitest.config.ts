import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const alias = { '@': fileURLToPath(new URL('./src', import.meta.url)) };

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'acceptance',
          environment: 'node',
          include: ['tests/acceptance/**/*.test.ts'],
          // Cada teste sobe um PGlite e aplica as migrações.
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // O next-auth importa `next/server` sem extensão: o Vite resolve (handler real no teste B6).
          server: { deps: { inline: ['next-auth'] } },
        },
      },
      {
        // O caso de isolamento carrega páginas que importam `server-only`; o stub vale só aqui.
        resolve: {
          alias: {
            ...alias,
            'server-only': fileURLToPath(new URL('./tests/stubs/server-only.ts', import.meta.url)),
          },
        },
        test: {
          name: 'roles',
          environment: 'node',
          include: ['tests/postgres/**/*.test.ts'],
          // Roda contra um Postgres real (DATABASE_URL) num banco temporário isolado. Um arquivo por vez: roles e
          // central trocam a senha dos mesmos papéis globais do cluster.
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // Só Postgres local, informado em TEST_DATABASE_URL; scripts/roles-test-setup.test.ts cobra este preparo.
          setupFiles: ['tests/postgres/setup.ts'],
        },
      },
    ],
  },
});
