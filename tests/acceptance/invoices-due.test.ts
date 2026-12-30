/**
 * Faturas com saldo a pagar no "A pagar" do mês (listInvoicesDue), contra Postgres real (PGlite) e sem datas fixas:
 * mesma janela do cashSummary (D72, overdueCutoff), Σ remainingCents = a parte de faturas do A pagar, ordem por
 * vencimento e depois nome do cartão.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyDB } from '@/db/client';
import { cashSummary, invoicesRemaining, listInvoicesDue } from '@/db/queries/reports';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { overdueCutoff, pendingCountsInMonth } from '@/domain/account/rules';
import {
  addMonths,
  dateInMonth,
  monthEnd,
  monthStart,
  today as getToday,
  type ISODate,
} from '@/domain/dates';
import { createCardPurchase } from '@/server/card-purchases';
import { createCard } from '@/server/cards';
import type { ServiceCtx } from '@/server/context';
import { payInvoice } from '@/server/invoice-ops';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

const TODAY = getToday();
const CUR = monthStart(TODAY);
const OPENING = addMonths(CUR, -4);

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let mercado: string;

const q = async <T = Record<string, unknown>>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Rodrigo',
      SEED_USER1_EMAIL: 'rodrigo@example.com',
      SEED_USER1_PASSWORD: 'senha-do-rodrigo',
      SEED_USER2_NAME: 'Tatiane',
      SEED_USER2_EMAIL: 'tatiane@example.com',
      SEED_USER2_PASSWORD: 'senha-da-tatiane',
      SEED_OPENING_BALANCE: '500,00',
      SEED_OPENING_BALANCE_DATE: OPENING,
    }),
  );
  mercado = (await q<{ id: string }>(`select id from categories where name = 'Mercado'`))[0]!.id;
  const rodrigo = (await q<{ id: string }>(`select id from users where name = 'Rodrigo'`))[0]!.id;
  ctx = { db, userId: rodrigo, householdId: TEST_HOUSEHOLD_ID, today: TODAY };
});

/** closingDay=1, dueDay=8: compra no dia 15 do mês M cai na fatura que fecha em 01/M+1 e vence em 08/M+1. */
async function card(name: string) {
  const { id } = await createCard(ctx, {
    name,
    issuer: name,
    last4: '1234',
    isAdditional: false,
    holderName: null,
    limitTotal: 1_000_000,
    closingDay: 1,
    dueDay: 8,
  });
  return id;
}

async function buy(cardId: string, amount: number, date: ISODate) {
  const { invoiceId } = await createCardPurchase(ctx, {
    cardId,
    amount,
    installments: 1,
    description: 'Compra',
    categoryId: mercado,
    date,
    beneficiaryUserId: null,
    notes: null,
  });
  return invoiceId;
}

describe('listInvoicesDue: faturas no A pagar do mês (D72)', () => {
  it('mesma janela e mesmos valores do A pagar do cashSummary no mês atual, passados e futuro', async () => {
    const months = [-3, -2, -1, 0, 1, 2].map((n) => addMonths(CUR, n));
    const baseline = new Map<ISODate, number>();
    for (const m of months) baseline.set(m, (await cashSummary(db, m, TODAY))!.outPendingCents);

    const nubank = await card('Nubank');
    const bradesco = await card('Bradesco');
    const inter = await card('Inter');

    // vencida há 2 meses, sem pagamento
    const overdue = await buy(nubank, 5_000, dateInMonth(addMonths(CUR, -3), 15));
    // do mês, paga em parte (entra com o resto)
    const partial = await buy(nubank, 10_000, dateInMonth(addMonths(CUR, -1), 15));
    await payInvoice(ctx, partial, { amount: 3_000, date: TODAY, paymentMethod: 'PIX' });
    // do mês, mesmo vencimento, outro cartão (desempate pelo nome) e sem pagamento
    const sameDay = await buy(bradesco, 2_000, dateInMonth(addMonths(CUR, -1), 15));
    // do mês, paga inteira (fora)
    const paid = await buy(inter, 4_000, dateInMonth(addMonths(CUR, -1), 15));
    await payInvoice(ctx, paid, { amount: 4_000, date: TODAY, paymentMethod: 'PIX' });
    // vence no mês seguinte
    const next = await buy(nubank, 8_000, TODAY);

    const due = new Map(
      (
        await q<{ id: string; due: string }>(
          `select id, due_date::text as due from invoices where id = any($1)`,
          [[overdue, partial, sameDay, paid, next]],
        )
      ).map((r) => [r.id, r.due]),
    );
    expect(due.get(overdue)).toBe(dateInMonth(addMonths(CUR, -2), 8));
    expect(due.get(partial)).toBe(dateInMonth(CUR, 8));
    expect(due.get(sameDay)).toBe(dateInMonth(CUR, 8));
    expect(due.get(paid)).toBe(dateInMonth(CUR, 8));
    expect(due.get(next)).toBe(dateInMonth(addMonths(CUR, 1), 8));

    // mês atual: a atrasada, depois as do mês por nome do cartão; a paga inteira e a do mês seguinte ficam fora
    expect(await listInvoicesDue(db, CUR, TODAY)).toEqual([
      { id: overdue, cardName: 'Nubank', dueDate: due.get(overdue), remainingCents: 5_000 },
      { id: sameDay, cardName: 'Bradesco', dueDate: due.get(sameDay), remainingCents: 2_000 },
      { id: partial, cardName: 'Nubank', dueDate: due.get(partial), remainingCents: 7_000 },
    ]);
    // passado em que a atrasada venceu: só ela
    expect((await listInvoicesDue(db, addMonths(CUR, -2), TODAY)).map((x) => x.id)).toEqual([overdue]);
    // antes de vencer: nada
    expect(await listInvoicesDue(db, addMonths(CUR, -3), TODAY)).toEqual([]);
    // mês seguinte: a que vence nele entra
    expect((await listInvoicesDue(db, addMonths(CUR, 1), TODAY)).map((x) => x.id)).toContain(next);

    const remaining = new Map([
      [overdue, 5_000],
      [partial, 7_000],
      [sameDay, 2_000],
      [next, 8_000],
    ]);
    for (const m of months) {
      const list = await listInvoicesDue(db, m, TODAY);
      // quem entra é exatamente o que a regra de pendentes do mês manda (D72)
      const expected = [...remaining.keys()].filter((id) => pendingCountsInMonth(due.get(id)!, m, TODAY));
      expect(list.map((x) => x.id).sort()).toEqual(expected.sort());
      expect(list.every((x) => x.remainingCents > 0)).toBe(true);
      expect(list.map((x) => x.id)).not.toContain(paid);

      const sum = list.reduce((s, x) => s + x.remainingCents, 0);
      expect(sum).toBe(expected.reduce((s, id) => s + remaining.get(id)!, 0));
      // = invoicesRemaining na janela do cashSummary
      expect(sum).toBe(await invoicesRemaining(db, monthStart(m), monthEnd(m), overdueCutoff(m, TODAY)));
      // = a parte de faturas do A pagar (o resto do A pagar não mudou com as compras e os pagamentos de hoje)
      const s = (await cashSummary(db, m, TODAY))!;
      expect(s.outPendingCents - baseline.get(m)!).toBe(sum);
    }
  });
});
