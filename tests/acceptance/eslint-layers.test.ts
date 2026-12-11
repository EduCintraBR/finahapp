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
import { FINANCE_FILES, SHARED_FILES, STOCK_FILES } from '../../eslint.config.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const eslint = new ESLint({ cwd: root });

const LAYER_RULES = [
  'import/no-restricted-paths',
  '@typescript-eslint/no-restricted-imports',
  'finah/no-dynamic-import',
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

    it('exceção: Server Component do detalhe do lançamento', () =>
      expectAllowed('src/components/entries/entry-detail.tsx', "export { getDb } from '@/db/client';"));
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

    it('o estoque segue usando datas e o banco', () =>
      expectAllowed(
        'src/server/stock.ts',
        "export { addDays } from '@/domain/dates';\nexport { getDb } from '@/db/client';",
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
