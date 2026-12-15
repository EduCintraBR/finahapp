/**
 * Aviso da Início (EDU-63) contra Postgres real (PGlite): quais contas e faturas entram, com o que falta pagar, a
 * partir de hoje e atravessando o fim do mês e do ano. Só leitura: a consulta não grava nada. Dados fictícios.
 */
import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnyDB } from '@/db/client';
import { listReminderItems } from '@/db/queries/reminders';
import { listInvoicesDue } from '@/db/queries/reports';
import { seed, seedConfigFromEnv } from '@/db/seed';
import { monthStart, type ISODate } from '@/domain/dates';
import { reminderGroups } from '@/domain/reminders';
import { createCardPurchase } from '@/server/card-purchases';
import { createCard } from '@/server/cards';
import type { ServiceCtx } from '@/server/context';
import { confirmPayment, createEntry } from '@/server/entries';
import { payInvoice } from '@/server/invoice-ops';
import { createLoan } from '@/server/loans';
import type { EntryInput } from '@/server/schemas';
import { freshDb, TEST_HOUSEHOLD_ID } from './helpers';

// virada de ano: hoje 30/12, as faturas "em breve" vão até 02/01
const TODAY = '2026-12-30';

let pg: PGlite;
let db: AnyDB;
let ctx: ServiceCtx;
let mercado: string;
let salario: string;

const q = async <T>(s: string, p: unknown[] = []) => (await pg.query<T>(s, p)).rows;

const entry = (over: Partial<EntryInput> = {}): EntryInput => ({
  kind: 'EXPENSE',
  amount: 10_000,
  description: 'Conta',
  categoryId: mercado,
  paymentMethod: 'BOLETO',
  date: TODAY,
  beneficiaryUserId: null,
  notes: null,
  paid: false,
  ...over,
});

beforeEach(async () => {
  ({ pg, db } = await freshDb());
  await seed(
    db,
    seedConfigFromEnv({
      SEED_USER1_NAME: 'Eduardo',
      SEED_USER1_EMAIL: 'eduardo@example.com',
      SEED_USER1_PASSWORD: 'senha-do-eduardo',
      SEED_USER2_NAME: 'Viviane',
      SEED_USER2_EMAIL: 'viviane@example.com',
      SEED_USER2_PASSWORD: 'senha-da-viviane',
      SEED_OPENING_BALANCE: '50.000,00',
      SEED_OPENING_BALANCE_DATE: '2026-10-01',
    }),
  );
  mercado = (await q<{ id: string }>(`select id from categories where name = 'Mercado'`))[0]!.id;
  salario = (await q<{ id: string }>(`select id from categories where name = 'Salário CLT'`))[0]!.id;
  const eduardo = (await q<{ id: string }>(`select id from users where name = 'Eduardo'`))[0]!.id;
  ctx = { db, userId: eduardo, householdId: TEST_HOUSEHOLD_ID, today: TODAY };
});

/** Cartão com 1 compra; a fatura ganha o vencimento pedido (fechamento 7 dias antes). */
async function invoiceDue(name: string, cents: number, dueDate: ISODate) {
  const { id: cardId } = await createCard(ctx, {
    name,
    issuer: name,
    last4: '1234',
    isAdditional: false,
    holderName: null,
    limitTotal: 1_000_000,
    closingDay: 1,
    dueDay: 8,
  });
  const { invoiceId } = await createCardPurchase(ctx, {
    cardId,
    amount: cents,
    installments: 1,
    description: 'Compra',
    categoryId: mercado,
    date: '2026-10-15',
    beneficiaryUserId: null,
    notes: null,
  });
  await q(
    `update invoices set due_date = $2::date, closing_date = $2::date - 7,
       reference_month = date_trunc('month', $2::date)::date where id = $1`,
    [invoiceId, dueDate],
  );
  return invoiceId;
}

