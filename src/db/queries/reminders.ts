/**
 * Itens do aviso da Início (EDU-63). Só leitura, sempre a partir de hoje (São Paulo), sem olhar o mês da tela: a janela
 * vai até hoje + 3 dias e atravessa o fim do mês (por isso não usa listInvoicesDue(mês)). Quem decide a linha de cada
 * item é a regra pura reminderGroups (src/domain/reminders.ts).
 */
import { sql } from 'drizzle-orm';
import type { ISODate } from '@/domain/dates';
import { reminderWindowEnd, type ReminderItem } from '@/domain/reminders';
import { centsFromDb } from '@/server/context';
import type { AnyDB } from '../client';
import { INVOICE_BALANCE_FROM, INVOICE_REMAINING_SQL, rows } from './reports';

export async function listReminderItems(db: AnyDB, today: ISODate): Promise<ReminderItem[]> {
  // contas: despesas pendentes da conta principal, não apagadas, que vencem até hoje (parcela de empréstimo entra;
  // receita, agendado e conta antecipada, não: só o status PENDING)
  const bills = await rows<{ id: string; name: string; due_date: string; cents: string }>(
    db,
    sql`select t.id, t.description as name, t.due_date::text as due_date, t.amount_cents as cents
        from transactions t
        where t.kind = 'EXPENSE' and t.status = 'PENDING' and t.deleted_at is null and t.bank_account_id is not null
          and t.due_date <= ${today}`,
  );
  // faturas: o "falta pagar" de sempre (INVOICE_REMAINING_SQL), > 0, com vencimento até hoje + 3 dias
  const invoices = await rows<{ id: string; card_name: string; due_date: string; cents: string }>(
    db,
    sql`select v.id, c.name as card_name, v.due_date::text as due_date, ${INVOICE_REMAINING_SQL} as cents
        from ${INVOICE_BALANCE_FROM}
        where v.due_date <= ${reminderWindowEnd(today)} and ${INVOICE_REMAINING_SQL} > 0`,
  );
  return [
    ...bills.map((b) => ({
      id: b.id,
      kind: 'bill' as const,
      name: b.name,
      dueDate: b.due_date,
      cents: centsFromDb(b.cents),
    })),
    ...invoices.map((v) => ({
      id: v.id,
      kind: 'invoice' as const,
      name: `Fatura ${v.card_name}`,
      dueDate: v.due_date,
      cents: centsFromDb(v.cents),
    })),
  ];
}
