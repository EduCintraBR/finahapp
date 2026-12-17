/** Ajustes, saldo inicial (EDU-106): a mesma caixa e a mesma ajuda de data de "Vamos começar". */
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FundingFields } from '@/components/forms/funding-fields';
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

  it('a ajuda da data é a de "Vamos começar", com o aviso de que recalcula o histórico', () => {
    expect(text(form(0, '2026-12-01'))).toContain(
      'Use o saldo no começo do dia 01/12, antes de qualquer movimento desse dia. Ele está no extrato do banco. Mudar aqui recalcula o saldo de todo o histórico e fica registrado.',
    );
    expect(text(form(0, TODAY))).toContain('Use o valor que o app do banco mostra agora.');
    expect(text(form(0, TODAY))).not.toContain('começo do dia, antes de qualquer lançamento');
  });
});

describe('aporte com o saldo inicial nunca informado', () => {
  const funding = (openingUnknown?: boolean) =>
    renderToStaticMarkup(h(FundingFields, { shortCents: 1_000, idPrefix: 't', openingUnknown }));

  it('diz que o saldo inicial falta e leva a Ajustes', () => {
    const html = funding(true);
    expect(text(html)).toContain(
      'O saldo inicial ainda não foi informado. Informe em Ajustes, em Conta principal .',
    );
    expect(html).toContain('href="/ajustes#saldo-inicial"');
  });

  it('sem o sinal, o bloco segue como antes', () => {
    expect(text(funding())).not.toContain('saldo inicial');
  });
});
