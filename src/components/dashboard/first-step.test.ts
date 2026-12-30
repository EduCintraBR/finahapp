import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { FirstStepFacts } from '@/domain/first-step';
import { balanceDateHint } from '@/lib/first-balance';
import { BalanceNotice, FirstSteps, Welcome } from './first-step';

vi.mock('@/app/(app)/(inicio)/actions', () => ({
  chooseFirstStepAction: vi.fn(),
  saveFirstBalanceAction: vi.fn(),
}));

const TODAY = '2026-12-17';
const NOTHING: FirstStepFacts = {
  empty: true,
  balanceConfirmed: false,
  hasCard: false,
  hasRecurring: false,
};
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const steps = (facts: Partial<FirstStepFacts>) => {
  const html = renderToStaticMarkup(h(FirstSteps, { facts: { ...NOTHING, ...facts } }));
  const items = html.split('<li').slice(1);
  return {
    html,
    titles: items.map((i) => /font-\[550\]">([^<]+)/.exec(i)![1]),
    done: items.flatMap((i, n) => (i.includes('>Feito<') ? [n] : [])),
    filled: items.flatMap((i, n) => (i.includes('bg-primary') ? [n] : [])),
  };
};

describe('Vamos começar', () => {
  it('pede só o saldo, sem valor preenchido, com a data de hoje como limite', () => {
    const html = renderToStaticMarkup(h(Welcome, { today: TODAY }));
    expect(text(html)).toContain('Vamos começar');
    expect(text(html)).toContain('O saldo está negativo');
    expect(text(html)).toContain('Agora não');
    expect(html).toMatch(/<input[^>]*type="date"[^>]*max="2026-12-17"/);
    expect(html).not.toMatch(/<input[^>]*name="amount"[^>]*value="[^"]/);
    expect(html).toContain('href="/categorias"');
  });

  it.each([
    ['hoje', TODAY, 'Use o valor que o app do banco mostra agora.'],
    ['dia passado', '2026-12-01', 'Use o saldo no começo do dia 01/12, antes'],
    ['outro ano', '2025-12-31', 'Use o saldo no começo do dia 31/12/2025, antes'],
    ['data apagada', '', 'Use o valor que o app do banco mostra agora.'],
  ])('ajuda da data: %s', (_nome, date, start) => {
    expect(balanceDateHint(date, TODAY).startsWith(start)).toBe(true);
  });
});

describe('Primeiros passos', () => {
  it('quatro passos na ordem, sem o convite que ainda não existe', () => {
    const s = steps({});
    expect(s.titles).toEqual([
      'Saldo da conta',
      'Cadastrar um cartão',
      'Cadastrar o que se repete',
      'Lançar a primeira despesa ou receita',
    ]);
    expect(s.done).toEqual([]);
    expect(text(s.html)).not.toMatch(/convi/i);
  });

  it('o leitor de tela lê o nome do passo, sem repetir o botão', () => {
    const labels = [...steps({}).html.matchAll(/<a[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual([
      'Informar o saldo da conta',
      'Cadastrar um cartão',
      'Cadastrar o que se repete',
      'Lançar a primeira despesa ou receita',
    ]);
  });

  it('só o primeiro passo em aberto tem botão cheio', () => {
    expect(steps({}).filled).toEqual([0]);
    expect(steps({ balanceConfirmed: true })).toMatchObject({ done: [0], filled: [1] });
    expect(steps({ hasCard: true })).toMatchObject({ done: [1], filled: [0] });
    expect(steps({ balanceConfirmed: true, hasCard: true, hasRecurring: true })).toMatchObject({
      done: [0, 1, 2],
      filled: [3],
    });
  });
});

it('aviso do saldo leva à seção certa de Ajustes', () => {
  const html = renderToStaticMarkup(h(BalanceNotice));
  expect(text(html)).toContain('Saldo inicial não informado.');
  expect(html).toContain('href="/ajustes#saldo-inicial"');
});
