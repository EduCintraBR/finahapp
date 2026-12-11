import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// O `cn` sem o tema do Concreto descarta classes (text-figure-* vira cor): só o de @/lib/utils.
const CN_IMPORT = { name: 'cn', message: "Use `cn` de '@/lib/utils' (tem o tema do Concreto)." };

const MONEY_MESSAGE =
  'Na tela, dinheiro passa por <Amount> ou useMoney(): só eles obedecem a "Ocultar valores".';

// Camadas (EDU-35). Usam regras próprias (`import/no-restricted-paths` e `@typescript-eslint/no-restricted-imports`),
// para não substituir o `no-restricted-imports` do `cn` e do "Ocultar valores".
const DOMAIN_MESSAGE =
  'src/domain é regra pura: não importa banco, servidor, telas, componentes, Next, React nem Drizzle.';
const COMPONENT_MESSAGE =
  'Componente não importa valor de @/db nem de @/server (tipo pode): a tela recebe os dados por props ou server action.';
const STOCK_MESSAGE = 'O estoque (Casa) não depende de módulos financeiros.';

// Código do estoque.
const STOCK_FILES = [
  'src/domain/stock',
  'src/components/stock',
  'src/db/queries/stock.ts',
  'src/server/stock.ts',
  'src/server/stock-schemas.ts',
  'src/app/(app)/casa',
];

// Módulos financeiros. Módulo financeiro novo entra aqui.
const FINANCE_FILES = [
  ...['money.ts', 'pending-total.ts', 'categories.ts', 'category-icons.ts'].map((f) => `src/domain/${f}`),
  ...['account', 'benefits', 'budgets', 'card', 'loans', 'reconciliation', 'recurring', 'reports'].map(
    (d) => `src/domain/${d}`,
  ),
  ...[
    'accounts',
    'balance',
    'benefits',
    'budgets',
    'cards',
    'cash-forecast',
    'category-detail',
    'category-label',
    'entries',
    'imports',
    'loans',
    'reports',
    'summary-detail',
  ].map((f) => `src/db/queries/${f}.ts`),
  ...[
    'account-imports',
    'account-settings',
    'benefits',
    'budgets',
    'card-purchases',
    'cards',
    'categories',
    'categorize',
    'checkpoints',
    'daily-generation',
    'ensure-occurrences',
    'entries',
    'funding',
    'imports',
    'invoice-ops',
    'loans',
    'recurring',
    'wallet-balance',
  ].map((f) => `src/server/${f}.ts`),
  ...[
    'benefits',
    'budgets',
    'cards',
    'categories',
    'dashboard',
    'entries',
    'imports',
    'loans',
    'money',
    'recurring',
    'reports',
  ].map((d) => `src/components/${d}`),
  'src/importers',
  ...[
    '(inicio)',
    'beneficios',
    'cartoes',
    'categorias',
    'conta',
    'emprestimos',
    'fixos',
    'importacoes',
    'lancamentos',
    'orcamentos',
    'relatorios',
    'resumo',
  ].map((d) => `src/app/(app)/${d}`),
];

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
    ignores: ['**/*.test.ts', 'src/components/money/**', 'src/components/forms/money-input.tsx'],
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
    // Camadas por caminho resolvido: vale para `@/` e para caminho relativo.
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'import/no-restricted-paths': [
        'error',
        {
          zones: [
            {
              target: 'src/domain',
              from: ['src/db', 'src/server', 'src/app', 'src/components', 'src/hooks', 'src/worker'],
              message: DOMAIN_MESSAGE,
            },
            { target: STOCK_FILES, from: FINANCE_FILES, message: STOCK_MESSAGE },
          ],
        },
      ],
    },
  },
  {
    // Exceção: teste que confere os ícones contra a semente de categorias (só roda no vitest, não vai para o app).
    files: ['src/domain/category-icons.test.ts'],
    rules: { 'import/no-restricted-paths': 'off' },
  },
  {
    // Camadas por nome de pacote: o domínio não depende de framework nem de ORM.
    files: ['src/domain/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'next',
                'next/*',
                'react',
                'react/*',
                'react-dom',
                'react-dom/*',
                'drizzle-orm',
                'drizzle-orm/*',
              ],
              message: DOMAIN_MESSAGE,
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/components/**/*.{ts,tsx}'],
    ignores: [
      // Exceção: Server Component que lê o lançamento direto do banco (roda só no servidor).
      'src/components/entries/entry-detail.tsx',
      // Exceção: teste que confere o campo de dinheiro contra o schema do servidor (não vai para o app).
      'src/components/forms/money-input.test.ts',
    ],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: '^(@/|(\\.\\./)+)(db|server)(/|$)', allowTypeImports: true, message: COMPONENT_MESSAGE },
          ],
        },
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
