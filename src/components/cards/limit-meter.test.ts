import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HideValuesProvider } from '@/components/money/hide-values';
import { formatBRL } from '@/domain/money';
import { MASK } from '@/lib/hide-values';
import { LimitMeter } from './limit-meter';

/** O HTML do servidor, só com o texto (sem tags), e o HTML cru. Valores inventados. */
const render = (hidden: boolean, props: Parameters<typeof LimitMeter>[0]) => {
  const html = renderToStaticMarkup(
    h(HideValuesProvider, { initialHidden: hidden, children: h(LimitMeter, props) }),
  );
  return { html, text: html.replace(/<[^>]+>/g, '') };
};

describe('LimitMeter', () => {
  it('com limite: disponível e o total', () => {
    const { text } = render(false, { usedCents: 138_055, limitCents: 600_000, availableCents: 461_945 });
    expect(text).toContain(`Disponível ${formatBRL(461_945)}`);
    expect(text).toContain(`de ${formatBRL(600_000)}`);
    expect(text).not.toContain('Passou do limite');
  });

  it('estourado: quanto passou, sem sinal e em vermelho, e o limite', () => {
    const { html, text } = render(false, {
      usedCents: 621_590,
      limitCents: 600_000,
      availableCents: -21_590,
    });
    expect(text).toContain(`Passou do limite em ${formatBRL(21_590)}`);
    expect(text).toContain(`Limite ${formatBRL(600_000)}`);
    expect(text).not.toMatch(/Disponível|[-−]\s*R\$/);
    expect(html).toMatch(/text-destructive[^>]*>R\$/);
    // o rótulo do leitor de tela não muda
    expect(html).toContain(`Limite usado: 100%, disponível ${formatBRL(-21_590)} de ${formatBRL(600_000)}`);
  });

  it('estourado e oculto: a frase fica; nenhum valor, sinal ou vermelho', () => {
    const { html, text } = render(true, { usedCents: 621_590, limitCents: 600_000, availableCents: -21_590 });
    expect(text).toContain(`Passou do limite em ${MASK}`);
    expect(text).toContain(`Limite ${MASK}`);
    expect(text).not.toMatch(/\d,\d{2}|[-−]/);
    expect(html).not.toContain('text-destructive');
    expect(html).toContain('aria-label="Limite usado: 100%"');
  });

  it('oculto e dentro do limite: Disponível e o total, mascarados', () => {
    const { text } = render(true, { usedCents: 0, limitCents: 600_000, availableCents: 600_000 });
    expect(text).toContain(`Disponível ${MASK}`);
    expect(text).toContain(`de ${MASK}`);
  });

  it('limite cheio, sem passar, não é estouro', () => {
    const { text } = render(false, { usedCents: 600_000, limitCents: 600_000, availableCents: 0 });
    expect(text).toContain(`Disponível ${formatBRL(0)}`);
  });
});
