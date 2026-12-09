import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MonthField } from './month-field';

const field = (extra: Record<string, unknown>) =>
  renderToStaticMarkup(
    h(MonthField, { id: 'm', name: 'm', around: '2026-10', before: 1, after: 1, ...extra }),
  );

describe('MonthField', () => {
  it('sem required, a opção vazia tem texto que o leitor de tela lê (nunca "—")', () => {
    expect(field({})).toMatch(/<option value=""[^>]*>Sem mês<\/option>/);
    expect(field({ emptyLabel: 'Sem fim' })).toMatch(/<option value=""[^>]*>Sem fim<\/option>/);
    expect(field({})).not.toContain('—');
  });

  it('com required, não há opção vazia', () => {
    expect(field({ required: true, defaultValue: '2026-10', emptyLabel: 'Sem fim' })).not.toContain(
      'value=""',
    );
  });
});