describe('listReminderItems + reminderGroups: o aviso a partir de hoje', () => {
  it('contas de hoje e atrasadas, faturas até hoje + 3 dias, com o que falta pagar', async () => {
    // contas
    const { id: internet } = await createEntry(
      ctx,
      entry({ description: 'Internet', amount: 12_990, date: '2026-12-05' }),
    );
    const { id: luz } = await createEntry(ctx, entry({ description: 'Luz', amount: 15_000 }));
    // conta que ainda vai vencer: fora (só fatura avisa antes)
    await createEntry(ctx, entry({ description: 'Água', amount: 8_000, date: '2026-12-31' }));
    // receita atrasada: fora
    await createEntry(
      ctx,
      entry({ kind: 'INCOME', categoryId: salario, description: 'Salário', date: '2026-12-20' }),
    );
    // já paga: fora
    await createEntry(ctx, entry({ description: 'Mercado pago', paid: true, date: '2026-12-29' }));
    // pendente que recebeu baixa: continua com o vencimento, mas não está mais PENDING; fora
    const gas = await createEntry(ctx, entry({ description: 'Gás', amount: 9_000, date: '2026-12-10' }));
    const version = (
      await q<{ version: number }>(`select version from transactions where id = $1`, [gas.id])
    )[0]!.version;
    await confirmPayment(ctx, gas.id, version, { date: '2026-12-10', amount: 9_000 });
    // apagada: fora
    const { id: apagada } = await createEntry(ctx, entry({ description: 'Apagada', date: '2026-12-01' }));
    await q(`update transactions set deleted_at = now() where id = $1`, [apagada]);
    // empréstimo: a parcela de 30/11 atrasou e a de 30/12 vence hoje; as seguintes, fora
    await createLoan(ctx, {
      name: 'Empréstimo',
      lender: null,
      principal: 50_000,
      total: 60_000,
      installments: 6,
      receivedDate: '2026-10-10',
      firstDueDate: '2026-11-30',
      notes: null,
    });
    const installments = await q<{ id: string; due: string; cents: string }>(
      `select id, due_date::text as due, amount_cents::text as cents from transactions
        where loan_installment_number is not null and due_date <= $1 order by due_date`,
      [TODAY],
    );
    expect(installments.map((i) => i.due)).toEqual(['2026-11-30', '2026-12-30']);

    // faturas
    const itau = await invoiceDue('Itaú', 5_000, '2026-11-08'); // atrasada, sem pagamento
    const bradesco = await invoiceDue('Bradesco', 10_000, TODAY); // vence hoje, paga em parte
    await payInvoice(ctx, bradesco, { amount: 3_000, date: TODAY, paymentMethod: 'PIX' });
    const c6 = await invoiceDue('C6', 4_000, '2026-12-20'); // quitada: fora
    await payInvoice(ctx, c6, { amount: 4_000, date: TODAY, paymentMethod: 'PIX' });
    const nubank = await invoiceDue('Nubank', 8_000, '2027-01-02'); // + 3 dias, no ano seguinte: entra
    await invoiceDue('Inter', 9_000, '2027-01-03'); // + 4 dias: fora

    const items = await listReminderItems(db, TODAY);
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(internet)).toMatchObject({
      kind: 'bill',
      name: 'Internet',
      dueDate: '2026-12-05',
      cents: 12_990,
    });
    expect(byId.get(luz)).toMatchObject({ kind: 'bill', name: 'Luz', dueDate: TODAY, cents: 15_000 });
    expect(byId.get(itau)).toMatchObject({ kind: 'invoice', name: 'Fatura Itaú', cents: 5_000 });
    expect(byId.get(bradesco)).toMatchObject({ kind: 'invoice', name: 'Fatura Bradesco', cents: 7_000 });
    expect(byId.get(nubank)).toMatchObject({
      kind: 'invoice',
      name: 'Fatura Nubank',
      dueDate: '2027-01-02',
      cents: 8_000,
    });
    for (const i of installments)
      expect(byId.get(i.id)).toMatchObject({ kind: 'bill', cents: Number(i.cents) });
    // só isso: nada de receita, paga, apagada, conta futura, fatura quitada ou de + 4 dias
    expect(items).toHaveLength(7);

    const groups = reminderGroups(items, TODAY);
    expect(groups.map((g) => [g.key, g.title, g.tag])).toEqual([
      ['late', '2 contas e 1 fatura', 'Atrasadas'],
      ['today', '2 contas e 1 fatura', 'Vencem hoje'],
      ['soon', 'Fatura Nubank', 'Vence 02/01'],
    ]);
    const [p1, p2] = installments.map((i) => Number(i.cents));
    expect(groups.map((g) => g.totalCents)).toEqual([5_000 + p1! + 12_990, 15_000 + p2! + 7_000, 8_000]);
    expect(groups[0]!.items.map((i) => i.dueDate)).toEqual(['2026-11-08', '2026-11-30', '2026-12-05']);

    // listInvoicesDue(dezembro) para no fim do mês e perderia a de 02/01 (por isso o aviso tem a própria consulta)
    expect((await listInvoicesDue(db, monthStart(TODAY), TODAY)).map((i) => i.id)).not.toContain(nubank);
  });

  it('virada de mês: hoje 30/11, a fatura de 03/12 entra e a de 04/12 não', async () => {
    const today = '2026-11-30';
    const in3 = await invoiceDue('Nubank', 8_000, '2026-12-03');
    await invoiceDue('Inter', 9_000, '2026-12-04');
    const groups = reminderGroups(await listReminderItems(db, today), today);
    expect(groups.map((g) => [g.key, g.title, g.tag, g.totalCents])).toEqual([
      ['soon', 'Fatura Nubank', 'Vence 03/12', 8_000],
    ]);
    expect(groups[0]!.items[0]!.id).toBe(in3);
  });

  it('nada a avisar: nenhuma linha, e a consulta não grava nada', async () => {
    await createEntry(ctx, entry({ description: 'Água', date: '2026-12-31' }));
    const count = async () =>
      (
        await q<{ n: string }>(
          `select (select count(*) from transactions) + (select count(*) from audit_log) as n`,
        )
      )[0]!.n;
    const before = await count();
    expect(reminderGroups(await listReminderItems(db, TODAY), TODAY)).toEqual([]);
    expect(await count()).toBe(before);
  });
});
