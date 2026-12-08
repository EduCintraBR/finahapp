import { readFileSync } from 'node:fs';
import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// O `cn` sem o tema do Concreto descarta classes (text-figure-* vira cor): só o de @/lib/utils.
const CN_IMPORT = { name: 'cn', message: "Use `cn` de '@/lib/utils' (tem o tema do Concreto)." };

const MONEY_MESSAGE =
  'Na tela, dinheiro passa por <Amount> ou useMoney(): só eles obedecem a "Ocultar valores".';

// Arquivos que ainda formatam dinheiro por conta própria. A lista só encolhe (tests/acceptance/hide-values.test.ts).
// Os colchetes das rotas (`[id]`) são texto aqui, não padrão.
const MONEY_PENDING = Object.keys(
  JSON.parse(readFileSync(new URL('./tests/acceptance/hide-values-pending.json', import.meta.url), 'utf8')),
).map((file) => file.replace(/[[\]]/g, '\\$&'));

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Invariante 1: dinheiro nunca passa por float.
      'no-restricted-globals': [
        'error',
        { name: 'parseFloat', message: 'Dinheiro é inteiro em centavos: use parseBRL de @/domain/money.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Number', property: 'parseFloat', message: 'Use parseBRL de @/domain/money.' },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-imports': ['error', { paths: [CN_IMPORT] }],
    },
  },
  {
    // "Ocultar valores": a tela não formata dinheiro por conta própria. Este bloco substitui o `no-restricted-imports` de
    // cima nos arquivos que pega, por isso repete o `cn`.
    files: ['src/app/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'],
    ignores: [
      '**/*.test.ts',
      'src/components/money/**',
      'src/components/forms/money-input.tsx',
      ...MONEY_PENDING,
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [CN_IMPORT],
          patterns: [
            {
              regex: '(^|/)domain/money$',
              importNames: ['formatBRL', 'centsToDecimalString', 'formatDecimalBR'],
              message: MONEY_MESSAGE,
            },
            { regex: '(^|/)compact$', importNames: ['compactBRL'], message: MONEY_MESSAGE },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "Property[key.name='style'][value.value='currency']", message: MONEY_MESSAGE },
      ],
    },
  },
  {
    files: ['src/lib/utils.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // As queries de referência do teste de aceitação usam linhas não tipadas do PGlite.
    files: ['tests/acceptance/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  globalIgnores([
    '.next/**',
    '.next-*/**',
    'src/lib/cn-tables.ts',
    'out/**',
    'build/**',
    'dist/**',
    'next-env.d.ts',
    'drizzle/**',
  ]),
]);
