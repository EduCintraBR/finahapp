import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));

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
const DIRECT_DB_MESSAGE =
  'Acesso direto a getDb/createDb ou ao driver Postgres é proibido fora da lista fechada (EDU-84): use ctx.db / getServiceCtx().';
const WORKER_DB_MESSAGE =
  'Os bancos das Famílias por id são só do worker (EDU-85, H3): o app chega ao banco da Família pela sessão (ctx.db).';
const DB_FACTORY_MESSAGE =
  'createCentralDb e createHouseholdResolver só nos arquivos da lista fechada (EDU-85): use getCentralDb / getHouseholdDb.';
const REEXPORT_DB_MESSAGE =
  'Não reexporte getDb, createDb nem o driver Postgres (EDU-84): o acesso fica restrito à lista fechada.';

// Lista fechada (EDU-84, D1): únicos arquivos que podem importar getDb/createDb de src/db/client.ts.
// Sem curingas e sem nenhum arquivo em src/app/. O worker saiu daqui na EDU-85 (usa src/worker/household-dbs.ts).
export const DIRECT_DB_CLIENT_FILES = [
  'src/db/client.ts',
  'src/db/household-db.ts',
  'src/db/migrate.ts',
  'src/db/seed.ts',
  'src/db/backfill-central.ts',
  'scripts/ui-shots.ts',
];

// Lista fechada (EDU-84, D1): únicos arquivos que podem importar postgres ou drizzle-orm/postgres-js como valor.
export const DIRECT_DB_DRIVER_FILES = [
  ...DIRECT_DB_CLIENT_FILES,
  'src/db/central-client.ts',
  'src/db/roles.ts',
  'src/db/central-setup.ts',
  'src/worker/household-dbs.ts',
  'src/db/household-migrate.ts',
  'src/db/migrate-lock.ts',
  'src/db/provision-household.ts',
  'src/provisioner/index.ts',
  'src/provisioner/convite.ts',
  // Só o smoke do Compose (EDU-91), contra a stack de teste.
  'scripts/smoke/semear-duas.ts',
  'scripts/smoke/duas-familias.mjs',
];

// Lista fechada (EDU-85): quem pode criar conexão própria com o central ou um resolvedor de Famílias. O app usa os
// prontos (`getCentralDb`, `getHouseholdDb`), que têm teto de conexões.
export const DB_FACTORY_FILES = {
  createCentralDb: {
    module: 'src/db/central-client',
    files: ['src/db/central-client.ts', 'src/db/seed.ts', 'src/worker/index.ts', 'scripts/ui-shots.ts'],
  },
  createHouseholdResolver: { module: 'src/db/household-db', files: ['src/db/household-db.ts'] },
};

const DIRECT_DB_CLIENT_SET = new Set(DIRECT_DB_CLIENT_FILES);
const DIRECT_DB_DRIVER_SET = new Set(DIRECT_DB_DRIVER_FILES);

// Pacotes que o domínio não importa (nem com `import()`/`require()`).
const DOMAIN_PACKAGES = ['next', 'react', 'react-dom', 'drizzle-orm', 'next-auth', 'postgres', 'pg-boss'];
// Componente não importa valor de db/server, por `@/`, `../` ou `./../`.
const COMPONENT_IMPORT_REGEX = '^(@/|(\\.{1,2}/)+)(db|server)(/|$)';

const staticString = (node) =>
  node?.type === 'Literal'
    ? typeof node.value === 'string'
      ? node.value
      : null
    : node?.type === 'TemplateLiteral' && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : null;

/**
 * `import()` e `require()` escapam do `no-restricted-imports`. Regra própria, para não usar o `no-restricted-syntax`:
 * um segundo bloco com ele substituiria o do "Ocultar valores" sem avisar.
 */
