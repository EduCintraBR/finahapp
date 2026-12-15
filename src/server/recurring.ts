/**
 * Templates de fixos / recorrentes / receitas previstas e geração de ocorrências (SPEC §4).
 * Regras puras em src/domain/recurring/occurrences.ts; aqui só banco + transação + audit_log.
 */
import { and, eq, gt, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { AnyDB } from '@/db/client';
import { categories, recurringTemplates, transactions } from '@/db/schema';
import { compareDates, dateInMonth, type ISODate, monthStart } from '@/domain/dates';
import { isLeft } from '@/domain/people';
import {
  cardChargesDue,
  occurrenceKey,
  planChangeFrom,
  planOccurrences,
} from '@/domain/recurring/occurrences';
import { createSubscriptionCharge } from './card-purchases';
import { loadCard } from './cards';
import { audit } from './audit';
import { errorCode } from './error-code';
import { type ServiceCtx, type Tx, UserError } from './context';
import { getPrimaryAccount } from './entries';
import { checkPerson } from './people';
import type { ChangeFromInput, TemplateInput } from './schemas';

type TemplateRow = typeof recurringTemplates.$inferSelect;

/** Resultado de um gerador: quantos itens criou e quantos deram erro (os outros seguem). */
export type GenerationResult = { created: number; failed: number };

async function checkCategoryKind(tx: Tx, categoryId: string, kind: 'INCOME' | 'EXPENSE') {
  const [cat] = await tx
    .select({ kind: categories.kind })
    .from(categories)
    .where(eq(categories.id, categoryId));
  if (!cat) throw new UserError('Categoria não encontrada.');
  if (cat.kind !== kind) {
    throw new UserError(
      kind === 'INCOME' ? 'Escolha uma categoria de receita.' : 'Escolha uma categoria de despesa.',
    );
  }
}

export async function createTemplate(ctx: ServiceCtx, input: TemplateInput): Promise<{ id: string }> {
  if (input.endMonth && compareDates(input.endMonth, input.startMonth) < 0) {
    throw new UserError('O último mês não pode ser antes do primeiro.');
  }
  const id = await ctx.db.transaction(async (tx) => {
    const account = await getPrimaryAccount(tx);
    await checkCategoryKind(tx, input.categoryId, input.direction);
    await checkPerson(ctx, tx, input.beneficiaryUserId);
    const target = await templateTarget(tx, input, input.direction, account.id);
    const [row] = await tx
      .insert(recurringTemplates)
      .values({
        type: input.type,
        direction: input.direction,
        description: input.description,
        categoryId: input.categoryId,
        expectedAmountCents: input.amount,
        dayOfMonth: input.dayOfMonth,
        paymentMethod: input.paymentMethod,
        ...target,
        startMonth: input.startMonth,
        endMonth: input.endMonth,
        beneficiaryUserId: input.beneficiaryUserId,
        createdByUserId: ctx.userId,
      })
      .returning();
    await audit(tx, {
      userId: ctx.userId,
      entity: 'recurring_templates',
      entityId: row!.id,
      action: 'CREATE',
      after: row,
    });
    return row!.id;
  });
  await generateOccurrences(ctx.db, ctx.today);
  return { id };
}

/** D33: assinatura no cartão só como despesa, num cartão ativo; o resto sai da conta principal. */
async function templateTarget(
  tx: Tx,
  input: { paymentMethod: string; creditCardId: string | null },
  direction: 'INCOME' | 'EXPENSE',
  accountId: string | null,
) {
  if (input.paymentMethod !== 'CREDIT_CARD') return { bankAccountId: accountId, creditCardId: null };
  if (direction !== 'EXPENSE') throw new UserError('Receita não pode ser no cartão de crédito.');
  if (!input.creditCardId) throw new UserError('Escolha o cartão da assinatura.');
  const card = await loadCard(tx, input.creditCardId);
  if (card.kind === 'STORE_CREDIT')
    throw new UserError('Assinatura no crediário ainda não é possível: escolha um cartão.');
  return { bankAccountId: null, creditCardId: card.id };
}

async function loadTemplate(tx: Tx, id: string): Promise<TemplateRow> {
  const [t] = await tx.select().from(recurringTemplates).where(eq(recurringTemplates.id, id)).for('update');
  if (!t) throw new UserError('Lançamento fixo não encontrado.');
  return t;
}

/** Ocorrências pendentes (não deletadas) do template a partir de um mês. */
const pendingFrom = (templateId: string, month: ISODate) =>
  and(
    eq(transactions.recurringTemplateId, templateId),
    eq(transactions.status, 'PENDING'),
    isNull(transactions.deletedAt),
    gte(transactions.occurrenceMonth, month),
  );

/**
 * "Alterar a partir de" (D21). Valores novos valem do mês escolhido em diante;
 * ocorrências já pagas nunca mudam.
 */
export async function changeTemplateFrom(ctx: ServiceCtx, id: string, input: ChangeFromInput) {
  const result = await ctx.db.transaction(async (tx) => {
    const old = await loadTemplate(tx, id);
    if (!old.isActive) throw new UserError('Este lançamento fixo está encerrado.');
    const plan = planChangeFrom(old, input.effectiveMonth);
    if ('error' in plan) throw new UserError(plan.error);
    await checkCategoryKind(tx, input.categoryId, old.direction);
    await checkPerson(ctx, tx, input.beneficiaryUserId, old.beneficiaryUserId);
    if ((input.paymentMethod === 'CREDIT_CARD') !== (old.paymentMethod === 'CREDIT_CARD')) {
      throw new UserError('Para trocar entre conta e cartão, encerre este lançamento fixo e cadastre outro.');
    }
    const target = await templateTarget(tx, input, old.direction, old.bankAccountId);

    const values = {
      ...target,
      type: input.type,
      description: input.description,
      categoryId: input.categoryId,
      expectedAmountCents: input.amount,
      dayOfMonth: input.dayOfMonth,
      paymentMethod: input.paymentMethod,
      beneficiaryUserId: input.beneficiaryUserId,
    };

    let targetId = id;
    if (plan.mode === 'IN_PLACE') {
      const [updated] = await tx
        .update(recurringTemplates)
        .set(values)
        .where(eq(recurringTemplates.id, id))
        .returning();
      await audit(tx, {
        userId: ctx.userId,
        entity: 'recurring_templates',
        entityId: id,
        action: 'UPDATE',
        before: old,
        after: updated,
      });
    } else {
      await tx
        .update(recurringTemplates)
        .set({ endMonth: plan.oldEndMonth })
        .where(eq(recurringTemplates.id, id));
      const [created] = await tx
        .insert(recurringTemplates)
        .values({
          ...values,
          direction: old.direction,
          startMonth: plan.newStartMonth,
          endMonth: old.endMonth,
          createdByUserId: ctx.userId,
        })
        .returning();
      targetId = created!.id;
      await audit(tx, {
        userId: ctx.userId,
        entity: 'recurring_templates',
        entityId: id,
        action: 'CHANGE_FROM',
        before: old,
        after: { endMonth: plan.oldEndMonth, replacedBy: targetId },
      });
      await audit(tx, {
        userId: ctx.userId,
        entity: 'recurring_templates',
        entityId: targetId,
        action: 'CREATE',
        after: created,
      });
    }

    // Pendentes a partir do mês da mudança passam a seguir os valores novos (e o template novo).
    const affected = await tx
      .select()
      .from(transactions)
      .where(pendingFrom(id, input.effectiveMonth))
      .for('update');
    for (const occ of affected) {
      const dueDate = dateInMonth(occ.occurrenceMonth!, input.dayOfMonth);
      const [updated] = await tx
        .update(transactions)
        .set({
          recurringTemplateId: targetId,
          description: input.description,
          categoryId: input.categoryId,
          amountCents: input.amount,
          paymentMethod: input.paymentMethod,
          beneficiaryUserId: input.beneficiaryUserId,
          dueDate,
          transactionDate: dueDate,
          version: sql`${transactions.version} + 1`,
        })
        .where(eq(transactions.id, occ.id))
        .returning();
      await audit(tx, {
        userId: ctx.userId,
        entity: 'transactions',
        entityId: occ.id,
        action: 'UPDATE',
        before: occ,
        after: updated,
      });
    }

    // Já pagas/canceladas desses meses só trocam de template (valores intactos), para o novo
    // template não gerar uma segunda conta num mês que já tem a sua.
    if (plan.mode === 'SPLIT') {
      const moved = await tx
        .update(transactions)
        .set({ recurringTemplateId: targetId, version: sql`${transactions.version} + 1` })
        .where(
          and(
            eq(transactions.recurringTemplateId, id),
            isNull(transactions.deletedAt),
            gte(transactions.occurrenceMonth, input.effectiveMonth),
            ne(transactions.status, 'PENDING'),
          ),
        )
        .returning({ id: transactions.id });
      for (const m of moved) {
        await audit(tx, {
          userId: ctx.userId,
          entity: 'transactions',
          entityId: m.id,
          action: 'UPDATE',
          after: { recurringTemplateId: targetId, reason: 'alterar a partir de' },
        });
      }
    }
    return { id: targetId };
  });
  await generateOccurrences(ctx.db, ctx.today);
  return result;
}

/**
 * Encerra o template: `lastMonth` é o último mês com ocorrência. Pendentes depois dele são
 * canceladas. Encerrar antes do início desativa o template.
 */
/**
 * "Tirar o nome" (EDU-107): o fixo ativo de quem saiu da Família passa a gerar as próximas contas sem pessoa
 * (com 2 pessoas, "Casal"). Contas já geradas não mudam. Quem saiu vem da Família da sessão (`ctx.people`).
 */
export async function clearLeftPerson(ctx: ServiceCtx, id: string) {
  if (!ctx.people) throw new Error('Contexto sem pessoas da Família.');
  const people = await ctx.people();
  return ctx.db.transaction(async (tx) => {
    const old = await loadTemplate(tx, id);
    const ended =
      !old.isActive || (old.endMonth !== null && compareDates(old.endMonth, monthStart(ctx.today)) < 0);
    if (ended) throw new UserError('Este lançamento fixo está encerrado.');
    if (old.beneficiaryUserId === null) return; // já sem pessoa (dois toques, outra aba)
    if (!isLeft(people, old.beneficiaryUserId))
      throw new UserError('Este lançamento fixo não é de quem saiu.');
    const [updated] = await tx
      .update(recurringTemplates)
      .set({ beneficiaryUserId: null })
      .where(eq(recurringTemplates.id, id))
      .returning();
    await audit(tx, {
      userId: ctx.userId,
      entity: 'recurring_templates',
      entityId: id,
      action: 'UPDATE',
      before: old,
      after: updated,
    });
  });
}

export async function endTemplate(ctx: ServiceCtx, id: string, lastMonth: ISODate) {
  return ctx.db.transaction(async (tx) => {
    const old = await loadTemplate(tx, id);
    const beforeStart = compareDates(lastMonth, old.startMonth) < 0;
    const [updated] = await tx
      .update(recurringTemplates)
      .set(beforeStart ? { isActive: false } : { endMonth: lastMonth })
      .where(eq(recurringTemplates.id, id))
      .returning();
    await audit(tx, {
      userId: ctx.userId,
      entity: 'recurring_templates',
      entityId: id,
      action: 'END',
      before: old,
      after: updated,
    });

    const after = await tx
      .update(transactions)
      .set({ status: 'CANCELLED', version: sql`${transactions.version} + 1` })
      .where(
        and(
          eq(transactions.recurringTemplateId, id),
          eq(transactions.status, 'PENDING'),
          isNull(transactions.deletedAt),
          beforeStart ? undefined : gt(transactions.occurrenceMonth, lastMonth),
        ),
      )
      .returning({ id: transactions.id });
    for (const t of after) {
      await audit(tx, {
        userId: ctx.userId,
        entity: 'transactions',
        entityId: t.id,
        action: 'CANCEL',
        after: { reason: 'template encerrado' },
      });
    }
  });
}

/**
 * Exclui o fixo e o que ele ainda não gerou de dinheiro (D63): o modelo some da lista e as contas dele que não foram
 * pagas (pendentes e canceladas) saem do histórico (delete lógico). As contas já pagas, e as compras de assinatura já
 * lançadas no cartão, são dinheiro que de fato saiu: ficam no extrato e no saldo, só deixam de apontar para o fixo.
 * Nada muda no saldo, e o antes/depois vai para o histórico de alterações.
 */
export async function deleteTemplate(ctx: ServiceCtx, id: string) {
  return ctx.db.transaction(async (tx) => {
    const old = await loadTemplate(tx, id);
    const occurrences = await tx
      .select({ id: transactions.id, status: transactions.status })
      .from(transactions)
      .where(and(eq(transactions.recurringTemplateId, id), isNull(transactions.deletedAt)));
    const unpaid = occurrences.filter((o) => o.status === 'PENDING' || o.status === 'CANCELLED');
    const kept = occurrences.filter((o) => o.status !== 'PENDING' && o.status !== 'CANCELLED');
    if (unpaid.length > 0) {
      await tx
        .update(transactions)
        .set({ deletedAt: new Date(), version: sql`${transactions.version} + 1` })
        .where(
          inArray(
            transactions.id,
            unpaid.map((o) => o.id),
          ),
        );
    }
    // o par (template, mês) só vale junto: solta as pagas do fixo antes de apagar o modelo
    await tx
      .update(transactions)
      .set({ recurringTemplateId: null, occurrenceMonth: null, version: sql`${transactions.version} + 1` })
      .where(eq(transactions.recurringTemplateId, id));
    await tx.delete(recurringTemplates).where(eq(recurringTemplates.id, id));
    await audit(tx, {
      userId: ctx.userId,
      entity: 'recurring_templates',
      entityId: id,
      action: 'DELETE',
      before: {
        template: old,
        removedOccurrenceIds: unpaid.map((o) => o.id),
        keptTransactionIds: kept.map((o) => o.id),
      },
    });
    return { removed: unpaid.length, kept: kept.length };
  });
}

/**
 * Materializa o que falta (D17, D33). Idempotente: pode rodar no worker e ao abrir o app ao
 * mesmo tempo — o índice único (template, mês) garante uma ocorrência por mês.
 *  - template da conta → transaction PENDING no vencimento;
 *  - assinatura no cartão → compra à vista no dia da cobrança (quando o dia chega).
 * Cada item roda num savepoint: um erro (que não seja a duplicidade esperada) fica só naquele item, é contado em
 * `failed` e os outros seguem.
 */
export async function generateOccurrences(db: AnyDB, today: ISODate): Promise<GenerationResult> {
  return db.transaction(async (tx) => {
    const none = { created: 0, failed: 0 };
    const account = await getPrimaryAccount(tx).catch(() => null);
    if (!account) return none;
    const templates = await tx.select().from(recurringTemplates).where(eq(recurringTemplates.isActive, true));
    if (templates.length === 0) return none;

    const existingRows = await tx
      .select({ templateId: transactions.recurringTemplateId, month: transactions.occurrenceMonth })
      .from(transactions)
      .where(
        and(
          inArray(
            transactions.recurringTemplateId,
            templates.map((t) => t.id),
          ),
          isNull(transactions.deletedAt),
        ),
      );
    const existing = new Set(existingRows.map((r) => occurrenceKey(r.templateId!, r.month!)));
    const byId = new Map(templates.map((t) => [t.id, t]));
    let created = 0;
    let failed = 0;

    const accountTemplates = templates.filter((t) => t.bankAccountId !== null);
    for (const p of planOccurrences(accountTemplates, existing, account.openingBalanceDate, today)) {
      const t = byId.get(p.templateId)!;
      try {
        // savepoint: o erro de um fixo não aborta a transação dos outros
        const row = await tx.transaction(async (sp) => {
          const [inserted] = await sp
            .insert(transactions)
            .values({
              kind: t.direction,
              status: 'PENDING',
              description: t.description,
              amountCents: t.expectedAmountCents,
              paymentMethod: t.paymentMethod,
              bankAccountId: t.bankAccountId,
              categoryId: t.categoryId,
              transactionDate: p.dueDate,
              dueDate: p.dueDate,
              recurringTemplateId: t.id,
              occurrenceMonth: p.occurrenceMonth,
              createdByUserId: t.createdByUserId,
              beneficiaryUserId: t.beneficiaryUserId,
              source: 'RECURRING',
            })
            .onConflictDoNothing()
            .returning({ id: transactions.id });
          if (inserted) {
            await audit(sp as unknown as Tx, {
              userId: null,
              entity: 'transactions',
              entityId: inserted.id,
              action: 'GENERATE',
              after: { templateId: t.id, occurrenceMonth: p.occurrenceMonth, dueDate: p.dueDate },
            });
          }
          return inserted;
        });
        if (row) created++;
      } catch (err) {
        failed++;
        console.error(`[ocorrências] fixo ${t.id} não gerado em ${p.occurrenceMonth}: ${errorCode(err)}`);
      }
    }

    for (const t of templates.filter((x) => x.creditCardId !== null)) {
      let card: Awaited<ReturnType<typeof loadCard>>;
      try {
        card = await tx.transaction((sp) =>
          loadCard(sp as unknown as Tx, t.creditCardId!, { allowArchived: true }),
        );
      } catch (err) {
        failed++;
        console.error(`[ocorrências] assinatura ${t.id}: cartão não carregado: ${errorCode(err)}`);
        continue;
      }
      if (card.archivedAt) continue;
      for (const c of cardChargesDue(t, account.openingBalanceDate, today)) {
        if (existing.has(occurrenceKey(t.id, c.month))) continue;
        try {
          // savepoint: se outra execução gerou ao mesmo tempo, o índice único barra só esta cobrança;
          // outro erro fica só nesta cobrança
          await tx.transaction(async (sp) => {
            await createSubscriptionCharge(
              sp as unknown as Tx,
              { db: sp as unknown as AnyDB, userId: t.createdByUserId, today },
              {
                card,
                templateId: t.id,
                month: c.month,
                chargeDate: c.chargeDate,
                description: t.description,
                amount: t.expectedAmountCents,
                categoryId: t.categoryId,
                beneficiaryUserId: t.beneficiaryUserId,
              },
            );
          });
          created++;
        } catch (err) {
          if (String((err as { cause?: unknown })?.cause ?? err).includes('tx_recurring_occurrence'))
            continue;
          failed++;
          console.error(`[ocorrências] assinatura ${t.id} não lançada em ${c.month}: ${errorCode(err)}`);
        }
      }
    }
    return { created, failed };
  });
}
