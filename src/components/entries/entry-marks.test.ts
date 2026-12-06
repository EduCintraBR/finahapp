import { createElement as h, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { entryMarks } from './entry-marks';

const TODAY = '2026-12-05';
const base = {
  status: 'POSTED' as const,
  postedDate: '2026-12-02',
  beneficiaryName: null,
  recurringTemplateId: null,
  anticipatesId: null,
};
const text = (e: Parameters<typeof entryMarks>[0]) =>
  entryMarks(e, TODAY)
    .filter(Boolean)
    .map((m) => renderToStaticMarkup(h(Fragment, null, m)).replace(/<[^>]+>/g, ''));

describe('entryMarks', () => {
  it('pago no passado, sem dono, fixo nem antecipação: nada a acrescentar', () => {
    expect(text(base)).toEqual([]);
  });

  it('pago com data depois de hoje é "Agendado para dd/mm", não pago', () => {
    expect(text({ ...base, postedDate: '2026-12-28' })).toEqual(['Agendado para 28/12']);
  });

  it('de quem é, fixo e paga antes do vencimento (UX-8)', () => {
    expect(
      text({ ...base, beneficiaryName: 'Viviane', recurringTemplateId: 't1', anticipatesId: 'x1' }),
    ).toEqual(['de Viviane', 'fixo', 'Paga antes do vencimento']);
  });

  it('agendado não diz "Paga antes do vencimento" ao mesmo tempo', () => {
    expect(text({ ...base, postedDate: '2026-12-28', anticipatesId: 'x1' })).toEqual(['Agendado para 28/12']);
  });
});
