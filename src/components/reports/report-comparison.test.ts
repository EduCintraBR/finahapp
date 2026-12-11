import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HideValuesProvider } from '@/components/money/hide-values';
import { AverageHint } from './report-comparison';

/** O texto do apoio da "Média" no HTML do servidor, sem tags. Valores inventados. */
const hint = (hidden: boolean, cents: number, averageCents: number) =>
  renderToStaticMarkup(
    h(HideValuesProvider, { initialHidden: hidden, children: h(AverageHint, { cents, averageCents }) }),
  ).replace(/<[^>]+>/g, '');

describe('AverageHint (apoio da "Média" em Relatórios)', () => {
  it('diz acima, abaixo ou igual à média', () => {
    expect(hint(false, 150_00, 100_00)).toBe('acima da média');
    expect(hint(false, 50_00, 100_00)).toBe('abaixo da média');
    expect(hint(false, 100_00, 100_00)).toBe('igual à média');
  });

  it('oculto, não diz nada: o texto entregaria a direção', () => {
    for (const cents of [50_00, 100_00, 150_00]) expect(hint(true, cents, 100_00)).toBe('');
  });
});
