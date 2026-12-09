/**
 * "Ocultar valores": dinheiro só chega à tela por `src/components/money` (`<Amount>` e `useMoney()`), que obedecem ao olho do
 * cabeçalho. Este teste lê o código de `src/app` e `src/components` e conta o que escapa: os formatadores, o `Intl` com
 * moeda e o "R$" escrito à mão (comentários não contam). O que já escapava antes do recurso está em
 * hide-values-pending.json, por arquivo e por quantidade, e só pode diminuir: migrou, baixe o número; nunca aumente.
 * O ESLint (eslint.config.mjs) usa a mesma lista e avisa já no editor.
 */
import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import pendingJson from './hide-values-pending.json';

const pending: Record<string, number> = pendingJson;

const FORMATTERS = new Set(['formatBRL', 'compactBRL', 'centsToDecimalString', 'formatDecimalBR']);

/** Total de escapes na criação da lista. Ao migrar telas, baixe junto; aumentar é o que este teste impede. */
const PENDING_CEILING = 0;

/** Ficam para sempre: texto fixo do app ou a própria saída do dinheiro. Cada um com o motivo. */
const PERMANENT: Record<string, { count: number; why: string }> = {
  'src/components/benefits/benefit-forms.tsx': { count: 1, why: 'exemplo fixo na ajuda do formulário' },
  'src/components/charts/compact.ts': { count: 1, why: 'a definição do compactBRL, usada pelo useMoney()' },
  'src/components/dashboard/cash-forecast.tsx': { count: 1, why: 'mínimo fixo da parcela ("R$ 0,01")' },
  'src/components/forms/money-input.tsx': {
    count: 2,
    why: 'o próprio campo: prefixo "R$" e texto inicial do `defaultCents`, que ele mesmo oculta',
  },
};

/** Cada lugar que escreve dinheiro por conta própria: "linha: trecho". */
function moneyEscapes(code: string, file = 'x.tsx'): string[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    // conta o uso, não o import; com apelido o uso não aparece pelo nome, então conta o import
    if (ts.isImportSpecifier(node) && !(node.propertyName && FORMATTERS.has(node.propertyName.text))) return;
    const hit = ts.isIdentifier(node)
      ? FORMATTERS.has(node.text)
      : ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)
        ? node.text === 'currency' || node.text.includes('R$')
        : ts.isJsxText(node) && node.text.includes('R$');
    if (hit)
      found.push(
        `${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().trim().slice(0, 60)}`,
      );
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const files = globSync(['src/app/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'])
  .filter((f) => !f.endsWith('.test.ts') && !f.startsWith('src/components/money/'))
  .sort();

describe('dinheiro só sai para a tela por src/components/money', () => {
  it('a varredura pega cada forma de escrever dinheiro e ignora comentário e import', () => {
    const one = (code: string) => moneyEscapes(code).length;
    expect(one('const a = formatBRL(1);')).toBe(1);
    expect(one('const f = formatBRL;')).toBe(1);
    expect(one('items.map(compactBRL)')).toBe(1);
    expect(one("new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })")).toBe(1);
    expect(one("(1).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })")).toBe(1);
    expect(one('const a = `R$ ${x}`;')).toBe(1);
    expect(one('const a = `${y} por R$ ${x}`;')).toBe(1);
    expect(one('const a = <p>R$ {x}</p>;')).toBe(1);
    expect(one('const a = <p aria-label="R$ 5">oi</p>;')).toBe(1);
    expect(one("// formatBRL e R$\n/* R$ */\nimport { formatBRL } from '@/domain/money';")).toBe(0);
    expect(one("import { formatBRL as fx } from '@/domain/money'; fx(1);")).toBe(1);
    expect(one('const a = <Amount cents={1} />;')).toBe(0);
  });

  it('nenhum arquivo escreve mais dinheiro por conta própria do que o combinado', () => {
    expect(files.length).toBeGreaterThan(100); // a varredura achou o código
    const wrong = [...new Set([...files, ...Object.keys(pending), ...Object.keys(PERMANENT)])].flatMap(
      (f) => {
        const found = files.includes(f) ? moneyEscapes(readFileSync(f, 'utf8'), f) : [];
        const expected = (pending[f] ?? 0) + (PERMANENT[f]?.count ?? 0);
        if (found.length === expected) return [];
        const todo =
          found.length > expected
            ? 'use <Amount> ou useMoney()'
            : 'migrou: baixe o número em hide-values-pending.json (ou tire o arquivo) e o PENDING_CEILING';
        return [`${f}: ${found.length}, esperado ${expected} (${todo})\n  ${found.join('\n  ')}`];
      },
    );
    expect(wrong.join('\n')).toBe('');
  });

  it('a lista do que falta migrar só diminui', () => {
    const total = Object.values(pending).reduce((a, b) => a + b, 0);
    expect(total).toBe(PENDING_CEILING);
    expect(Object.values(pending).every((n) => n > 0)).toBe(true);
  });
});