const noDynamicImport = {
  meta: { type: 'problem', schema: [{ type: 'array' }] },
  create(context) {
    const patterns = context.options[0] ?? [];
    const check = (node, source) => {
      const value = staticString(source);
      if (typeof value !== 'string') return;
      const hit = patterns.find((p) => new RegExp(p.regex).test(value));
      if (hit) context.report({ node, message: hit.message });
    };
    return {
      ImportExpression: (node) => check(node, node.source),
      "CallExpression[callee.type='Identifier'][callee.name='require']": (node) =>
        check(node, node.arguments[0]),
    };
  },
};

/**
 * EDU-84 (D1): bloqueia acesso direto a `getDb`/`createDb` (`src/db/client.ts`), `postgres` e
 * `drizzle-orm/postgres-js` fora das listas fechadas, cobrindo import estático, caminho relativo, `import()`,
 * `require()` e reexportação (inclusive dentro da lista fechada). `import type` segue permitido.
 */
const noDirectDb = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const rel = path.relative(ROOT_DIR, context.filename).replaceAll('\\', '/');
    const isClientDef = rel === 'src/db/client.ts';
    const clientAllowed = DIRECT_DB_CLIENT_SET.has(rel);
    const driverAllowed = DIRECT_DB_DRIVER_SET.has(rel);
    const dir = path.dirname(context.filename);
    const clientBindings = new Set();

    const isClientSource = (src) => {
      if (typeof src !== 'string') return false;
      const clean = src.replace(/\.[cm]?[jt]sx?$/, '');
      if (clean === '@/db/client') return true;
      if (!clean.startsWith('.')) return false;
      const resolved = path.relative(ROOT_DIR, path.resolve(dir, clean)).replaceAll('\\', '/');
      return resolved === 'src/db/client';
    };

    const isDriverSource = (src) =>
      typeof src === 'string' &&
      (src === 'postgres' ||
        src.startsWith('postgres/') ||
        src === 'drizzle-orm/postgres-js' ||
        src.startsWith('drizzle-orm/postgres-js/'));

    const refsClientBinding = (expr) => {
      if (!expr) return false;
      if (expr.type === 'Identifier') return clientBindings.has(expr.name);
      if (expr.type === 'MemberExpression') return refsClientBinding(expr.object);
      if (expr.type === 'ObjectExpression') {
        return expr.properties.some((p) => p.type === 'Property' && refsClientBinding(p.value));
      }
      return false;
    };

    const checkDynamic = (node, arg) => {
      const src = staticString(arg);
      if (!src) return;
      if (isClientSource(src) && !clientAllowed) context.report({ node, message: DIRECT_DB_MESSAGE });
      else if (isDriverSource(src) && !driverAllowed) context.report({ node, message: DIRECT_DB_MESSAGE });
    };

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        const src = node.source.value;
        if (isClientSource(src)) {
          let hasValue = node.specifiers.length === 0;
          for (const s of node.specifiers) {
            if (s.type === 'ImportSpecifier' && s.importKind === 'type') continue;
            hasValue = true;
            clientBindings.add(s.local.name);
          }
          if (hasValue && !clientAllowed) context.report({ node, message: DIRECT_DB_MESSAGE });
          return;
        }
        if (isDriverSource(src)) {
          const hasValue =
            node.specifiers.length === 0 ||
            node.specifiers.some((s) => s.type !== 'ImportSpecifier' || s.importKind !== 'type');
          if (hasValue && !driverAllowed) context.report({ node, message: DIRECT_DB_MESSAGE });
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type' || isClientDef) return;
        if (node.source) {
          const src = node.source.value;
          const hasValue = node.specifiers.some((s) => s.exportKind !== 'type');
          if (!hasValue) return;
          if (isClientSource(src) || isDriverSource(src)) {
            context.report({ node, message: REEXPORT_DB_MESSAGE });
          }
          return;
        }
        for (const s of node.specifiers) {
          if (s.exportKind !== 'type' && clientBindings.has(s.local.name)) {
            context.report({ node, message: REEXPORT_DB_MESSAGE });
          }
        }
        if (node.declaration?.type === 'VariableDeclaration') {
          for (const d of node.declaration.declarations) {
            if (refsClientBinding(d.init)) context.report({ node: d, message: REEXPORT_DB_MESSAGE });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === 'type' || isClientDef) return;
        const src = node.source.value;
        if (isClientSource(src) || isDriverSource(src)) {
          context.report({ node, message: REEXPORT_DB_MESSAGE });
        }
      },
      ExportDefaultDeclaration(node) {
        if (isClientDef) return;
        if (refsClientBinding(node.declaration)) context.report({ node, message: REEXPORT_DB_MESSAGE });
      },
      ImportExpression: (node) => checkDynamic(node, node.source),
      "CallExpression[callee.type='Identifier'][callee.name='require']": (node) =>
        checkDynamic(node, node.arguments[0]),
    };
  },
};

