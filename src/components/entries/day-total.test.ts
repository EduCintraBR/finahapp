import { describe, expect, it } from 'vitest';
import type { EntryRow } from '@/db/queries/entries';
import { dayTotal } from './day-total';

const today = '2026-12-10';
const row = (over: Partial<EntryRow>): EntryRow =>
  ({ status: 'POSTED', postedDate: '2026-12-10', amountCents: 0, kind: 'EXPENSE', ...over }) as EntryRow;
const pending = (over: Partial<EntryRow>) => row({ status: 'PENDING', postedDate: null, ...over });

describe('dayTotal (totais do dia no extrato)', () => {
  it('só realizado: ajuste e transferência de entrada somam (Padaria −30 + Ajuste +500 = +470)', () => {
    expect(
      dayTotal([row({ amountCents: 3_000 }), row({ kind: 'ADJUSTMENT_IN', amountCents: 50_000 })], today),
    ).toEqual({ realized: 47_000, planned: null });
    expect(
      dayTotal([row({ amountCents: 3_000 }), row({ kind: 'TRANSFER_IN', amountCents: 10_000 })], today)
        ?.realized,
    ).toBe(7_000);
    expect(
      dayTotal(
        [row({ kind: 'ADJUSTMENT_OUT', amountCents: 1_000 }), row({ kind: 'INCOME', amountCents: 5_000 })],
        today,
      )?.realized,
    ).toBe(4_000);
  });

  it('misto: o realizado soma só o que aconteceu e o previsto soma tudo (pendente e agendado inclusos)', () => {
    const items = [
      row({ amountCents: 56_764 }),
      pending({ kind: 'INCOME', amountCents: 520_000 }),
      pending({ amountCents: 1_000 }),
      row({ postedDate: '2026-12-20', amountCents: 9_900 }), // agendado
    ];
    expect(dayTotal(items, today)).toEqual({ realized: -56_764, planned: 520_000 - 56_764 - 1_000 - 9_900 });
  });

  it('só pendente: só o previsto', () => {
    expect(dayTotal([pending({ amountCents: 145_000 }), pending({ amountCents: 151_000 })], today)).toEqual({
      realized: null,
      planned: -296_000,
    });
  });

  it('com menos de 2 itens ativos, nada; cancelado e substituído não contam', () => {
    expect(dayTotal([row({ amountCents: 1_000 })], today)).toBeNull();
    const items = [
      row({ amountCents: 1_000 }),
      row({ amountCents: 2_000 }),
      row({ status: 'CANCELLED', amountCents: 99_999 }),
      row({ status: 'ANTICIPATED', amountCents: 88_888 }),
    ];
    expect(dayTotal(items, today)).toEqual({ realized: -3_000, planned: null });
  });
});
