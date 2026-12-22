import { expect, it } from 'vitest';
import type { People } from '@/domain/people';
import { entryListQuery, parseEntryFilters } from './entry-filters';

const ANA = '00000000-0000-4000-8000-00000000000a';
const BIA = '00000000-0000-4000-8000-00000000000b';
const couple: People = {
  active: [
    { id: ANA, name: 'Ana', color: null },
    { id: BIA, name: 'Bia', color: null },
  ],
  left: [],
};
const solo: People = { active: [{ id: ANA, name: 'Ana', color: null }], left: [] };
const NONE = {
  kind: undefined,
  status: undefined,
  categoryId: undefined,
  paymentMethod: undefined,
  createdBy: undefined,
  beneficiary: undefined,
  q: undefined,
};

it('lê os filtros da URL', () => {
  expect(
    parseEntryFilters(
      {
        tipo: 'EXPENSE',
        status: 'PENDING',
        categoria: ANA,
        meio: 'PIX',
        lancou: BIA,
        dequem: 'casal',
        q: 'luz',
      },
      couple,
    ),
  ).toEqual({
    kind: 'EXPENSE',
    status: 'PENDING',
    categoryId: ANA,
    paymentMethod: 'PIX',
    createdBy: BIA,
    beneficiary: 'casal',
    q: 'luz',
  });
});

it('valor inválido, repetido ou vazio é ignorado; a busca para em 100 letras', () => {
  expect(
    parseEntryFilters(
      {
        tipo: 'TRANSFER_IN',
        status: ['PENDING', 'POSTED'],
        categoria: "' or 1=1",
        meio: 'CREDIT_CARD',
        q: '',
      },
      couple,
    ),
  ).toEqual(NONE);
  expect(parseEntryFilters({ q: 'a'.repeat(300) }, couple).q).toHaveLength(100);
});

it('com 1 pessoa, filtro de pessoa de um favorito antigo não vale', () => {
  expect(parseEntryFilters({ lancou: ANA, dequem: 'casal' }, solo)).toEqual(NONE);
});

it('os atrasados de antes entram no mês, menos quando só os pagos foram pedidos (D72)', () => {
  const q = (status?: string) =>
    entryListQuery(parseEntryFilters({ status }, couple), '2026-12-01', '2026-12-10').overdueAsOf;
  expect([q(), q('PENDING'), q('POSTED')]).toEqual(['2026-12-10', '2026-12-10', undefined]);
});
