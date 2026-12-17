/** Ajustes, saldo inicial (EDU-106): a mesma caixa e a mesma ajuda de data de "Vamos começar". */
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FundingFields } from '@/components/forms/funding-fields';
import { HideValuesProvider } from '@/components/money/hide-values';
import { OpeningBalanceForm } from './opening-balance-form';

vi.mock('@/app/(app)/ajustes/actions', () => ({ updateOpeningBalanceAction: vi.fn() }));

const TODAY = '2026-12-17';
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const form = (amountCents: number, date: string) =>
  renderToStaticMarkup(h(OpeningBalanceForm, { amountCents, date, today: TODAY }));
const box = (html: string) => /<input[^>]*name="negative"[^>]*>/.exec(html)![0];
const amount = (html: string) => /<input[^>]*name="amount"[^>]*>/.exec(html)![0];

describe('Ajustes: saldo inicial', () => {
  it('saldo negativo salvo: valor sem sinal e a caixa marcada', () => {
    const html = form(-12_000, '2026-12-01');
    expect(amount(html)).toContain('value="120,00"');
    expect(box(html)).toContain('checked');
    expect(text(html)).toContain('O saldo está negativo');
  });

  it('saldo positivo ou zero: caixa desmarcada', () => {
    for (const cents of [12_000, 0]) expect(box(form(cents, '2026-12-01'))).not.toContain('checked');
  });

  it('a ajuda da data pede o começo do dia, com o aviso de que recalcula o histórico', () => {
    expect(text(form(0, '2026-12-01'))).toContain(
      'Use o saldo no começo do dia 01/12, antes de qualquer movimento desse dia. Ele está no extrato do banco. Mudar aqui recalcula o saldo de todo o histórico e fica registrado.',
    );
    expect(text(form(0, '2026-12-01'))).not.toContain('começo do dia, antes de qualquer lançamento');
  });

  it('hoje também pede o começo do dia: o que já foi lançado hoje entra no saldo e contaria duas vezes', () => {
    const html = text(form(0, TODAY));
    expect(html).toContain('Use o saldo no começo do dia 17/12, antes de qualquer movimento desse dia.');
    expect(html).not.toContain('mostra agora');
  });

  it('data futura não se escolhe no campo', () => {
    expect(form(0, TODAY)).toMatch(/<input[^>]*type="date"[^>]*max="2026-12-17"/);
  });

  it('com os valores ocultos, a caixa some da tela mas continua no formulário, marcada', () => {
    const html = renderToStaticMarkup(
      h(HideValuesProvider, {
        initialHidden: true,
        children: h(OpeningBalanceForm, { amountCents: -12_000, date: '2026-12-01', today: TODAY }),
      }),
    );
    expect(box(html)).toContain('checked');
    expect(/<label class="([^"]*)"[^>]*>(?:(?!<\/label>).)*name="negative"/.exec(html)![1]).toMatch(
      /(^| )hidden( |$)/,
    );
    expect(box(form(-12_000, '2026-12-01'))).toContain('checked');
  });
});

describe('aporte com o saldo inicial nunca informado', () => {
  const funding = (openingUnknown?: boolean) =>
    renderToStaticMarkup(h(FundingFields, { shortCents: 1_000, idPrefix: 't', openingUnknown }));

  it('diz que o saldo inicial falta e leva a Ajustes', () => {
    const html = funding(true);
    expect(text(html)).toContain(
      'O saldo inicial ainda não foi informado. Informe em Ajustes, em Conta principal . Ao sair desta tela, o que você digitou não fica salvo.',
    );
    expect(html).toContain('href="/ajustes#saldo-inicial"');
    expect(html.match(/role="alert"/g)).toBeNull();
  });

  it('um alerta só, com a falta e o aviso juntos', () => {
    const html = renderToStaticMarkup(
      h(FundingFields, { shortCents: 1_000, idPrefix: 't', openingUnknown: true, announce: true }),
    );
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(text(/role="alert"[^>]*>(.*)<\/div>/.exec(html)![1]!)).toContain(
      'O saldo inicial ainda não foi informado.',
    );
  });

  it('sem o sinal, o bloco segue como antes', () => {
    expect(text(funding())).not.toContain('saldo inicial');
  });
});
