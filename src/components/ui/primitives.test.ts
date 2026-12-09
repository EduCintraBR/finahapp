import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Amount } from '@/components/money/amount';
import { cn } from '@/lib/utils';
import { Chip } from './chip';
import { ListRow } from './list-row';
import { ListRowsSkeleton } from './states';
import { Tag } from './tag';

describe('cn com o tema do Concreto', () => {
  it('text-figure-* é tamanho, não cor: convive com a cor', () => {
    expect(cn('text-figure-m', 'text-foreground')).toBe('text-figure-m text-foreground');
    expect(cn('text-income', 'text-figure-m')).toBe('text-income text-figure-m');
  });

  it('text-meta (13px) é tamanho: convive com a cor e substitui text-sm', () => {
    expect(cn('text-meta', 'text-muted-foreground')).toBe('text-meta text-muted-foreground');
    expect(cn('text-sm', 'text-meta')).toBe('text-meta');
  });

  it('ainda resolve conflitos do mesmo grupo', () => {
    expect(cn('text-sm', 'text-figure-m')).toBe('text-figure-m');
    expect(cn('ease-out', 'ease-concreto')).toBe('ease-concreto');
    expect(cn('shadow-lg', 'shadow-overlay')).toBe('shadow-overlay');
  });
});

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

describe('ListRow', () => {
  const row = (extra: Record<string, unknown>) =>
    renderToStaticMarkup(
      h(ListRow, {
        title: 'Condomínio',
        value: h(Amount, { cents: 89000, direction: 'out', pending: true }),
        detail: [h(Tag, { key: 't', tone: 'late' }, 'Atrasada desde 28/11')],
        ...extra,
      }),
    );

  it('com ação, o valor abre a linha de detalhe, antes da situação, e nada ali é truncado', () => {
    const html = row({ action: h('button', null, 'Paguei') });
    const detail = html.slice(html.indexOf('data-slot="list-row-detail"'));
    expect(detail.indexOf('890,00')).toBeGreaterThan(-1);
    expect(detail.indexOf('890,00')).toBeLessThan(detail.indexOf('Atrasada desde 28/11'));
    expect(detail.slice(0, detail.indexOf('Atrasada'))).not.toContain('truncate');
    expect(detail).toContain('flex-wrap');
  });

  it('sem ação, o valor fica à direita, fora do detalhe', () => {
    const html = row({});
    const detail = html.slice(html.indexOf('data-slot="list-row-detail"'));
    expect(html).toContain('890,00');
    expect(detail.slice(0, detail.indexOf('</span></span>'))).not.toContain('890,00');
  });

  it('o link da linha leva o anel de foco para dentro', () => {
    expect(row({ href: '/lancamentos/1' })).toContain('focus-visible:outline-offset-[-2px]');
  });

  it('a seta de navegação só aparece com link e sem valor, escondida do leitor de tela', () => {
    const arrow = (extra: Record<string, unknown>) =>
      renderToStaticMarkup(h(ListRow, { title: 'Categorias', ...extra }));
    const html = arrow({ href: '/categorias', chevron: true });
    expect(html).toContain('lucide-chevron-right');
    expect(html).toMatch(
      /<svg[^>]*aria-hidden="true"[^>]*lucide-chevron-right|lucide-chevron-right[^>]*aria-hidden="true"/,
    );
    expect(arrow({ chevron: true })).not.toContain('lucide-chevron-right');
    expect(arrow({ href: '/categorias', chevron: true, value: 'R$ 1,00' })).not.toContain(
      'lucide-chevron-right',
    );
    expect(arrow({ href: '/categorias' })).not.toContain('lucide-chevron-right');
  });
});

describe('ListRowsSkeleton', () => {
  it('anuncia "Carregando…" para leitor de tela e esconde o desenho', () => {
    const html = renderToStaticMarkup(h(ListRowsSkeleton, { rows: 2 }));
    expect(html).toContain('role="status"');
    expect(html).toContain('Carregando…');
    expect(html).toMatch(/<ul[^>]*aria-hidden="true"/);
    // um `role="status"` só, no contêiner (não um por linha)
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toMatch(/^<div role="status"/);
  });

  it('sem anúncio quando a região em volta já anuncia', () => {
    const html = renderToStaticMarkup(h(ListRowsSkeleton, { rows: 2, announce: false }));
    expect(html).not.toContain('role="status"');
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
