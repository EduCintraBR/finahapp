import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { HideValuesProvider } from '@/components/money/hide-values';
import { PayPreview, payPreviewState } from './loan-forms';

// ações do servidor ficam de fora: este teste cobre só a prévia na tela
vi.mock('@/app/(app)/emprestimos/actions', () => ({
  createLoanAction: vi.fn(),
  payLoanAction: vi.fn(),
}));

/** Texto visível da prévia (sem tags e sem os avisos de leitor de tela). Valores fictícios. */
const previewText = (hidden: boolean, scheduledSum: number, paidText: string | null) =>
  renderToStaticMarkup(
    h(HideValuesProvider, {
      initialHidden: hidden,
      children: h(PayPreview, { scheduledSum, paidText }),
    }),
  )
    .replace(/<span class="sr-only">[^<]*<\/span>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\u00a0/g, ' ');

describe('payPreviewState (prévia de "Pagar parcelas")', () => {
  it('trata zero e negativo como inválidos, sem desconto nem acréscimo', () => {
    for (const value of ['0', '0,00', '-0,00', '-0,01', '-100,00', '-500']) {
      expect(payPreviewState(300_000, value), value).toEqual({ kind: 'invalid' });
    }
  });

  it('trata vazio e texto incompleto como sem valor', () => {
    for (const value of ['', '   ', '-', 'abc']) {
      expect(payPreviewState(300_000, value), value).toEqual({ kind: 'empty' });
    }
  });

  it('calcula diferença para sugestão inicial, valor menor, igual e maior que a soma', () => {
    expect(payPreviewState(300_000, null)).toEqual({ kind: 'diff', diff: 0 });
    expect(payPreviewState(300_000, '3.000,00')).toEqual({ kind: 'diff', diff: 0 });
    expect(payPreviewState(300_000, '2.700,00')).toEqual({ kind: 'diff', diff: 30_000 });
    expect(payPreviewState(300_000, '3.035,00')).toEqual({ kind: 'diff', diff: -3_500 });
  });
});

describe('PayPreview (renderização da prévia)', () => {
  it('com 0 ou negativo, mostra soma das parcelas e aviso do servidor, sem desconto', () => {
    for (const value of ['0,00', '-100,00']) {
      const text = previewText(false, 300_000, value);
      expect(text, value).toBe('Parcelas escolhidas: R$ 3.000,00. O valor pago precisa ser maior que zero.');
      expect(text, value).not.toMatch(/desconto|acréscimo/i);
    }
  });

  it('com campo vazio, mostra só as parcelas escolhidas', () => {
    const text = previewText(false, 300_000, '');
    expect(text).toBe('Parcelas escolhidas: R$ 3.000,00');
    expect(text).not.toMatch(/desconto|acréscimo|maior que zero/i);
  });

  it('com valor positivo, mostra sem desconto, desconto ou acréscimo', () => {
    expect(previewText(false, 300_000, null)).toBe('Programado R$ 3.000,00, sem desconto');
    expect(previewText(false, 300_000, '2.700,00')).toBe('Programado R$ 3.000,00, desconto de R$ 300,00');
    expect(previewText(false, 300_000, '3.035,00')).toBe('Programado R$ 3.000,00, acréscimo de R$ 35,00');
  });

  it('com valores ocultos, a mensagem nova não revela nenhum valor', () => {
    for (const value of ['0,00', '-100,00']) {
      const html = renderToStaticMarkup(
        h(HideValuesProvider, {
          initialHidden: true,
          children: h(PayPreview, { scheduledSum: 300_000, paidText: value }),
        }),
      );
      expect(html, value).not.toMatch(/\d/);
      const text = previewText(true, 300_000, value);
      expect(text, value).toBe('Parcelas escolhidas: R$ ••••. O valor pago precisa ser maior que zero.');
    }
  });
});
