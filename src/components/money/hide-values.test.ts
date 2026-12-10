import { createElement as h, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatBRL } from '@/domain/money';
import { Amount, directionOf } from './amount';
import { HideValuesProvider, HideValuesToggle, useMoney } from './hide-values';

/** O primeiro HTML, como o servidor manda. */
const render = (hidden: boolean, node: ReactNode) =>
  renderToStaticMarkup(h(HideValuesProvider, { initialHidden: hidden, children: node }));

describe('Amount com os valores ocultos', () => {
  const amount = (props: ComponentProps<typeof Amount>) => render(true, h(Amount, props));

  it('é idêntico para zero, entrada, saída, previsto, negativo e bilhão, qualquer que seja a cor pedida', () => {
    const zero = amount({ cents: 0 });
    expect(zero).toContain(
      '<span aria-hidden="true">R$ ••••</span><span class="sr-only">valor oculto</span>',
    );
    expect(zero).not.toMatch(/\d/);
    for (const props of [
      { cents: 1234, direction: 'in' },
      { cents: 1234, direction: 'out' },
      { cents: -500, balance: true },
      { cents: 999_999_999_999 },
      { cents: -500, className: 'text-destructive' },
      { cents: 500, className: 'text-foreground' },
      { cents: -500, className: 'md:text-expense text-income' },
    ] as const)
      expect(amount(props), JSON.stringify(props)).toBe(zero);
  });

  it('o previsto oculto só muda a tinta: sem sinal, tracejado nem cor de valor', () => {
    const plain = amount({ cents: 0 });
    const muted = plain.replace('select-none"', 'select-none text-muted-foreground"');
    expect(muted).not.toBe(plain);
    for (const props of [
      { cents: 0, pending: true },
      { cents: 1234, direction: 'in', pending: true },
      { cents: -500, balance: true, pending: true },
      { cents: -500, pending: true, className: 'text-destructive' },
      { cents: 500, pending: true, className: 'text-foreground md:text-income' },
    ] as const)
      expect(amount(props), JSON.stringify(props)).toBe(muted);
  });

  it('pending="positive": oculto marca igual qualquer total; visível é o antigo pending={cents > 0}', () => {
    const muted = amount({ cents: 1, pending: true });
    expect(muted).toContain('text-muted-foreground');
    for (const cents of [0, 1, 999_999_999_999, -500]) {
      expect(amount({ cents, pending: 'positive' }), String(cents)).toBe(muted);
      const visible = render(false, h(Amount, { cents, pending: 'positive' }));
      expect(visible, String(cents)).toBe(render(false, h(Amount, { cents, pending: cents > 0 })));
      expect(visible.includes('data-pending'), String(cents)).toBe(cents > 0);
    }
  });

  it('guarda tamanho, peso, tinta 2 e o data-testid', () => {
    const html = amount({
      cents: -500,
      className: 'text-figure-m font-semibold text-muted-foreground text-destructive',
      'data-testid': 'kpi',
    });
    expect(html).toContain('text-figure-m font-semibold text-muted-foreground"');
    expect(html).toContain('data-testid="kpi"');
  });

  it('visível ou fora do provider, mostra o valor', () => {
    expect(render(false, h(Amount, { cents: 1234 }))).toContain(formatBRL(1234));
    expect(renderToStaticMarkup(h(Amount, { cents: 1234 }))).toContain(formatBRL(1234));
  });

  it('directionOf segue utilizável no servidor', () => {
    expect([directionOf('INCOME'), directionOf('EXPENSE')]).toEqual(['in', 'out']);
  });
});

describe('useMoney', () => {
  const Probe = () => {
    const m = useMoney();
    return h('p', null, [m.hidden, m.brl(-123456), m.compact(440000), m.text('Faltam R$ 5,00.')].join('|'));
  };
  it('oculta nos três formatos e, visível, escreve como antes', () => {
    expect(render(true, h(Probe))).toContain('<p>true|R$ ••••|••••|Faltam R$ ••••.</p>');
    expect(render(false, h(Probe))).toContain(`<p>false|${formatBRL(-123456)}|4,4 mil|Faltam R$ 5,00.</p>`);
  });
});

describe('o olho do cabeçalho', () => {
  it('o rótulo diz a ação e a região de aviso existe, vazia, desde o primeiro HTML', () => {
    const visible = render(false, h(HideValuesToggle));
    expect(visible).toContain('aria-label="Ocultar valores"');
    expect(visible).toContain('lucide-eye ');
    expect(visible).toMatch(/aria-live="polite"[^>]*><\/span>/);
    const hidden = render(true, h(HideValuesToggle));
    expect(hidden).toContain('aria-label="Mostrar valores"');
    expect(hidden).toContain('lucide-eye-off');
    expect(hidden).toMatch(/aria-live="polite"[^>]*><\/span>/);
    for (const html of [visible, hidden]) {
      expect(html).toContain('aria-keyshortcuts="V"');
      expect(html).toContain('size-11');
      expect(html).not.toContain('aria-pressed');
    }
  });
});
