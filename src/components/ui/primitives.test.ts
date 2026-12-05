import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Amount } from '@/components/money/amount';
import { Chip } from './chip';
import { Tag } from './tag';

describe('Tag', () => {
  it('atrasada é perigo cheio (vermelho) e sempre traz o texto', () => {
    const html = renderToStaticMarkup(h(Tag, { tone: 'late' }, 'Atrasada desde 28/11'));
    expect(html).toContain('bg-destructive');
    expect(html).toContain('text-destructive-foreground');
    expect(html).toContain('Atrasada desde 28/11');
  });

  it('"Vence hoje" é amarelo cheio com texto em tinta', () => {
    const html = renderToStaticMarkup(h(Tag, { tone: 'today' }, 'Vence hoje'));
    expect(html).toContain('bg-accent-fill');
    expect(html).toContain('text-accent-fill-foreground');
  });

  it('paga leva o quadrado cheio; aberta é tracejada', () => {
    expect(renderToStaticMarkup(h(Tag, { tone: 'paid' }, 'Paga'))).toContain('size-2');
    expect(renderToStaticMarkup(h(Tag, { tone: 'open' }, 'Aberta'))).toContain('border-dashed');
  });
});

describe('Amount', () => {
  it('saída em tinta com "−"; entrada em verde com "+"', () => {
    const out = renderToStaticMarkup(h(Amount, { cents: 145000, direction: 'out' }));
    expect(out).toContain('text-foreground');
    expect(out).not.toContain('text-expense');
    expect(out).toContain('− ');
    const inc = renderToStaticMarkup(h(Amount, { cents: 520000, direction: 'in' }));
    expect(inc).toContain('text-income');
    expect(inc).toContain('+ ');
  });

  it('pendente: tinta 2 e sublinhado tracejado, com o sinal, sem mudar o valor', () => {
    const html = renderToStaticMarkup(h(Amount, { cents: 12345, direction: 'out', pending: true }));
    expect(html).toContain('text-muted-foreground');
    expect(html).toContain('decoration-dashed');
    expect(html).toContain('− ');
    expect(html).toContain('123,45');
    expect(html).not.toContain('opacity');
  });

  it('saldo negativo fica em perigo; positivo não', () => {
    expect(renderToStaticMarkup(h(Amount, { cents: -500, balance: true }))).toContain('text-destructive');
    expect(renderToStaticMarkup(h(Amount, { cents: 500, balance: true }))).not.toContain('text-destructive');
  });
});

describe('Chip', () => {
  it('anuncia o estado com aria-pressed e tem alvo de 44px', () => {
    const on = renderToStaticMarkup(h(Chip, { active: true }, 'Pendentes'));
    expect(on).toContain('aria-pressed="true"');
    expect(on).toContain('after:-inset-y-1');
    expect(renderToStaticMarkup(h(Chip, {}, 'Pagos'))).toContain('aria-pressed="false"');
  });
});
