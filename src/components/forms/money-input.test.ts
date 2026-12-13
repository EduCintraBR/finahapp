import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { money } from '@/server/schemas';
import { MoneyInput } from './money-input';

const html = (extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(h(MoneyInput, { id: 'v', name: 'amount', required: true, ...extra }));
const input = (markup: string) => markup.match(/<input[^>]*>/)?.[0] ?? '';

describe('MoneyInput antes de o React assumir', () => {
  it('o HTML do servidor sai somente leitura e sem data-hydrated', () => {
    const field = input(html());
    expect(field).toContain(' readOnly=""');
    expect(field).not.toContain('data-hydrated');
  });

  it('com valor salvo, o HTML leva o valor já com vírgula, que é o que um envio sem o React manda', () => {
    expect(input(html({ defaultCents: 100_000 }))).toContain('value="1.000,00"');
    expect(input(html({ defaultCents: 0 }))).toContain('value="0,00"');
  });
});

describe('money() no servidor', () => {
  // `required` não barra o envio de campo somente leitura: o servidor é quem recusa o vazio
  it('recusa o valor vazio com mensagem em pt-BR', () => {
    for (const blank of ['', '   ', undefined]) {
      const r = money({ positive: false, label: 'o saldo inicial' }).safeParse(blank);
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.message).toBe('Informe o saldo inicial.');
    }
    expect(money({ positive: true }).safeParse('').error?.issues[0]?.message).toBe('Informe o valor.');
  });
});
