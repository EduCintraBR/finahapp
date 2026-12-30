import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { overdueCutoff } from '@/domain/account/rules';
import { monthEnd, monthStart, type ISODate } from '@/domain/dates';
import type { AnyDB } from '../client';
import { categoryIconSql, categoryLabelSql, parentCategory } from './category-label';
import {
  balanceCheckpoints,
  categories,
  installmentPlans,
  recurringTemplates,
  transactions,
  users,
} from '../schema';

/** Data que define em que dia/mês o lançamento aparece no extrato: paga → posted; pendente → vencimento. */
const effectiveDate = sql<string>`coalesce(${transactions.postedDate}, ${transactions.dueDate}, ${transactions.transactionDate})`;

const createdBy = alias(users, 'created_by');
const beneficiary = alias(users, 'beneficiary');

const entryColumns = {
  id: transactions.id,
  kind: transactions.kind,
  status: transactions.status,
  description: transactions.description,
  notes: transactions.notes,
  amountCents: transactions.amountCents,
  estimatedAmountCents: transactions.estimatedAmountCents,
  paymentMethod: transactions.paymentMethod,
  creditCardId: transactions.creditCardId,
  categoryId: transactions.categoryId,
  categoryName: categoryLabelSql,
  categoryIcon: categoryIconSql,
  date: effectiveDate,
  transactionDate: transactions.transactionDate,
  dueDate: transactions.dueDate,
  postedDate: transactions.postedDate,
  recurringTemplateId: transactions.recurringTemplateId,
  loanId: transactions.loanId,
  benefitWalletId: transactions.benefitWalletId,
  fundingForId: transactions.fundingForTransactionId,
  anticipatesId: transactions.anticipatesTransactionId,
  occurrenceMonth: transactions.occurrenceMonth,
  source: transactions.source,
  version: transactions.version,
  createdById: transactions.createdByUserId,
  createdByName: createdBy.name,
  createdByColor: createdBy.color,
  beneficiaryId: transactions.beneficiaryUserId,
  beneficiaryName: beneficiary.name,
};

const baseSelect = (db: AnyDB) =>
  db
    .select(entryColumns)
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .leftJoin(parentCategory, eq(parentCategory.id, categories.parentId))
    .innerJoin(createdBy, eq(createdBy.id, transactions.createdByUserId))
    .leftJoin(beneficiary, eq(beneficiary.id, transactions.beneficiaryUserId));

export type EntryFilters = {
  month: ISODate;
  kind?: 'INCOME' | 'EXPENSE' | undefined;
  status?: 'POSTED' | 'PENDING' | undefined;
  categoryId?: string | undefined;
  paymentMethod?: string | undefined;
  createdBy?: string | undefined;
  /** id do usuário, ou 'casal' para gastos sem beneficiário */
  beneficiary?: string | undefined;
  q?: string | undefined;
  /**
   * Hoje: traz também os pendentes atrasados de meses anteriores, ainda sem baixa (D72), para a lista bater com o
   * A pagar / A receber do mês. Sem isso, só o que tem data no mês.
   */
  overdueAsOf?: ISODate | undefined;
};

/** Extrato da conta no mês (sem cancelados nem deletados). */
export async function listEntries(db: AnyDB, f: EntryFilters) {
  const inMonth = sql`${effectiveDate} between ${monthStart(f.month)} and ${monthEnd(f.month)}`;
  const where: (SQL | undefined)[] = [
    isNotNull(transactions.bankAccountId),
    isNull(transactions.deletedAt),
    ne(transactions.status, 'CANCELLED'),
    f.overdueAsOf
      ? or(
          inMonth,
          and(
            eq(transactions.status, 'PENDING'),
            lt(transactions.dueDate, overdueCutoff(f.month, f.overdueAsOf)),
          ),
        )
      : inMonth,
    f.kind ? eq(transactions.kind, f.kind) : undefined,
    f.status ? eq(transactions.status, f.status) : undefined,
    // categoria-mãe inclui as subcategorias (D74); subcategoria filtra só ela
    f.categoryId
      ? inArray(
          transactions.categoryId,
          sql`(select c.id from categories c where c.id = ${f.categoryId} or c.parent_id = ${f.categoryId})`,
        )
      : undefined,
    f.paymentMethod
      ? eq(transactions.paymentMethod, f.paymentMethod as (typeof transactions.$inferSelect)['paymentMethod'])
      : undefined,
    f.createdBy ? eq(transactions.createdByUserId, f.createdBy) : undefined,
    f.beneficiary === 'casal'
      ? isNull(transactions.beneficiaryUserId)
      : f.beneficiary
        ? eq(transactions.beneficiaryUserId, f.beneficiary)
        : undefined,
    f.q ? ilike(transactions.description, `%${f.q.replace(/[%_\\]/g, '\\$&')}%`) : undefined,
  ];
  return baseSelect(db)
    .where(and(...where))
    .orderBy(desc(effectiveDate), desc(transactions.createdAt));
}

