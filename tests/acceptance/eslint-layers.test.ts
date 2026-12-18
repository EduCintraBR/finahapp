/**
 * Camadas no ESLint (EDU-35): cada regra recusa um import proibido, com `@/` e com caminho relativo, e as proibições
 * antigas (`parseFloat`, `cn`, `formatBRL` direto) seguem valendo nas pastas que ganharam bloco novo.
 * O código é lido como texto num arquivo de mentira; nada aqui existe no app.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import {
  DB_FACTORY_FILES,
  DIRECT_DB_CLIENT_FILES,
  DIRECT_DB_DRIVER_FILES,
  FINANCE_FILES,
  SHARED_FILES,
  STOCK_FILES,
} from '../../eslint.config.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const eslint = new ESLint({ cwd: root });

const LAYER_RULES = [
  'import/no-restricted-paths',
  '@typescript-eslint/no-restricted-imports',
  'finah/no-dynamic-import',
  'finah/no-direct-db',
  'finah/no-db-factory',
];

/** Regras que recusaram o código, sem as que não têm a ver com import (variável sem uso etc.). */
async function rulesFor(file: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${root}/${file}` });
  const messages = result?.messages ?? [];
  const fatal = messages.filter((m) => m.fatal);
  expect(fatal, JSON.stringify(fatal)).toEqual([]);
  expect(result, file).toBeDefined();
  return messages.map((m) => m.ruleId ?? '').filter((r) => r !== '@typescript-eslint/no-unused-vars');
}

async function expectRefused(file: string, code: string, rule?: string) {
  const rules = await rulesFor(file, code);
  if (rule) expect(rules).toContain(rule);
  else
    expect(
      rules.some((r) => LAYER_RULES.includes(r)),
      `${file}: ${code}`,
    ).toBe(true);
}

async function expectAllowed(file: string, code: string) {
  expect(await rulesFor(file, code), `${file}: ${code}`).toEqual([]);
}

describe('camadas no ESLint', { timeout: 60_000 }, () => {
  describe('src/domain não importa banco, servidor, telas, componentes, Next, React nem Drizzle', () => {
    it.each([
      ['src/domain/x-fake.ts', "import { getDb } from '@/db/client';"],
      ['src/domain/x-fake.ts', "import { getDb } from '../db/client';"],
      ['src/domain/card/x-fake.ts', "import { getDb } from '../../db/client';"],
      ['src/domain/x-fake.ts', "import type { Tx } from '@/db/client';"],
      ['src/domain/x-fake.ts', "import { createEntry } from '@/server/entries';"],
      ['src/domain/card/x-fake.ts', "import { createEntry } from '../../server/entries';"],
      ['src/domain/x-fake.ts', "import { Amount } from '@/components/money/amount';"],
      ['src/domain/x-fake.ts', "import { Amount } from '../components/money/amount';"],
      ['src/domain/x-fake.ts', "import RootLayout from '@/app/layout';"],
      ['src/domain/x-fake.ts', "import RootLayout from '../app/layout';"],
      ['src/domain/x-fake.ts', "import { redirect } from 'next/navigation';"],
      ['src/domain/x-fake.ts', "import { useState } from 'react';"],
      ['src/domain/x-fake.ts', "import { eq } from 'drizzle-orm';"],
      // EDU-64: auth, proxy, importadores e os pacotes de login, banco e fila
      ['src/domain/x-fake.ts', "import { auth } from '@/auth';"],
      ['src/domain/x-fake.ts', "import { authConfig } from '../auth.config';"],
      ['src/domain/x-fake.ts', "import { proxy } from '@/proxy';"],
      ['src/domain/x-fake.ts', "import { parseOfx } from '@/importers/ofx';"],
      ['src/domain/card/x-fake.ts', "import { parseOfx } from '../../importers/ofx';"],
      ['src/domain/x-fake.ts', "import NextAuth from 'next-auth';"],
      ['src/domain/x-fake.ts', "import { getSession } from 'next-auth/react';"],
      ['src/domain/x-fake.ts', "import postgres from 'postgres';"],
      ['src/domain/x-fake.ts', "import PgBoss from 'pg-boss';"],
      // EDU-64: import() e require()
      ['src/domain/x-fake.ts', "export const m = () => import('@/db/client');"],
      ['src/domain/card/x-fake.ts', "export const m = require('../../server/entries');"],
      ['src/domain/x-fake.ts', "export const m = () => import('next/navigation');"],
      ['src/domain/x-fake.ts', 'export const m = () => import(`drizzle-orm`);'],
      ['src/domain/x-fake.ts', "export const m = require('pg-boss');"],
    ])('%s: %s', expectRefused);

    it('import entre módulos do domínio continua valendo', () =>
      expectAllowed('src/domain/card/x-fake.ts', "export { addDays } from '../dates';"));

    it('import() entre módulos do domínio continua valendo', () =>
      expectAllowed('src/domain/card/x-fake.ts', "export const m = () => import('../dates');"));

    it('exceção: o teste dos ícones lê a semente de categorias', () =>
      expectAllowed('src/domain/category-icons.test.ts', "export { seedCategories } from '@/db/seed-data';"));
  });

  describe('src/components não importa valor de @/db nem de @/server (tipo pode)', () => {
    it.each([
      ['src/components/cards/x-fake.tsx', "import { getDb } from '@/db/client';"],
      ['src/components/cards/x-fake.tsx', "import { getDb } from '../../db/client';"],
      ['src/components/cards/x-fake.tsx', "import { createEntry } from '@/server/entries';"],
      ['src/components/cards/x-fake.tsx', "import { createEntry } from '../../server/entries';"],
      ['src/components/cards/x-fake.tsx', "import { type Tx, getDb } from '@/db/client';"],
      ['src/components/cards/x-fake.tsx', "import { getDb } from './../../db/client';"],
    ])('%s: %s', (file, code) => expectRefused(file, code, '@typescript-eslint/no-restricted-imports'));

    it.each([
      "export const m = () => import('@/db/client');",
      "export const m = () => import('../../server/entries');",
      "export const m = () => import('./../../db/client');",
      "export const m = require('@/server/entries');",
    ])('import() e require(): %s', (code) =>
      expectRefused('src/components/cards/x-fake.tsx', code, 'finah/no-dynamic-import'),
    );

    it('import() de módulo comum continua valendo', () =>
      expectAllowed('src/components/cards/x-fake.tsx', "export const m = () => import('@/lib/utils');"));

    it('as duas proibições valem juntas no componente: import() e dinheiro formatado fora de <Amount>', async () => {
      const rules = await rulesFor(
        'src/components/cards/x-fake.tsx',
        "export const o = { style: 'currency' };\nexport const m = () => import('@/db/client');",
      );
      expect(rules).toContain('no-restricted-syntax');
      expect(rules).toContain('finah/no-dynamic-import');
    });

    it.each([
      "import type { Tx } from '@/db/client';",
      "import type { Tx } from '../../db/client';",
      "import { type Tx } from '@/db/client';",
    ])('tipo pode: %s', (code) =>
      expectAllowed('src/components/cards/x-fake.tsx', `${code}\nexport type T = Tx;`),
    );

    it('exceção: Server Component do detalhe do lançamento lê queries do banco (sem getDb)', () =>
      expectAllowed(
        'src/components/entries/entry-detail.tsx',
        "export { getEntry } from '@/db/queries/entries';",
      ));
  });

  describe('código do estoque não importa módulos financeiros', () => {
    it.each([
      ['src/domain/stock/x-fake.ts', "import { formatBRL } from '@/domain/money';"],
      ['src/domain/stock/x-fake.ts', "import { formatBRL } from '../money';"],
      ['src/domain/stock/x-fake.ts', "import { resolveInvoice } from '../card/invoices';"],
      ['src/server/stock.ts', "import { createEntry } from '@/server/entries';"],
      ['src/server/stock.ts', "import { createEntry } from './entries';"],
      ['src/db/queries/stock.ts', "import { getEntry } from './entries';"],
      ['src/components/stock/x-fake.tsx', "import { Amount } from '@/components/money/amount';"],
      ['src/components/stock/x-fake.tsx', "import { Amount } from '../money/amount';"],
      ['src/app/(app)/casa/x-fake.tsx', "import { parseOfx } from '@/importers/ofx';"],
      ['src/app/(app)/casa/x-fake.tsx', "import { parseOfx } from '../../../importers/ofx';"],
      ['src/app/(app)/casa/x-fake.tsx', "import { money } from '@/server/schemas';"],
      ['src/app/(app)/casa/x-fake.tsx', "import { money } from '../../../server/schemas';"],
    ])('%s: %s', (file, code) => expectRefused(file, code, 'import/no-restricted-paths'));

    it('o estoque segue usando datas e queries do banco (sem getDb)', () =>
      expectAllowed(
        'src/server/stock.ts',
        "export { addDays } from '@/domain/dates';\nexport { listStockLocations } from '@/db/queries/stock';",
      ));

    it('a Casa pega a mensagem de erro do Zod do módulo neutro', () =>
      expectAllowed('src/app/(app)/casa/x-fake.tsx', "export { firstIssue } from '@/server/zod-issues';"));

    it('o módulo neutro importa só zod', () => {
      const code = readFileSync(join(root, 'src/server/zod-issues.ts'), 'utf8');
      const sources = [...code.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g)].map(
        (m) => m[1] ?? m[2],
      );
      expect(sources).toEqual(['zod']);
    });
  });

  describe('as proibições antigas continuam valendo nas pastas com bloco novo', () => {
    it.each([
      'src/domain/stock/x-fake.ts',
      'src/components/cards/x-fake.tsx',
      'src/components/stock/x-fake.tsx',
      'src/server/x-fake.ts',
    ])('parseFloat e `cn` fora de @/lib/utils: %s', async (file) => {
      const rules = await rulesFor(
        file,
        "import { cn } from 'cn';\nexport const n = parseFloat('1');\nexport { cn };",
      );
      expect(rules).toContain('no-restricted-globals');
      expect(rules).toContain('no-restricted-imports');
    });

    it('formatBRL direto na tela', async () => {
      const rules = await rulesFor(
        'src/components/cards/x-fake.tsx',
        "export { formatBRL } from '@/domain/money';",
      );
      expect(rules).toContain('no-restricted-imports');
    });
  });

  describe('acesso direto ao banco proibido fora da lista fechada (EDU-84, D1/D3)', () => {
    it.each([
      ['src/app/(app)/lancamentos/page.tsx', "import { getDb } from '@/db/client';"],
      ['src/app/(app)/lancamentos/page.tsx', "import { createDb } from '@/db/client';"],
      ['src/app/(app)/lancamentos/page.tsx', "import { getDb } from '../../../db/client';"],
      ['src/app/(app)/lancamentos/page.tsx', "import * as dbClient from '@/db/client';"],
      ['src/app/(app)/lancamentos/page.tsx', "import { type AnyDB, getDb } from '@/db/client';"],
      ['src/app/(app)/lancamentos/page.tsx', "export const m = () => import('@/db/client');"],
      ['src/app/(app)/lancamentos/page.tsx', "export const m = () => import('../../../db/client');"],
      ['src/app/(app)/lancamentos/page.tsx', "export const m = require('@/db/client');"],
      ['src/app/(app)/lancamentos/page.tsx', "import postgres from 'postgres';"],
      ['src/app/(app)/lancamentos/page.tsx', "import { drizzle } from 'drizzle-orm/postgres-js';"],
      ['src/app/(app)/lancamentos/page.tsx', "export const m = () => import('postgres');"],
      ['src/app/(app)/lancamentos/page.tsx', "export const m = () => import('drizzle-orm/postgres-js');"],
      ['src/app/(app)/lancamentos/page.tsx', "export { getDb } from '@/db/client';"],
      ['src/app/(app)/lancamentos/page.tsx', "export * from '@/db/client';"],
      ['src/app/api/health/route.ts', "import { getDb } from '@/db/client';"],
      ['src/components/entries/entry-detail.tsx', "import { getDb } from '@/db/client';"],
      ['src/components/entries/entry-detail.tsx', "export { getDb } from '@/db/client';"],
      ['src/server/entries.ts', "import { getDb } from '@/db/client';"],
      ['src/server/entries.ts', "import { getDb } from '../db/client';"],
      ['src/server/entries.ts', "import postgres from 'postgres';"],
      ['src/db/queries/entries.ts', "import { getDb } from '../client';"],
      ['scripts/other-fake.ts', "import { createDb } from '../src/db/client';"],
      // Reexportação proibida mesmo dentro da lista fechada (D1)
      ['src/db/seed.ts', "export { createDb } from './client';"],
      ['src/db/seed.ts', "import { createDb } from './client';\nexport { createDb };"],
      ['src/db/seed.ts', "import { createDb } from './client';\nexport const make = createDb;"],
      ['src/db/seed.ts', "import { createDb } from './client';\nexport default createDb;"],
      ['src/db/household-db.ts', "export * from './client';"],
      ['src/worker/index.ts', "export { getDb } from '@/db/client';"],
    ])('recusa %s: %s', (file, code) => expectRefused(file, code, 'finah/no-direct-db'));

    it.each([
      [
        'src/app/(app)/lancamentos/page.tsx',
        "import type { AnyDB } from '@/db/client';\nexport type T = AnyDB;",
      ],
      ['src/server/entries.ts', "import { type AnyDB } from '@/db/client';\nexport type T = AnyDB;"],
      ['src/db/central.ts', "import type postgres from 'postgres';\nexport type P = postgres.Sql;"],
      ['src/db/migrate.ts', "import { createDb } from './client';\nexport const run = () => createDb('');"],
      [
        'src/db/central-client.ts',
        "import postgres from 'postgres';\nexport const run = () => postgres('');",
      ],
      [
        'src/db/household-db.ts',
        "import { drizzle } from 'drizzle-orm/postgres-js';\nexport const f = drizzle;",
      ],
      [
        'src/db/client.ts',
        'export function getDb() { return null; }\nexport function createDb() { return null; }',
      ],
    ])('permite %s', (file, code) => expectAllowed(file, code));

    it.each([
      ['src/app/(app)/lancamentos/page.tsx', "import { forEachHousehold } from '@/worker/household-dbs';"],
      [
        'src/app/(app)/lancamentos/page.tsx',
        "import { forEachHousehold } from '../../../worker/household-dbs';",
      ],
      ['src/app/(app)/lancamentos/page.tsx', "export const m = () => import('@/worker/household-dbs');"],
      ['src/app/api/health/route.ts', "import { listWorkerHouseholds } from '@/worker/household-dbs';"],
      ['src/server/entries.ts', "import { forEachHousehold } from '@/worker/household-dbs';"],
      ['src/components/entries/x-fake.tsx', "import { forEachHousehold } from '@/worker/household-dbs';"],
      ['src/db/household-db.ts', "import { forEachHousehold } from '../worker/household-dbs';"],
      ['src/lib/utils.ts', "import { forEachHousehold } from '@/worker/household-dbs';"],
      ['src/hooks/x-fake.ts', "import { forEachHousehold } from '@/worker/household-dbs';"],
      ['src/importers/ofx.ts', "import { forEachHousehold } from '@/worker/household-dbs';"],
      ['src/proxy.ts', "import { forEachHousehold } from '@/worker/household-dbs';"],
      // Reexportação: nem outro arquivo do worker, nem o entrypoint servem de atalho.
      ['src/worker/jobs-status.ts', "export { forEachHousehold } from './household-dbs';"],
      ['src/worker/x-fake.ts', "export * from './household-dbs';"],
      ['src/server/entries.ts', "import { forEachHousehold } from '@/worker/index';"],
    ])('H3 · bancos das Famílias por id só no worker: recusa %s: %s', (file, code) =>
      expectRefused(file, code, 'import/no-restricted-paths'),
    );

    it('H3 · o worker usa o helper; o helper sai da lista do getDb e fica só na do driver', async () => {
      await expectAllowed(
        'src/worker/index.ts',
        "import { forEachHousehold } from './household-dbs';\nexport const f = forEachHousehold;",
      );
      expect(DIRECT_DB_CLIENT_FILES).not.toContain('src/worker/index.ts');
      expect(DIRECT_DB_CLIENT_FILES).not.toContain('src/worker/household-dbs.ts');
      expect(DIRECT_DB_DRIVER_FILES).toContain('src/worker/household-dbs.ts');
      expect(DIRECT_DB_DRIVER_FILES).not.toContain('src/worker/index.ts');
    });

    it.each([
      ['src/server/session.ts', "import { createCentralDb } from '@/db/central-client';"],
      ['src/server/session.ts', "import { createCentralDb as c } from '../db/central-client';"],
      ['src/app/(app)/ajustes/page.tsx', "import * as central from '@/db/central-client';"],
      ['src/auth.ts', "export const m = () => import('@/db/central-client');"],
      ['src/auth.ts', "const m = require('./db/central-client');\nexport const n = m;"],
      ['src/server/session.ts', "import { createHouseholdResolver } from '@/db/household-db';"],
      ['src/worker/index.ts', "import { createHouseholdResolver } from '@/db/household-db';"],
      ['src/db/household-db.ts', "import { createCentralDb } from './central-client';"],
      ['scripts/other-fake.ts', "import { createCentralDb } from '../src/db/central-client';"],
      // Reexportação: nem quem está na lista serve de atalho.
      ['src/db/seed.ts', "export { createCentralDb } from './central-client';"],
      ['src/db/seed.ts', "export * from './central-client';"],
      ['src/db/seed.ts', "import { createCentralDb } from './central-client';\nexport { createCentralDb };"],
    ])('conexão própria com o central ou com as Famílias: recusa %s: %s', (file, code) =>
      expectRefused(file, code, 'finah/no-db-factory'),
    );

    it.each([
      [
        'src/server/session.ts',
        "import { getCentralDb } from '@/db/central-client';\nexport const f = getCentralDb;",
      ],
      [
        'src/server/session.ts',
        "import type { createCentralDb } from '@/db/central-client';\nexport type T = typeof createCentralDb;",
      ],
      [
        'src/worker/index.ts',
        "import { createCentralDb } from '@/db/central-client';\nexport const run = () => createCentralDb('');",
      ],
    ])('conexão própria com o central: permite %s', (file, code) => expectAllowed(file, code));

    it('listas fechadas: só arquivos exatos existentes, sem curinga nem src/app/', () => {
      const factories = Object.values(DB_FACTORY_FILES).map((f) => f.files);
      for (const list of [DIRECT_DB_CLIENT_FILES, DIRECT_DB_DRIVER_FILES, ...factories]) {
        for (const f of list) {
          expect(f, f).not.toContain('*');
          expect(f.startsWith('src/app/'), f).toBe(false);
          expect(existsSync(join(root, f)), `${f} não existe no disco`).toBe(true);
        }
      }
    });

    it('D3 · contagem final de getDb/createDb fora da lista fechada é 0 no repositório', () => {
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
          const p = `${dir}/${e.name}`;
          if (e.isDirectory()) out.push(...walk(p));
          else if (/\.[cm]?[jt]sx?$/.test(e.name) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name))
            out.push(p);
        }
        return out;
      };
      const files = [...walk('src'), ...walk('scripts')];
      const allowedClient = new Set(DIRECT_DB_CLIENT_FILES);
      const allowedDriver = new Set(DIRECT_DB_DRIVER_FILES);
      const violations: string[] = [];

      for (const file of files) {
        const src = readFileSync(join(root, file), 'utf8');
        if (!allowedClient.has(file) && /\b(getDb|createDb)\b/.test(src)) {
          violations.push(`${file}: referencia getDb/createDb fora da lista fechada`);
        }
        if (
          !allowedDriver.has(file) &&
          /^(?!\s*import\s+type\b).*\bfrom\s+['"](postgres|drizzle-orm\/postgres-js)(\/[^'"]*)?['"]/m.test(
            src,
          )
        ) {
          violations.push(`${file}: importa driver postgres fora da lista fechada`);
        }
      }
      expect(violations).toEqual([]);
      expect(
        files.filter(
          (f) => f.startsWith('src/app/') && /\bgetDb\b/.test(readFileSync(join(root, f), 'utf8')),
        ),
      ).toEqual([]);
    });
  });

  describe('todo módulo está numa lista: finanças, estoque ou compartilhado', () => {
    const LISTS = { FINANCE_FILES, STOCK_FILES, SHARED_FILES };

    /** Arquivos e pastas de primeiro nível, sem testes. */
    const entries = (dir: string, onlyDirs = false) =>
      readdirSync(join(root, dir), { withFileTypes: true })
        .filter((e) => (onlyDirs ? e.isDirectory() : e.isDirectory() || /\.tsx?$/.test(e.name)))
        .filter((e) => !/\.test\.tsx?$/.test(e.name))
        .map((e) => `${dir}/${e.name}`);

    const modules = [
      ...entries('src/server'),
      ...entries('src/db/queries'),
      ...entries('src/domain'),
      ...entries('src/components'),
      ...entries('src/app/(app)', true).filter((d) => d !== 'src/app/(app)/ajustes'),
      ...entries('src/app/(app)/ajustes'),
    ];
    const covers = (list: string[], path: string) => list.some((e) => path === e || path.startsWith(`${e}/`));

    it('o teste lê o disco', () => expect(modules.length).toBeGreaterThan(50));

    it('cada módulo está em FINANCE_FILES, STOCK_FILES ou SHARED_FILES', () => {
      const missing = modules.filter((m) => !Object.values(LISTS).some((list) => covers(list, m)));
      expect(
        missing.map(
          (m) =>
            `${m} não está em nenhuma lista do eslint.config.mjs: se é finanças, ponha em FINANCE_FILES; ` +
            'se é do estoque (Casa), em STOCK_FILES; se não é de nenhum dos dois, em SHARED_FILES.',
        ),
      ).toEqual([]);
    });

    it('nenhuma entrada aparece em duas listas', () => {
      const dup = Object.values(LISTS)
        .flat()
        .filter((e, i, arr) => arr.indexOf(e) !== i);
      expect(dup).toEqual([]);
    });

    it('toda entrada das listas existe', () => {
      const gone = Object.entries(LISTS).flatMap(([name, list]) =>
        list
          .filter((e) => !existsSync(join(root, e)))
          .map((e) => `${e} (${name}) não existe mais: tire da lista.`),
      );
      expect(gone).toEqual([]);
    });
  });
});