/**
 * EDU-85: `createCentralDb` e `createHouseholdResolver` só nos arquivos de `DB_FACTORY_FILES`. Fora deles, o módulo só
 * entra por import nomeado sem a fábrica: `import *`, `import()`, `require()` e `export *` a levariam escondida. Nem
 * quem está na lista reexporta.
 */
const noDbFactory = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const rel = path.relative(ROOT_DIR, context.filename).replaceAll('\\', '/');
    const dir = path.dirname(context.filename);
    const factoryOf = (src) => {
      if (typeof src !== 'string') return undefined;
      const clean = src.replace(/\.[cm]?[jt]sx?$/, '');
      const target = clean.startsWith('@/')
        ? `src/${clean.slice(2)}`
        : path.relative(ROOT_DIR, path.resolve(dir, clean)).replaceAll('\\', '/');
      const entry = Object.entries(DB_FACTORY_FILES).find(([, f]) => f.module === target);
      return entry && { name: entry[0], allowed: entry[1].files.includes(rel) };
    };
    const nameOf = (id) => (id.type === 'Literal' ? id.value : id.name);
    const bindings = new Set();
    const report = (node) => context.report({ node, message: DB_FACTORY_MESSAGE });
    const checkDynamic = (node, arg) => {
      const factory = factoryOf(staticString(arg));
      if (factory && !factory.allowed) report(node);
    };
    return {
      ImportDeclaration(node) {
        const factory = node.importKind !== 'type' && factoryOf(node.source.value);
        if (!factory) return;
        for (const s of node.specifiers) {
          if (s.importKind === 'type') continue;
          if (s.type === 'ImportSpecifier' && nameOf(s.imported) !== factory.name) continue;
          bindings.add(s.local.name);
          if (!factory.allowed) report(node);
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') return;
        const factory = node.source && factoryOf(node.source.value);
        for (const s of node.specifiers) {
          if (s.exportKind === 'type') continue;
          if (node.source ? factory && nameOf(s.local) === factory.name : bindings.has(s.local.name)) {
            report(node);
          }
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== 'type' && factoryOf(node.source.value)) report(node);
      },
      ImportExpression: (node) => checkDynamic(node, node.source),
      "CallExpression[callee.type='Identifier'][callee.name='require']": (node) =>
        checkDynamic(node, node.arguments[0]),
    };
  },
};

const FINAH_PLUGIN = {
  rules: {
    'no-dynamic-import': noDynamicImport,
    'no-direct-db': noDirectDb,
    'no-db-factory': noDbFactory,
  },
};

// Classificação dos módulos (o teste de aceitação lê o disco e cobra que cada um esteja numa lista).
// Código do estoque.
export const STOCK_FILES = [
  'src/domain/stock',
  'src/components/stock',
  'src/db/queries/stock.ts',
  'src/server/stock.ts',
  'src/server/stock-schemas.ts',
  'src/app/(app)/casa',
];