export type EntryRow = Awaited<ReturnType<typeof listEntries>>[number];

/** Pendentes do mês, incluindo os atrasados de meses anteriores ainda sem baixa (D72), por vencimento. */
export async function listPending(db: AnyDB, month: ISODate, today: ISODate) {
  // D72: o que vence no mês e o atrasado de antes (pendingCountsInMonth); em mês futuro, não o que ainda vai vencer antes dele
  const overdueBefore = overdueCutoff(month, today);
  return baseSelect(db)
    .where(
      and(
        isNotNull(transactions.bankAccountId),
        isNull(transactions.deletedAt),
        eq(transactions.status, 'PENDING'),
        lte(transactions.dueDate, monthEnd(month)),
        or(gte(transactions.dueDate, monthStart(month)), lt(transactions.dueDate, overdueBefore)),
      ),
    )
    .orderBy(asc(transactions.dueDate), asc(transactions.description));
}

/** Plano de uma compra no cartão (o lançamento abre na tela do cartão). */
export async function planIdOfTransaction(db: AnyDB, transactionId: string) {
  const [p] = await db
    .select({ id: installmentPlans.id })
    .from(installmentPlans)
    .where(eq(installmentPlans.transactionId, transactionId));
  return p?.id ?? null;
}

export async function getEntry(db: AnyDB, id: string) {
  const [row] = await baseSelect(db).where(and(eq(transactions.id, id), isNull(transactions.deletedAt)));
  return row ?? null;
}

/**
 * Pagamento antecipado (D70): o outro lado do vínculo. Da conta original (ANTICIPATED) devolve o pagamento; do
 * pagamento devolve a conta original (vencimento e valor previstos).
 */
export async function getAnticipationLink(
  db: AnyDB,
  entry: { id: string; status: string; anticipatesId: string | null },
) {
  const cols = {
    id: transactions.id,
    description: transactions.description,
    amountCents: transactions.amountCents,
    dueDate: transactions.dueDate,
    postedDate: transactions.postedDate,
  };
  if (entry.anticipatesId) {
    const [parent] = await db
      .select(cols)
      .from(transactions)
      .where(and(eq(transactions.id, entry.anticipatesId), isNull(transactions.deletedAt)));
    return parent ? { role: 'payment' as const, other: parent } : null;
  }
  if (entry.status === 'ANTICIPATED') {
    const [payment] = await db
      .select(cols)
      .from(transactions)
      .where(and(eq(transactions.anticipatesTransactionId, entry.id), isNull(transactions.deletedAt)));
    return payment ? { role: 'original' as const, other: payment } : null;
  }
  return null;
}

export async function listTemplates(db: AnyDB) {
  return templateSelect(db).orderBy(asc(recurringTemplates.dayOfMonth), asc(recurringTemplates.description));
}

export type TemplateRow = Awaited<ReturnType<typeof listTemplates>>[number];

export async function getTemplate(db: AnyDB, id: string) {
  const rows = await templateSelect(db).where(eq(recurringTemplates.id, id));
  return rows[0] ?? null;
}

const templateSelect = (db: AnyDB) =>
  db
    .select({
      id: recurringTemplates.id,
      type: recurringTemplates.type,
      direction: recurringTemplates.direction,
      description: recurringTemplates.description,
      amountCents: recurringTemplates.expectedAmountCents,
      dayOfMonth: recurringTemplates.dayOfMonth,
      paymentMethod: recurringTemplates.paymentMethod,
      creditCardId: recurringTemplates.creditCardId,
      startMonth: recurringTemplates.startMonth,
      endMonth: recurringTemplates.endMonth,
      isActive: recurringTemplates.isActive,
      categoryId: recurringTemplates.categoryId,
      categoryName: categories.name,
      beneficiaryUserId: recurringTemplates.beneficiaryUserId,
    })
    .from(recurringTemplates)
    .innerJoin(categories, eq(categories.id, recurringTemplates.categoryId));

/** Ocorrências de um conjunto de templates (histórico na tela do fixo). */
export async function listOccurrences(db: AnyDB, templateIds: string[]) {
  if (templateIds.length === 0) return [];
  return baseSelect(db)
    .where(and(inArray(transactions.recurringTemplateId, templateIds), isNull(transactions.deletedAt)))
    .orderBy(desc(transactions.occurrenceMonth));
}

export async function listCheckpoints(db: AnyDB, limit = 12) {
  return db
    .select({
      id: balanceCheckpoints.id,
      date: balanceCheckpoints.checkpointDate,
      statementCents: balanceCheckpoints.statementBalanceCents,
      computedCents: balanceCheckpoints.computedBalanceCents,
      adjustmentTransactionId: balanceCheckpoints.adjustmentTransactionId,
      createdById: balanceCheckpoints.createdByUserId,
      createdByName: users.name,
    })
    .from(balanceCheckpoints)
    .innerJoin(users, eq(users.id, balanceCheckpoints.createdByUserId))
    .orderBy(desc(balanceCheckpoints.checkpointDate))
    .limit(limit);
}
