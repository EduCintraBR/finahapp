import { fileURLToPath } from 'node:url';

/**
 * Opções do `cn build` (tabelas do merge de classes compiladas para este projeto). Usadas pelo `withCn` no
 * `next.config.ts` (roda a cada `next build` e `next dev`) e pelo teste que confere se o arquivo versionado está
 * em dia. `cwd` é o `src`: o `next dev` só observa o código do app, não o repositório inteiro.
 *
 * O tema vem do `@theme` do `globals.css` (`text-figure-*`, `text-meta`, `ease-concreto`, `shadow-overlay`), então
 * um token novo lá entra no merge sem mexer aqui.
 */
export const CN_BUILD_OPTIONS = {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  out: 'lib/cn-tables.ts',
  css: 'app/globals.css',
  content: ['**/*.{ts,tsx}'],
};