// Módulos financeiros. Módulo financeiro novo entra aqui.
export const FINANCE_FILES = [
  ...[
    'money.ts',
    'pending-total.ts',
    'categories.ts',
    'category-icons.ts',
    'first-step.ts',
    'reminders.ts',
  ].map((f) => `src/domain/${f}`),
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
    'first-step',
    'imports',
    'loans',
    'lookups',
    'reminders',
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
    'schemas',
    'wallet-balance',
  ].map((f) => `src/server/${f}.ts`),
  ...[
    'benefits',
    'budgets',
    'cards',
    'categories',
    'charts',
    'dashboard',
    'entries',
    'imports',
    'loans',
    'money',
    'recurring',
    'reports',
    'settings',
  ].map((d) => `src/components/${d}`),
  'src/components/forms/funding-fields.tsx',
  'src/importers',
  ...['actions.ts', 'page.tsx', 'categorias'].map((f) => `src/app/(app)/ajustes/${f}`),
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

// Nem finanças nem estoque: o estoque pode usar.
export const SHARED_FILES = [
  ...['dates.ts', 'people.ts'].map((f) => `src/domain/${f}`),
  ...[
    'audit.ts',
    'auth',
    'context.ts',
    'error-code.ts',
    'internal-path.ts',
    'ops-health.ts',
    'people.ts',
    'session.ts',
    'sign-out.ts',
    'titular-invites.ts',
    'tour.ts',
    'zod-issues.ts',
  ].map((f) => `src/server/${f}`),
  ...['auth', 'coming-soon.tsx', 'dates', 'errors', 'forms', 'layout', 'pwa', 'theme', 'tour', 'ui'].map(
    (d) => `src/components/${d}`,
  ),
  'src/app/(app)/mais',
  ...['security-actions.ts', 'security-summary.ts'].map((f) => `src/app/(app)/ajustes/${f}`),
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
              from: [
                'src/db',
                'src/server',
                'src/app',
                'src/components',
                'src/hooks',
                'src/worker',
                'src/importers',
                'src/auth.ts',
                'src/auth.config.ts',
                'src/proxy.ts',
              ],
              message: DOMAIN_MESSAGE,
            },
            { target: STOCK_FILES, from: FINANCE_FILES, message: STOCK_MESSAGE },
            // Só o entrypoint do worker (e o teste do helper) importa o helper; e ninguém importa o entrypoint, para
            // ele não servir de atalho com uma reexportação.
            {
              target: [
                'src/!(worker)/**/*',
                'src/*.{ts,tsx}',
                'src/worker/!(index|household-dbs|household-dbs.test).{ts,tsx}',
              ],
              from: ['src/worker/household-dbs.ts', 'src/worker/index.ts'],
              message: WORKER_DB_MESSAGE,
            },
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
    // Camadas por nome de pacote: o domínio não depende de framework nem de ORM. Caminhos com `import()`/`require()`
    // já caem no `import/no-restricted-paths`; pacotes não.
    files: ['src/domain/**/*.{ts,tsx}'],
    plugins: { finah: FINAH_PLUGIN },
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [{ group: DOMAIN_PACKAGES.flatMap((p) => [p, `${p}/*`]), message: DOMAIN_MESSAGE }] },
      ],
      'finah/no-dynamic-import': [
        'error',
        [{ regex: `^(${DOMAIN_PACKAGES.join('|')})(/|$)`, message: DOMAIN_MESSAGE }],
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
    plugins: { finah: FINAH_PLUGIN },
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [{ regex: COMPONENT_IMPORT_REGEX, allowTypeImports: true, message: COMPONENT_MESSAGE }] },
      ],
      'finah/no-dynamic-import': ['error', [{ regex: COMPONENT_IMPORT_REGEX, message: COMPONENT_MESSAGE }]],
    },
  },
  {
    // EDU-84 (D1): acesso direto ao banco/driver fora das listas fechadas e reexportação de getDb/createDb.
    files: ['src/**/*.{ts,tsx}', 'scripts/**/*.{ts,tsx,mjs}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
    plugins: { finah: FINAH_PLUGIN },
    rules: { 'finah/no-direct-db': 'error', 'finah/no-db-factory': 'error' },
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
    'drizzle-central/**',
  ]),
]);
