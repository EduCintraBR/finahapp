import { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HideValuesProvider } from '@/components/money/hide-values';
import { formatBRL } from '@/domain/money';
import { MASK } from '@/lib/hide-values';
import { CardRoomList, SimulationResult, type ForecastCardOption } from './cash-forecast';

/** Dados inventados. */
const card = (availableCents: number | null): ForecastCardOption => ({
  id: 'c1',
  name: 'Cartão de teste',
  isAdditional: false,
  availableCents,
  dueDates: ['2027-01-20', '2027-02-20'],
});

const render = (hidden: boolean, el: ReactElement) => {
  const html = renderToStaticMarkup(h(HideValuesProvider, { initialHidden: hidden, children: el }));
  return { html, text: html.replace(/<[^>]+>/g, '') };
};

const row = (hidden: boolean, availableCents: number | null) =>
  render(hidden, h(CardRoomList, { cards: [card(availableCents)], points: [], onPick: () => {} }));

const sim = (hidden: boolean, availableCents: number, amountCents: number) =>
  render(
    hidden,
    h(SimulationResult, {
      charges: [{ date: '2027-01-20', amountCents, label: 'Simulação: Cartão de teste' }],
      outside: [],
      basePoints: [],
      simPoints: [],
      card: card(availableCents),
      amountCents,
      horizonEnd: '2027-06-30',
    }),
  );

describe('CardRoomList (linha do cartão na previsão de caixa)', () => {
  it('passou do limite: linha própria, sem sinal, vermelho no valor e sem "limite livre"', () => {
    const { html, text } = row(false, -12_000);
    expect(text).toContain(`Passou do limite em ${formatBRL(12_000)}`);
    expect(text).not.toMatch(/limite livre|[-−]\s*R\$/);
    expect(html).toMatch(/text-destructive[^>]*>R\$/);
    expect(html).toMatch(
      /fatura de 20\/01<\/span><span class="block text-meta text-muted-foreground"><span>/,
    );
  });

  it('passou do limite e oculto: a frase fica com a máscara, sem número nem cor', () => {
    const { html, text } = row(true, -12_000);
    expect(text).toContain(`Passou do limite em ${MASK}`);
    expect(text).not.toMatch(/\d{2},\d{2}|[-−]|limite livre/);
    expect(html).not.toMatch(/text-destructive/);
  });

  it('dentro do limite (positivo e zero): como antes', () => {
    expect(row(false, 45_000).text).toContain(`fatura de 20/01, limite livre ${formatBRL(45_000)}`);
    expect(row(false, 0).text).toContain(`fatura de 20/01, limite livre ${formatBRL(0)}`);
    for (const cents of [45_000, 0]) {
      expect(row(false, cents).text).not.toContain('Passou do limite');
      expect(row(true, cents).text).not.toMatch(/limite livre|Passou do limite/);
    }
  });

  it('sem limite cadastrado: sem o trecho', () => {
    for (const hidden of [false, true]) {
      expect(row(hidden, null).text).not.toMatch(/limite livre|Passou do limite/);
    }
  });
});

describe('SimulationResult (aviso do limite)', () => {
  it('cartão já passou do limite: a frase nova, sem sinal', () => {
    const { text } = sim(false, -12_000, 5_000);
    expect(text).toContain(`O cartão já passou do limite em ${formatBRL(12_000)}.`);
    expect(text).not.toMatch(/Passa do limite livre|[-−]\s*R\$/);
  });

  it('cartão já passou do limite e oculto: só a máscara', () => {
    const { text } = sim(true, -12_000, 5_000);
    expect(text).toContain(`O cartão já passou do limite em ${MASK}`);
    expect(text).not.toMatch(/\d{2},\d{2}|[-−]/);
  });

  it('só a compra passa do limite livre (positivo ou zero): a frase de hoje', () => {
    expect(sim(false, 3_000, 5_000).text).toContain(`Passa do limite livre do cartão (${formatBRL(3_000)}).`);
    expect(sim(false, 0, 5_000).text).toContain(`Passa do limite livre do cartão (${formatBRL(0)}).`);
    expect(sim(true, 3_000, 5_000).text).toContain(`Passa do limite livre do cartão (${MASK}`);
    expect(sim(false, 3_000, 5_000).text).not.toContain('já passou');
  });

  it('a compra cabe no limite: sem aviso', () => {
    expect(sim(false, 9_000, 5_000).text).not.toMatch(/limite/);
  });
});
