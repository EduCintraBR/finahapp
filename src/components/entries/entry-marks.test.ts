import { createElement as h, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { People } from '@/domain/people';
import { entryMarks } from './entry-marks';

const TODAY = '2026-12-05';
const PEOPLE: People = {
  active: [
    { id: 'u1', name: 'Viviane', color: null },
    { id: 'u2', name: 'Bruno', color: null },
  ],
  left: [],
};
const SOLO: People = { active: [{ id: 'u1', name: 'Bruno', color: null }], left: [] };
const base = {
  status: 'POSTED' as const,
  postedDate: '2026-12-02',
  beneficiaryId: null,
  beneficiaryName: null,
  recurringTemplateId: null,
  anticipatesId: null,
};
const text = (e: Parameters<typeof entryMarks>[0], people: People = PEOPLE) =>
  entryMarks(e, TODAY, people)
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
      text({
        ...base,
        beneficiaryId: 'u1',
        beneficiaryName: 'Viviane',
        recurringTemplateId: 't1',
        anticipatesId: 'x1',
      }),
    ).toEqual(['de Viviane', 'fixo', 'Paga antes do vencimento']);
  });

  it('agendado não diz "Paga antes do vencimento" ao mesmo tempo', () => {
    expect(text({ ...base, postedDate: '2026-12-28', anticipatesId: 'x1' })).toEqual(['Agendado para 28/12']);
  });

  it('com 1 pessoa, item sem dono não inventa "de"; o de quem saiu ganha o sufixo', () => {
    const solo: People = {
      active: [{ id: 'u2', name: 'Bruno', color: null }],
      left: [{ id: 'u1', name: 'Ana', color: null }],
    };
    expect(text(base, solo)).toEqual([]);
    expect(text({ ...base, beneficiaryId: 'u1', beneficiaryName: 'Ana' }, solo)).toEqual([
      'de Ana (saiu da Família)',
    ]);
    expect(text({ ...base, beneficiaryId: 'u2', beneficiaryName: 'Bruno' }, SOLO)).toEqual([]);
  });
});
