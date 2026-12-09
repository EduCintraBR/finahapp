import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HideValuesProvider } from '@/components/money/hide-values';
import { formatBRL } from '@/domain/money';
import { MASK } from '@/lib/hide-values';
import { AvailableLimit, LimitMeter } from './limit-meter';

/** O HTML do servidor, só com o texto (sem tags), e o HTML cru. Valores inventados. */
const render = (hidden: boolean, props: Parameters<typeof LimitMeter>[0]) => {
  const html = renderToStaticMarkup(
    h(HideValuesProvider, { initialHidden: hidden, children: h(LimitMeter, props) }),
  );
  return { html, text: html.replace(/<[^>]+>/g, '') };
};

const renderLine = (hidden: boolean, cents: number) => {
  const html = renderToStaticMarkup(
    h(HideValuesProvider, { initialHidden: hidden, children: h(AvailableLimit, { cents }) }),
  );
  return { html, text: html.replace(/<[^>]+>/g, '') };
};

describe('AvailableLimit (linha do cartão na Início)', () => {
  it('estourado: "passou do limite em", sem sinal, vermelho só no valor e pode quebrar linha', () => {
    const { html, text } = renderLine(false, -1_234_567);
    expect(text).toBe(`passou do limite em ${formatBRL(1_234_567)}`);
    expect(text).not.toMatch(/disponível|[-−]/);
    expect(html).toMatch(/text-destructive[^>]*>R\$/);
    // o fato pode quebrar entre "em" e "R$"; o valor fica inteiro (nowrap do `Amount`)
    expect(html).toMatch(/^<span><span class="font-semibold text-foreground">passou do limite em<\/span>/);
  });

  it('estourado e oculto: a frase fica com a máscara, sem sinal nem cor', () => {
    const { html, text } = renderLine(true, -12_000);
    expect(text).toContain(`passou do limite em ${MASK}`);
    expect(text).not.toMatch(/\d|[-−]/);
    expect(html).not.toMatch(/text-destructive|text-income/);
  });

  it('dentro do limite: igual a antes, "disponível" numa linha só', () => {
    expect(renderLine(false, 12_000).text).toBe(`disponível ${formatBRL(12_000)}`);
    expect(renderLine(false, 0).text).toBe(`disponível ${formatBRL(0)}`);
    const hidden = renderLine(true, 12_000);
    expect(hidden.text).toContain(`disponível ${MASK}`);
    expect(hidden.html).toMatch(/^<span class="whitespace-nowrap">disponível /);
  });
});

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
