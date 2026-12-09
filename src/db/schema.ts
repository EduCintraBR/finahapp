/**
 * Finah — Controle Financeiro do Casal
 * Schema Drizzle ORM (PostgreSQL 16+)
 *
 * Convenções:
 *  - Dinheiro: SEMPRE em centavos, BIGINT com mode 'number' (seguro até 2^53 ≈ R$ 90 trilhões,
 *    e sem a dor de serializar BigInt em Server Components / JSON).
 *  - Datas de negócio: DATE com mode 'string' ('YYYY-MM-DD'). Nunca use timestamp para data de
 *    compra/vencimento: meia-noite em America/Sao_Paulo vira o dia anterior em UTC.
 *  - "Mês" (competência, referência de fatura, ocorrência de recorrente) = DATE do 1º dia do mês.
 *  - Saldos e limites NÃO são armazenados: são derivados de lançamentos imutáveis.
 *  - Valores em `transactions` são sempre positivos; a direção vem de `kind`.
 *    Valores em `invoice_items` são assinados (créditos/estornos negativos).
 */
import { sql } from 'drizzle-orm';
import {
  pgTable, pgEnum, uuid, text, varchar, boolean, smallint, integer, bigint, date,
  timestamp, jsonb, index, uniqueIndex, unique, check, primaryKey, type AnyPgColumn,
} from 'drizzle-orm/pg-core';

// ─────────────────────────── helpers ───────────────────────────
const money = (name: string) => bigint(name, { mode: 'number' });
const day = (name: string) => date(name, { mode: 'string' });
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date());
const deletedAt = () => timestamp('deleted_at', { withTimezone: true });
const pk = () => uuid('id').primaryKey().defaultRandom();

// ─────────────────────────── enums ───────────────────────────
export const bankAccountKind = pgEnum('bank_account_kind', ['CHECKING', 'SAVINGS', 'CASH_WALLET']);
export const categoryKind = pgEnum('category_kind', ['EXPENSE', 'INCOME']);

export const transactionKind = pgEnum('transaction_kind', [
  'INCOME',               // + caixa  | entra em relatórios de receita
  'EXPENSE',              // - caixa (ou cartão) | entra em Gasto Bruto e Gasto Mensal
  'INVOICE_PAYMENT',      // - caixa  | NÃO é gasto (as parcelas já são) → evita contagem dupla
  'ANTICIPATION_PAYMENT', // - caixa  | antecipação paga avulsa (fora da fatura); entra no Gasto Mensal
  'TRANSFER_IN',          // + caixa  | movimentação entre contas próprias
  'TRANSFER_OUT',         // - caixa
  'ADJUSTMENT_IN',        // + caixa  | acerto de saldo após conciliação
  'ADJUSTMENT_OUT',       // - caixa
]);
export const transactionStatus = pgEnum('transaction_status', [
  'PENDING', 'POSTED', 'CANCELLED',
  'ANTICIPATED', // conta paga em mês anterior ao do vencimento (D70): fica de registro; o dinheiro está no pagamento ligado
]);
export const paymentMethod = pgEnum('payment_method', [
  'PIX', 'DEBIT', 'CASH', 'BOLETO', 'BANK_TRANSFER', 'AUTO_DEBIT', 'CREDIT_CARD', 'OTHER',
  'BENEFIT_CARD', // cartão de benefícios (pré-pago): sai do saldo da carteira, não da conta (D65)
]);
export const entrySource = pgEnum('entry_source', [
  'MANUAL', 'BOT', 'IMPORT', 'RECURRING', 'SYSTEM',
  'ONBOARDING', // cadastro inicial de parcelamentos já em andamento
]);

export const recurringType = pgEnum('recurring_type', ['FIXED', 'RECURRING_VARIABLE']);
export const recurringDirection = pgEnum('recurring_direction', ['INCOME', 'EXPENSE']);

/** CARD = cartão de crédito; STORE_CREDIT = crediário de loja (D73), com ciclo próprio de fatura. */
export const creditKind = pgEnum('credit_kind', ['CARD', 'STORE_CREDIT']);
export const invoiceStatus = pgEnum('invoice_status', ['OPEN', 'CLOSED', 'PAID']);
export const installmentPlanStatus = pgEnum('installment_plan_status', [
  'ACTIVE', 'FINISHED', 'CANCELLED', 'FULLY_ANTICIPATED',
]);
export const invoiceItemKind = pgEnum('invoice_item_kind', [
  'INSTALLMENT',   // parcela (compra à vista = plano com 1 parcela)
  'ANTICIPATION',  // valor líquido de uma antecipação lançado na fatura
  'REFUND_CREDIT', // crédito de estorno (negativo)
  'ADJUSTMENT',    // acerto manual na fatura (pode ser + ou -)
]);
export const invoiceItemStatus = pgEnum('invoice_item_status', ['ACTIVE', 'ANTICIPATED', 'CANCELLED']);

export const anticipationSettlement = pgEnum('anticipation_settlement', ['ON_INVOICE', 'DIRECT_PAYMENT']);
export const refundMode = pgEnum('refund_mode', [
  'CREDIT_KEEP_INSTALLMENTS', // Modo A
  'CANCEL_PURCHASE',          // Modo B
]);

export const importKind = pgEnum('import_kind', ['BANK_STATEMENT', 'CARD_STATEMENT']);
export const importFormat = pgEnum('import_format', ['OFX', 'CSV']);
export const importBatchStatus = pgEnum('import_batch_status', ['PARSED', 'IN_REVIEW', 'COMPLETED', 'FAILED']);
export const importLineStatus = pgEnum('import_line_status', [
  'PENDING_REVIEW', 'MATCHED', 'CREATED', 'IGNORED',
]);

/** @deprecated: sai no T3 */
export const botMessageType = pgEnum('bot_message_type', ['TEXT', 'VOICE', 'COMMAND']);
/** @deprecated: sai no T3 */
export const botMessageStatus = pgEnum('bot_message_status', [
  'RECEIVED', 'PARSED', 'AWAITING_CONFIRMATION', 'CREATED', 'REJECTED', 'UNDONE', 'FAILED',
]);

// ─────────────────────────── users ───────────────────────────
export const users = pgTable('users', {
  id: pk(),
  name: varchar('name', { length: 80 }).notNull(),
  email: varchar('email', { length: 160 }).notNull().unique(),
  passwordHash: text('password_hash').notNull(),           // argon2id
  /** @deprecated: sai no T3 */
  telegramUserId: bigint('telegram_user_id', { mode: 'number' }).unique(),
  color: varchar('color', { length: 16 }),                 // badge "Ele/Ela" na UI
  // 2FA (TOTP, D64): segredos cifrados com AES-256-GCM (chave derivada do AUTH_SECRET); nunca em texto puro
  totpSecret: text('totp_secret'),                          // autenticador ativo
  totpPendingSecret: text('totp_pending_secret'),           // em cadastro (até confirmar o 1º código)
  totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true }),
  totpLastStep: bigint('totp_last_step', { mode: 'number' }), // último passo de 30 s aceito (sem reuso de código)
  recoveryCodeHashes: text('recovery_code_hashes').array().notNull().default(sql`'{}'::text[]`), // uso único; formato em server/auth/recovery-codes.ts
  pendingRecoveryCodeHashes: text('pending_recovery_code_hashes').array().notNull().default(sql`'{}'::text[]`),
  // sobe ao trocar a senha / "sair de todos os aparelhos": sessões com versão antiga deixam de valer
  sessionVersion: integer('session_version').notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ─────────────────────────── bank accounts ───────────────────────────
export const bankAccounts = pgTable('bank_accounts', {
  id: pk(),
  name: varchar('name', { length: 80 }).notNull(),
  kind: bankAccountKind('kind').notNull().default('CHECKING'),
  isPrimary: boolean('is_primary').notNull().default(false),
  openingBalanceCents: money('opening_balance_cents').notNull().default(0), // pode ser negativo
  openingBalanceDate: day('opening_balance_date').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  // Exatamente uma conta principal ("Caixa Único")
  uniqueIndex('bank_accounts_single_primary').on(t.isPrimary).where(sql`${t.isPrimary} = true`),
]);

// Conferência periódica: "o app diz X, o banco diz Y" → gera ADJUSTMENT se divergir
export const balanceCheckpoints = pgTable('balance_checkpoints', {
  id: pk(),
  bankAccountId: uuid('bank_account_id').notNull().references(() => bankAccounts.id),
  checkpointDate: day('checkpoint_date').notNull(),
  statementBalanceCents: money('statement_balance_cents').notNull(),
  computedBalanceCents: money('computed_balance_cents').notNull(),
  adjustmentTransactionId: uuid('adjustment_transaction_id').references((): AnyPgColumn => transactions.id),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [unique('balance_checkpoints_account_date').on(t.bankAccountId, t.checkpointDate)]);

// ─────────────────────────── categories ───────────────────────────
export const categories = pgTable('categories', {
  id: pk(),
  name: varchar('name', { length: 60 }).notNull(),
  kind: categoryKind('kind').notNull(),
  parentId: uuid('parent_id').references((): AnyPgColumn => categories.id),
  icon: varchar('icon', { length: 40 }),   // nome do ícone Lucide
  color: varchar('color', { length: 16 }),
  aliases: text('bot_aliases').array().notNull().default(sql`'{}'::text[]`), // "mercado","super" (coluna mantida até eventual migração)
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  unique('categories_kind_parent_name').on(t.kind, t.parentId, t.name).nullsNotDistinct(),
]);

// ─────────────────────────── credit cards ───────────────────────────
/**
 * Cartões virtuais NÃO são linhas aqui: apontam para o cartão físico/titular.
 * Cartão adicional de outro titular (ex.: adicional na conta da mãe): is_additional = true.
 *  - A fatura real do banco é do titular e contém gastos de terceiros; aqui só existem
 *    os lançamentos do casal (linhas de terceiros no import → IGNORED).
 *  - limit_total_cents = sub-limite definido pelo titular, ou NULL = limite não rastreado
 *    (o limite real é compartilhado com o titular e não é calculável pelo app).
 *  - INVOICE_PAYMENT = o que o casal efetivamente paga (ex.: Pix ao titular).
 * Crediário (kind = STORE_CREDIT, D73): sem dia de fechamento; a 1ª compra de um ciclo abre a fatura que vence
 * `first_due_days` depois e fecha `close_before_days` antes do vencimento; `due_day` guarda o dia do ciclo atual.
 */
export const creditCards = pgTable('credit_cards', {
  id: pk(),
  kind: creditKind('kind').notNull().default('CARD'),
  name: varchar('name', { length: 80 }).notNull(),   // "Nubank Eduardo"
  issuer: varchar('issuer', { length: 60 }),          // "Nubank"
  last4: varchar('last4', { length: 4 }),            // só identificação visual
  isAdditional: boolean('is_additional').notNull().default(false),
  holderName: varchar('holder_name', { length: 80 }), // titular quando is_additional (ex.: "Mãe")
  limitTotalCents: money('limit_total_cents'),         // NULL = não rastrear limite
  closingDay: smallint('closing_day'),                // padrão (só cartão); a data real fica em invoices
  dueDay: smallint('due_day').notNull(),              // crediário: dia do vencimento do ciclo atual
  firstDueDays: smallint('first_due_days'),          // crediário: prazo da 1ª fatura (ex.: 40 dias)
  closeBeforeDays: smallint('close_before_days'),    // crediário: fecha N dias antes do vencimento
  paymentAccountId: uuid('payment_account_id').notNull().references(() => bankAccounts.id),
  /** @deprecated: sai no T3 */
  botAliases: text('bot_aliases').array().notNull().default(sql`'{}'::text[]`),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  check('credit_cards_limit_positive', sql`${t.limitTotalCents} is null or ${t.limitTotalCents} >= 0`),
  check('credit_cards_additional_holder', sql`not ${t.isAdditional} or ${t.holderName} is not null`),
  check('credit_cards_closing_day', sql`${t.closingDay} between 1 and 31`),
  check('credit_cards_kind_rule', sql`case ${t.kind}
    when 'CARD' then ${t.closingDay} is not null and ${t.firstDueDays} is null and ${t.closeBeforeDays} is null
    else ${t.closingDay} is null and ${t.firstDueDays} between 2 and 120
      and ${t.closeBeforeDays} between 1 and ${t.firstDueDays} - 1 end`),
  check('credit_cards_due_day', sql`${t.dueDay} between 1 and 31`),
]);

/**
 * Fatura materializada. As datas reais ficam aqui (editáveis), porque bancos movem
 * fechamento/vencimento em fins de semana/feriados e meses curtos (dia 31 em fevereiro).
 * Regra de alocação: compra vai para a fatura de MENOR closing_date > purchase_date.
 * (equivale a "antes do fechamento → esta; no dia ou depois → próxima").
 */
export const invoices = pgTable('invoices', {
  id: pk(),
  creditCardId: uuid('credit_card_id').notNull().references(() => creditCards.id),
  referenceMonth: day('reference_month').notNull(),  // 1º dia do mês de VENCIMENTO
  closingDate: day('closing_date').notNull(),
  dueDate: day('due_date').notNull(),
  status: invoiceStatus('status').notNull().default('OPEN'),
  paidAt: day('paid_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  unique('invoices_card_month').on(t.creditCardId, t.referenceMonth),
  unique('invoices_card_closing').on(t.creditCardId, t.closingDate),
  check('invoices_due_after_closing', sql`${t.dueDate} > ${t.closingDate}`),
  check('invoices_reference_is_due_month',
    sql`${t.referenceMonth} = date_trunc('month', ${t.dueDate})::date`),
  check('invoices_paid_has_date', sql`${t.status} <> 'PAID' or ${t.paidAt} is not null`),
  index('invoices_card_due').on(t.creditCardId, t.dueDate),
]);

// ─────────────────────────── recurring templates ───────────────────────────
/**
 * Modelo de gasto fixo / recorrente / receita prevista.
 * Ocorrências do mês são materializadas como `transactions` PENDING (idempotente por
 * (template, mês)). Meses futuros na projeção são calculados virtualmente, sem persistir.
 * Mudança de valor "a partir de" = encerrar este (end_month) e criar novo template.
 */
export const recurringTemplates = pgTable('recurring_templates', {
  id: pk(),
  type: recurringType('type').notNull(),
  direction: recurringDirection('direction').notNull(),
  description: varchar('description', { length: 140 }).notNull(),
  categoryId: uuid('category_id').notNull().references(() => categories.id),
  expectedAmountCents: money('expected_amount_cents').notNull(), // FIXED: exato | VARIABLE: estimativa
  dayOfMonth: smallint('day_of_month').notNull(),                 // vencimento (ou dia da cobrança no cartão)
  paymentMethod: paymentMethod('payment_method').notNull(),
  bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id),
  creditCardId: uuid('credit_card_id').references(() => creditCards.id), // ex.: streaming no cartão
  startMonth: day('start_month').notNull(),
  endMonth: day('end_month'),
  isActive: boolean('is_active').notNull().default(true),
  beneficiaryUserId: uuid('beneficiary_user_id').references(() => users.id), // null = casal
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  check('recurring_amount_positive', sql`${t.expectedAmountCents} > 0`),
  check('recurring_day', sql`${t.dayOfMonth} between 1 and 31`),
  check('recurring_start_is_month', sql`extract(day from ${t.startMonth}) = 1`),
  check('recurring_end_after_start', sql`${t.endMonth} is null or ${t.endMonth} >= ${t.startMonth}`),
  check('recurring_target', sql`
    (${t.paymentMethod} = 'CREDIT_CARD' and ${t.creditCardId} is not null and ${t.bankAccountId} is null
       and ${t.direction} = 'EXPENSE')
    or (${t.paymentMethod} <> 'CREDIT_CARD' and ${t.creditCardId} is null and ${t.bankAccountId} is not null)`),
]);

// ─────────────────────────── cartões de benefícios (D65) ───────────────────────────
/**
 * Cartão pré-pago do empregador (multibenefícios, refeição/alimentação). Não tem fatura nem limite: o empregador
 * credita todo mês em cada carteira e as compras saem do saldo da carteira. O saldo NUNCA é armazenado:
 *   saldo da carteira = Σ INCOME POSTED − Σ EXPENSE POSTED da carteira (transactions.benefit_wallet_id).
 * Encerrar = end_month (último mês com crédito); o histórico e o saldo restante continuam.
 */
export const benefitCards = pgTable('benefit_cards', {
  id: pk(),
  name: varchar('name', { length: 80 }).notNull(),
  issuer: varchar('issuer', { length: 60 }),
  last4: varchar('last4', { length: 4 }),
  creditRule: varchar('credit_rule', { length: 20 }).notNull().default('LAST_BUSINESS_DAY'),
  creditDay: smallint('credit_day'),                    // só DAY_OF_MONTH
  startMonth: day('start_month').notNull(),             // primeiro mês com crédito (dia 1)
  endMonth: day('end_month'),                           // último mês com crédito; null = ativo
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id), // dono dos créditos automáticos
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  check('benefit_cards_rule', sql`${t.creditRule} in ('LAST_BUSINESS_DAY','DAY_OF_MONTH')`),
  check('benefit_cards_day', sql`(${t.creditRule} = 'DAY_OF_MONTH') = (${t.creditDay} is not null)
    and (${t.creditDay} is null or ${t.creditDay} between 1 and 31)`),
  check('benefit_cards_start_is_month', sql`extract(day from ${t.startMonth}) = 1`),
  check('benefit_cards_end_after_start', sql`${t.endMonth} is null or ${t.endMonth} >= ${t.startMonth}`),
]);

export const benefitWallets = pgTable('benefit_wallets', {
  id: pk(),
  benefitCardId: uuid('benefit_card_id').notNull().references(() => benefitCards.id),
  name: varchar('name', { length: 80 }).notNull(),      // "Multibenefícios", "Refeição e alimentação"
  monthlyCreditCents: money('monthly_credit_cents').notNull(), // vale para os créditos ainda não feitos
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  check('benefit_wallets_credit_positive', sql`${t.monthlyCreditCents} > 0`),
  unique('benefit_wallets_card_name').on(t.benefitCardId, t.name),
]);

// ─────────────────────────── empréstimos (D66) ───────────────────────────
/**
 * Empréstimo: o valor recebido entra na conta como INCOME (fora das receitas dos relatórios) e o total a pagar,
 * já com juros, vira N parcelas: uma transaction EXPENSE PENDING por parcela (loan_id + loan_installment_number).
 * O que falta pagar é derivado das parcelas pendentes (nunca armazenado). Adiantar/pagar é a baixa de sempre:
 * estimated_amount_cents guarda o valor programado e amount_cents o realmente pago (desconto ou acréscimo).
 */
export const loans = pgTable('loans', {
  id: pk(),
  name: varchar('name', { length: 80 }).notNull(),
  lender: varchar('lender', { length: 80 }),             // banco / quem emprestou
  principalCents: money('principal_cents').notNull(),    // valor recebido
  totalCents: money('total_cents').notNull(),            // total a pagar, já com juros
  installmentCount: smallint('installment_count').notNull(),
  receivedDate: day('received_date').notNull(),
  firstDueDate: day('first_due_date').notNull(),
  bankAccountId: uuid('bank_account_id').notNull().references(() => bankAccounts.id),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: deletedAt(),
}, (t) => [
  check('loans_principal_positive', sql`${t.principalCents} > 0`),
  check('loans_total_covers_principal', sql`${t.totalCents} >= ${t.principalCents}`),
  check('loans_installments', sql`${t.installmentCount} between 1 and 120 and ${t.totalCents} >= ${t.installmentCount}`),
]);

// ─────────────────────────── transactions ───────────────────────────
/**
 * O FATO econômico. Duas famílias:
 *  - Lado caixa (bank_account_id): afeta saldo quando status = POSTED (posted_date).
 *  - Compra no cartão (credit_card_id, kind = EXPENSE): NÃO afeta saldo; gera installment_plan
 *    + invoice_items. O caixa só é afetado depois, pela transaction INVOICE_PAYMENT.
 *
 * Gasto Bruto (competência)  = Σ EXPENSE (bank + card, não canceladas) por transaction_date
 *                            − Σ refund_records.amount por refund_date (estorno reduz o mês do estorno;
 *                              o mês da compra original fica intacto como histórico)
 *                            (source = ONBOARDING fica fora dos relatórios de meses anteriores ao uso)
 * Gasto Mensal (caixa)       = Σ EXPENSE lado caixa por due/posted no mês
 *                            + Σ invoice_items ACTIVE das faturas que vencem no mês
 *                            + Σ ANTICIPATION_PAYMENT do mês
 * Saldo                      = opening + Σ(+/-) transações POSTED lado caixa
 */
export const transactions = pgTable('transactions', {
  id: pk(),
  kind: transactionKind('kind').notNull(),
  status: transactionStatus('status').notNull().default('POSTED'),
  description: varchar('description', { length: 200 }).notNull(),
  notes: text('notes'),
  amountCents: money('amount_cents').notNull(),                  // sempre > 0
  estimatedAmountCents: money('estimated_amount_cents'),        // snapshot da estimativa (recorrente variável)
  paymentMethod: paymentMethod('payment_method').notNull(),
  bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id),
  creditCardId: uuid('credit_card_id').references(() => creditCards.id),
  benefitWalletId: uuid('benefit_wallet_id').references(() => benefitWallets.id), // cartão de benefícios (D65)
  benefitCreditMonth: day('benefit_credit_month'),     // só no crédito automático do mês (idempotência)
  loanId: uuid('loan_id').references(() => loans.id),  // parcela (EXPENSE) ou valor recebido (INCOME) de um empréstimo (D66)
  loanInstallmentNumber: smallint('loan_installment_number'), // só nas parcelas
  // Aporte (D69): entrada que cobre o que faltou no saldo para pagar a transação apontada (fora das receitas)
  fundingForTransactionId: uuid('funding_for_transaction_id').references((): AnyPgColumn => transactions.id),
  // Pagamento antecipado (D70): este lançamento é o pagamento (no mês em que saiu o dinheiro) da conta apontada,
  // que fica ANTICIPATED e fora das somas
  anticipatesTransactionId: uuid('anticipates_transaction_id').references((): AnyPgColumn => transactions.id),
  categoryId: uuid('category_id').references(() => categories.id),

  transactionDate: day('transaction_date').notNull(), // data do fato (compra/competência)
  dueDate: day('due_date'),                           // vencimento (pendentes)
  postedDate: day('posted_date'),                     // data em que bateu no caixa

  recurringTemplateId: uuid('recurring_template_id').references(() => recurringTemplates.id),
  occurrenceMonth: day('occurrence_month'),
  paidInvoiceId: uuid('paid_invoice_id').references(() => invoices.id), // só INVOICE_PAYMENT
  transferGroupId: uuid('transfer_group_id'),

  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id), // quem lançou
  beneficiaryUserId: uuid('beneficiary_user_id').references(() => users.id),        // de quem é o gasto (null = casal)
  source: entrySource('source').notNull().default('MANUAL'),

  version: integer('version').notNull().default(1), // lock otimista
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: deletedAt(),
}, (t) => [
  check('tx_amount_positive', sql`${t.amountCents} > 0`),
  // Três famílias: compra no cartão de crédito | carteira do cartão de benefícios | lado caixa (conta).
  // A comparação do benefício é por texto: o valor novo do enum não pode ser usado como literal na migração que o cria.
  check('tx_target', sql`
    (${t.paymentMethod} = 'CREDIT_CARD' and ${t.creditCardId} is not null and ${t.bankAccountId} is null
       and ${t.benefitWalletId} is null and ${t.kind} = 'EXPENSE')
    or (${t.paymentMethod}::text = 'BENEFIT_CARD' and ${t.benefitWalletId} is not null and ${t.bankAccountId} is null
       and ${t.creditCardId} is null and ${t.kind} in ('INCOME','EXPENSE'))
    or (${t.paymentMethod} <> 'CREDIT_CARD' and ${t.paymentMethod}::text <> 'BENEFIT_CARD'
       and ${t.creditCardId} is null and ${t.benefitWalletId} is null and ${t.bankAccountId} is not null)`),
  check('tx_benefit_credit', sql`${t.benefitCreditMonth} is null
    or (${t.benefitWalletId} is not null and ${t.kind} = 'INCOME' and extract(day from ${t.benefitCreditMonth}) = 1)`),
  // Um crédito automático por carteira por mês → geração idempotente
  uniqueIndex('tx_benefit_credit_month').on(t.benefitWalletId, t.benefitCreditMonth)
    .where(sql`${t.benefitCreditMonth} is not null and ${t.deletedAt} is null`),
  index('tx_benefit_wallet').on(t.benefitWalletId, t.postedDate).where(sql`${t.benefitWalletId} is not null`),
  check('tx_loan_installment', sql`${t.loanInstallmentNumber} is null
    or (${t.loanId} is not null and ${t.kind} = 'EXPENSE' and ${t.loanInstallmentNumber} >= 1)`),
  // Uma transaction por parcela do empréstimo
  uniqueIndex('tx_loan_installment_unique').on(t.loanId, t.loanInstallmentNumber)
    .where(sql`${t.loanInstallmentNumber} is not null and ${t.deletedAt} is null`),
  index('tx_loan').on(t.loanId).where(sql`${t.loanId} is not null`),
  check('tx_funding_is_income', sql`${t.fundingForTransactionId} is null or ${t.kind} = 'INCOME'`),
  index('tx_funding_for').on(t.fundingForTransactionId).where(sql`${t.fundingForTransactionId} is not null`),
  check('tx_anticipates_is_expense', sql`${t.anticipatesTransactionId} is null or ${t.kind} = 'EXPENSE'`),
  // Um pagamento antecipado por conta
  uniqueIndex('tx_anticipates_unique').on(t.anticipatesTransactionId)
    .where(sql`${t.anticipatesTransactionId} is not null and ${t.deletedAt} is null`),
  check('tx_posted_has_date', sql`${t.status} <> 'POSTED' or ${t.postedDate} is not null`),
  check('tx_pending_has_due', sql`${t.status} <> 'PENDING' or ${t.dueDate} is not null`),
  check('tx_invoice_payment_link', sql`(${t.kind} = 'INVOICE_PAYMENT') = (${t.paidInvoiceId} is not null)`),
  check('tx_category_required', sql`${t.kind} not in ('INCOME','EXPENSE') or ${t.categoryId} is not null`),
  check('tx_recurring_pair', sql`(${t.recurringTemplateId} is null) = (${t.occurrenceMonth} is null)`),
  check('tx_transfer_group',
    sql`${t.kind} not in ('TRANSFER_IN','TRANSFER_OUT') or ${t.transferGroupId} is not null`),
  // Uma ocorrência por template por mês → geração idempotente
  uniqueIndex('tx_recurring_occurrence').on(t.recurringTemplateId, t.occurrenceMonth)
    .where(sql`${t.recurringTemplateId} is not null and ${t.deletedAt} is null`),
  index('tx_bank_posted').on(t.bankAccountId, t.postedDate).where(sql`${t.deletedAt} is null`),
  index('tx_date').on(t.transactionDate).where(sql`${t.deletedAt} is null`),
  index('tx_pending_due').on(t.dueDate).where(sql`${t.status} = 'PENDING' and ${t.deletedAt} is null`),
  index('tx_paid_invoice').on(t.paidInvoiceId),
  index('tx_created_by').on(t.createdByUserId),
]);

// ─────────────────────────── installment plans ───────────────────────────
/**
 * Grupo de parcelamento. Toda compra no cartão tem um plano (à vista = 1 parcela).
 * Parcelamento já em andamento ao começar a usar o app (ONBOARDING):
 *  first_tracked_installment = N → só existem invoice_items de N..installment_count.
 *  O invariante Σ parcelas = total só vale quando first_tracked_installment = 1.
 */
export const installmentPlans = pgTable('installment_plans', {
  id: pk(),
  transactionId: uuid('transaction_id').notNull().unique().references(() => transactions.id),
  creditCardId: uuid('credit_card_id').notNull().references(() => creditCards.id),
  totalAmountCents: money('total_amount_cents').notNull(),
  originalAmountCents: money('original_amount_cents'), // D73: valor sem juros (null = sem acréscimo informado)
  installmentCount: smallint('installment_count').notNull(),
  firstTrackedInstallment: smallint('first_tracked_installment').notNull().default(1),
  purchaseDate: day('purchase_date').notNull(),
  firstInvoiceId: uuid('first_invoice_id').notNull().references(() => invoices.id),
  status: installmentPlanStatus('status').notNull().default('ACTIVE'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  check('plan_total_positive', sql`${t.totalAmountCents} > 0`),
  check('plan_original_le_total', sql`${t.originalAmountCents} is null or
    (${t.originalAmountCents} > 0 and ${t.originalAmountCents} <= ${t.totalAmountCents})`),
  check('plan_count', sql`${t.installmentCount} between 1 and 72`),
  check('plan_total_divisible', sql`${t.totalAmountCents} >= ${t.installmentCount}`),
  check('plan_first_tracked',
    sql`${t.firstTrackedInstallment} between 1 and ${t.installmentCount}`),
  index('plan_card_status').on(t.creditCardId, t.status),
]);

// ─────────────────────────── anticipation ───────────────────────────
export const anticipationRecords = pgTable('anticipation_records', {
  id: pk(),
  installmentPlanId: uuid('installment_plan_id').notNull().references(() => installmentPlans.id),
  anticipationDate: day('anticipation_date').notNull(),
  installmentsCount: smallint('installments_count').notNull(),
  grossAmountCents: money('gross_amount_cents').notNull(),  // soma original das parcelas
  discountCents: money('discount_cents').notNull().default(0),
  paidAmountCents: money('paid_amount_cents').notNull(),    // líquido
  settlement: anticipationSettlement('settlement').notNull(),
  targetInvoiceId: uuid('target_invoice_id').references(() => invoices.id),          // ON_INVOICE
  paymentTransactionId: uuid('payment_transaction_id').unique().references(() => transactions.id), // DIRECT_PAYMENT
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [
  check('antic_count', sql`${t.installmentsCount} >= 1`),
  check('antic_math', sql`${t.grossAmountCents} - ${t.discountCents} = ${t.paidAmountCents}`),
  check('antic_non_negative', sql`${t.discountCents} >= 0 and ${t.paidAmountCents} > 0`),
  check('antic_settlement', sql`
    (${t.settlement} = 'ON_INVOICE' and ${t.targetInvoiceId} is not null and ${t.paymentTransactionId} is null)
    or (${t.settlement} = 'DIRECT_PAYMENT' and ${t.paymentTransactionId} is not null and ${t.targetInvoiceId} is null)`),
]);

// ─────────────────────────── refunds ───────────────────────────
export const refundRecords = pgTable('refund_records', {
  id: pk(),
  transactionId: uuid('transaction_id').notNull().references(() => transactions.id), // compra original
  installmentPlanId: uuid('installment_plan_id').notNull().references(() => installmentPlans.id),
  mode: refundMode('mode').notNull(),
  refundDate: day('refund_date').notNull(),
  amountCents: money('amount_cents').notNull(),        // valor informado pelo usuário
  targetInvoiceId: uuid('target_invoice_id').references(() => invoices.id), // onde cai o crédito
  reason: text('reason'),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [
  check('refund_amount_positive', sql`${t.amountCents} > 0`),
  check('refund_mode_a_needs_invoice',
    sql`${t.mode} <> 'CREDIT_KEEP_INSTALLMENTS' or ${t.targetInvoiceId} is not null`),
  index('refund_plan').on(t.installmentPlanId),
]);

// ─────────────────────────── invoice items ───────────────────────────
/**
 * Linha de fatura (o "razão" do cartão). Valor assinado.
 * Limite usado = Σ amount (status ACTIVE, todas as faturas) − Σ INVOICE_PAYMENT do cartão.
 * Total da fatura = Σ amount ACTIVE da fatura.
 */
export const invoiceItems = pgTable('invoice_items', {
  id: pk(),
  invoiceId: uuid('invoice_id').notNull().references(() => invoices.id),
  creditCardId: uuid('credit_card_id').notNull().references(() => creditCards.id), // denormalizado p/ limite
  kind: invoiceItemKind('kind').notNull(),
  status: invoiceItemStatus('status').notNull().default('ACTIVE'),
  amountCents: money('amount_cents').notNull(),
  description: varchar('description', { length: 200 }).notNull(), // "Mercado (2/3)"
  postingDate: day('posting_date').notNull(),
  installmentPlanId: uuid('installment_plan_id').references(() => installmentPlans.id),
  installmentNumber: smallint('installment_number'),
  anticipationRecordId: uuid('anticipation_record_id').references(() => anticipationRecords.id),
  refundRecordId: uuid('refund_record_id').references(() => refundRecords.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  check('item_installment_shape', sql`${t.kind} <> 'INSTALLMENT' or (
    ${t.installmentPlanId} is not null and ${t.installmentNumber} >= 1 and ${t.amountCents} > 0)`),
  check('item_anticipation_shape', sql`${t.kind} <> 'ANTICIPATION' or (
    ${t.anticipationRecordId} is not null and ${t.installmentPlanId} is not null and ${t.amountCents} > 0)`),
  check('item_refund_shape', sql`${t.kind} <> 'REFUND_CREDIT' or (
    ${t.refundRecordId} is not null and ${t.amountCents} < 0)`),
  check('item_adjustment_nonzero', sql`${t.kind} <> 'ADJUSTMENT' or ${t.amountCents} <> 0`),
  check('item_anticipated_link', sql`${t.status} <> 'ANTICIPATED' or (
    ${t.kind} = 'INSTALLMENT' and ${t.anticipationRecordId} is not null)`),
  uniqueIndex('item_plan_number').on(t.installmentPlanId, t.installmentNumber)
    .where(sql`${t.kind} = 'INSTALLMENT'`),
  index('item_invoice').on(t.invoiceId, t.status),
  index('item_card_status').on(t.creditCardId, t.status),
]);

// ─────────────────────────── import / reconciliation ───────────────────────────
export const importBatches = pgTable('import_batches', {
  id: pk(),
  kind: importKind('kind').notNull(),
  format: importFormat('format').notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  fileSha256: varchar('file_sha256', { length: 64 }).notNull().unique(), // mesmo arquivo 2x = bloqueado
  bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id),
  creditCardId: uuid('credit_card_id').references(() => creditCards.id),
  invoiceId: uuid('invoice_id').references(() => invoices.id),
  status: importBatchStatus('status').notNull().default('PARSED'),
  periodStart: day('period_start'),
  periodEnd: day('period_end'),
  uploadedByUserId: uuid('uploaded_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [
  check('import_target', sql`
    (${t.kind} = 'BANK_STATEMENT' and ${t.bankAccountId} is not null and ${t.creditCardId} is null)
    or (${t.kind} = 'CARD_STATEMENT' and ${t.creditCardId} is not null and ${t.bankAccountId} is null)`),
]);

export const importLines = pgTable('import_lines', {
  id: pk(),
  batchId: uuid('batch_id').notNull().references(() => importBatches.id, { onDelete: 'cascade' }),
  bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id),
  creditCardId: uuid('credit_card_id').references(() => creditCards.id),
  // FITID do OFX; no CSV: sha256(data|valor|descrição|nº da ocorrência no arquivo)
  dedupKey: varchar('dedup_key', { length: 128 }).notNull(),
  lineDate: day('line_date').notNull(),
  amountCents: money('amount_cents').notNull(),     // assinado como veio do banco
  rawDescription: text('raw_description').notNull(),
  rawPayload: jsonb('raw_payload'),
  status: importLineStatus('status').notNull().default('PENDING_REVIEW'),
  matchScore: smallint('match_score'),              // 0–100
  suggestedTransactionId: uuid('suggested_transaction_id').references(() => transactions.id),
  suggestedInvoiceItemId: uuid('suggested_invoice_item_id').references(() => invoiceItems.id),
  matchedTransactionId: uuid('matched_transaction_id').references(() => transactions.id),
  matchedInvoiceItemId: uuid('matched_invoice_item_id').references(() => invoiceItems.id),
  reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  check('line_one_target', sql`(${t.bankAccountId} is null) <> (${t.creditCardId} is null)`),
  check('line_matched_has_link', sql`${t.status} <> 'MATCHED' or
    ${t.matchedTransactionId} is not null or ${t.matchedInvoiceItemId} is not null`),
  // Reimportar extrato sobreposto não duplica linhas
  uniqueIndex('line_bank_dedup').on(t.bankAccountId, t.dedupKey).where(sql`${t.bankAccountId} is not null`),
  uniqueIndex('line_card_dedup').on(t.creditCardId, t.dedupKey).where(sql`${t.creditCardId} is not null`),
  // 1:1 por lado (D48): o mesmo pagamento de fatura é conciliado pela linha da fatura E pela do extrato
  uniqueIndex('line_matched_tx_bank')
    .on(t.matchedTransactionId)
    .where(sql`${t.matchedTransactionId} is not null and ${t.bankAccountId} is not null`),
  uniqueIndex('line_matched_tx_card')
    .on(t.matchedTransactionId)
    .where(sql`${t.matchedTransactionId} is not null and ${t.creditCardId} is not null`),
  uniqueIndex('line_matched_item').on(t.matchedInvoiceItemId).where(sql`${t.matchedInvoiceItemId} is not null`),
  index('line_batch_status').on(t.batchId, t.status),
]);

// ─────────────────────────── orçamentos (D79) ───────────────────────────
/**
 * Orçamento do mês: limite de Gasto Mensal de uma categoria-mãe (as subcategorias somam nela) ou, com
 * `category_id` nulo, o **teto do mês** (todos os gastos). Um por categoria (e um teto só), reaproveitado ao voltar.
 * O gasto e o % nunca são armazenados: vêm do Gasto Mensal (fórmula canônica).
 */
export const budgets = pgTable('budgets', {
  id: pk(),
  categoryId: uuid('category_id').references(() => categories.id), // null = teto do mês
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [unique('budgets_category').on(t.categoryId).nullsNotDistinct()]);

/**
 * Valor do orçamento a partir de um mês: vale até a próxima linha. `amount_cents` nulo = parou de acompanhar a
 * partir desse mês. Mudar o valor "a partir de" um mês não mexe nos meses anteriores.
 */
export const budgetAmounts = pgTable('budget_amounts', {
  id: pk(),
  budgetId: uuid('budget_id').notNull().references(() => budgets.id),
  startMonth: day('start_month').notNull(),           // dia 1 do mês
  amountCents: money('amount_cents'),                 // null = sem orçamento a partir daqui
  createdAt: createdAt(),
}, (t) => [
  unique('budget_amounts_budget_month').on(t.budgetId, t.startMonth),
  check('budget_amounts_start_is_month', sql`extract(day from ${t.startMonth}) = 1`),
  check('budget_amounts_positive', sql`${t.amountCents} is null or ${t.amountCents} > 0`),
]);

// ─────────────────────────── casa: estoque (D81 a D87) ───────────────────────────
/**
 * Estoque da Casa: área separada das Finanças (nenhuma tabela daqui aponta para lançamentos, e não há preço).
 * A quantidade NUNCA é armazenada: a de um lote é Σ stock_movements não cancelados (embalagens inteiras); a do
 * produto, Σ dos lotes. Peso e volume em gramas e mililitros inteiros, como os centavos.
 */
export const stockMeasure = pgEnum('stock_measure', ['UNIT', 'WEIGHT', 'VOLUME']);
export const stockLotOrigin = pgEnum('stock_lot_origin', [
  'PURCHASE', // entrou comprado
  'REPACK',   // nasceu de um envase (D84)
  'OPENED',   // nasceu de uma embalagem aberta (D90)
]);
export const stockMovementKind = pgEnum('stock_movement_kind', [
  'IN',         // + entrada (comprei)
  'USE',        // - usei / abri
  'DISCARD',    // - descartei (venceu, estragou)
  'ADJUST',     // ± contei e deu outra quantidade
  'REPACK_OUT', // - saiu para um envase
  'REPACK_IN',  // + entrou de um envase
  'OPEN_OUT',   // - 1 embalagem fechada saiu para ser aberta (D90)
  'OPEN_IN',    // + entrou o lote aberto (D90)
]);
/** Forma do remédio (D88): comprimido, cápsula, sachê e supositório contam soltos depois de abertos (D90). */
export const stockMedicineForm = pgEnum('stock_medicine_form', [
  'TABLET', 'CAPSULE', 'SACHET', 'SUPPOSITORY', 'SYRUP', 'DROPS', 'SOLUTION',
  'OINTMENT', 'CREAM', 'SPRAY', 'EYE_DROPS', 'INJECTABLE', 'OTHER',
]);
/** Rótulo do prazo do lote: validade, ou "trocar até" (água estocada, D85). */
export const stockExpiryKind = pgEnum('stock_expiry_kind', ['EXPIRY', 'REPLACE_BY']);

/** Categorias da Casa, em 2 níveis (como D74), independentes das categorias financeiras. */
export const stockCategories = pgTable('stock_categories', {
  id: pk(),
  name: varchar('name', { length: 60 }).notNull(),
  parentId: uuid('parent_id').references((): AnyPgColumn => stockCategories.id),
  icon: varchar('icon', { length: 40 }),   // nome do ícone Lucide
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [unique('stock_categories_parent_name').on(t.parentId, t.name).nullsNotDistinct()]);

/** Onde as coisas ficam (Despensa, Área de serviço…), para saber onde procurar. */
export const stockLocations = pgTable('stock_locations', {
  id: pk(),
  name: varchar('name', { length: 60 }).notNull().unique(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * Produto do catálogo. `prefix` dá o código dos lotes (ARR-03, D87). Mínimo e meta ficam na medida do produto
 * (unidades, g ou ml). `default_package`/`default_content` só pré-preenchem a entrada. `repack_shelf_life_months` =
 * prazo depois de envasado (D84: validade do lote envasado = selagem + prazo); `check_every_months` = conferência
 * periódica dos lotes (D85).
 */
export const stockProducts = pgTable('stock_products', {
  id: pk(),
  name: varchar('name', { length: 80 }).notNull(),
  categoryId: uuid('category_id').notNull().references(() => stockCategories.id),
  defaultLocationId: uuid('default_location_id').references(() => stockLocations.id),
  measure: stockMeasure('measure').notNull(),
  prefix: varchar('prefix', { length: 4 }).notNull().unique(),
  minQuantity: bigint('min_quantity', { mode: 'number' }),
  targetQuantity: bigint('target_quantity', { mode: 'number' }),
  defaultPackage: varchar('default_package', { length: 40 }),
  defaultContent: bigint('default_content', { mode: 'number' }),
  expiryKind: stockExpiryKind('expiry_kind').notNull().default('EXPIRY'),
  repackShelfLifeMonths: smallint('repack_shelf_life_months'),
  checkEveryMonths: smallint('check_every_months'),
  // remédio (D88) e embalagem aberta (D90)
  isMedicine: boolean('is_medicine').notNull().default(false),
  activeIngredient: varchar('active_ingredient', { length: 120 }),
  strength: varchar('strength', { length: 60 }),
  medicineForm: stockMedicineForm('medicine_form'),
  openShelfLifeDays: smallint('open_shelf_life_days'),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  check('stock_products_prefix', sql`${t.prefix} ~ '^[A-Z0-9]{2,4}$'`),
  check('stock_products_min', sql`${t.minQuantity} is null or ${t.minQuantity} > 0`),
  check('stock_products_target', sql`${t.targetQuantity} is null or ${t.targetQuantity} > 0`),
  check('stock_products_target_min', sql`${t.minQuantity} is null or ${t.targetQuantity} is null or ${t.targetQuantity} >= ${t.minQuantity}`),
  check('stock_products_content', sql`${t.defaultContent} is null or ${t.defaultContent} > 0`),
  check('stock_products_repack_months', sql`${t.repackShelfLifeMonths} is null or ${t.repackShelfLifeMonths} between 1 and 240`),
  check('stock_products_check_months', sql`${t.checkEveryMonths} is null or ${t.checkEveryMonths} between 1 and 60`),
  check('stock_products_open_days', sql`${t.openShelfLifeDays} is null or ${t.openShelfLifeDays} between 1 and 3650`),
  check('stock_products_medicine', sql`${t.isMedicine} or (${t.activeIngredient} is null and ${t.strength} is null and ${t.medicineForm} is null)`),
  index('stock_products_category').on(t.categoryId),
]);

/** Pessoas e bichos da casa (D89), só para dizer "para quem" é um produto; não são usuários do app. */
export const stockPeople = pgTable('stock_people', {
  id: pk(),
  name: varchar('name', { length: 60 }).notNull().unique(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt(),
});

/** Para quem é o produto (D89): um produto pode ser de várias pessoas ou bichos. */
export const stockProductPeople = pgTable('stock_product_people', {
  productId: uuid('product_id').notNull().references(() => stockProducts.id),
  personId: uuid('person_id').notNull().references(() => stockPeople.id),
}, (t) => [primaryKey({ columns: [t.productId, t.personId] }), index('stock_product_people_person').on(t.personId)]);

/**
 * Lote = cada coisa que entrou: embalagem, conteúdo de cada uma (g/ml/unidades; obrigatório em peso e volume),
 * validade. `number` é sequencial por produto e nunca reaproveitado (lote não se apaga).
 */
export const stockLots = pgTable('stock_lots', {
  id: pk(),
  productId: uuid('product_id').notNull().references(() => stockProducts.id),
  number: integer('number').notNull(),
  locationId: uuid('location_id').references(() => stockLocations.id),
  packageName: varchar('package_name', { length: 40 }).notNull(),
  contentPerPackage: bigint('content_per_package', { mode: 'number' }),
  entryDate: day('entry_date').notNull(),
  expiryDate: day('expiry_date'),
  origin: stockLotOrigin('origin').notNull().default('PURCHASE'),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  unique('stock_lots_product_number').on(t.productId, t.number),
  check('stock_lots_number', sql`${t.number} > 0`),
  check('stock_lots_content', sql`${t.contentPerPackage} is null or ${t.contentPerPackage} > 0`),
]);

/**
 * Movimentos do lote, em embalagens inteiras e assinados pela direção. Errado se desfaz com `cancelled_at`.
 * REPACK_OUT e OPEN_OUT apontam o lote que nasceu deles (`repack_lot_id`, D84, D90): é o que diz de onde veio cada
 * garrafa e cada embalagem aberta.
 */
export const stockMovements = pgTable('stock_movements', {
  id: pk(),
  lotId: uuid('lot_id').notNull().references(() => stockLots.id),
  kind: stockMovementKind('kind').notNull(),
  quantity: integer('quantity').notNull(),
  repackLotId: uuid('repack_lot_id').references(() => stockLots.id),
  movementDate: day('movement_date').notNull(),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledByUserId: uuid('cancelled_by_user_id').references(() => users.id),
}, (t) => [
  check('stock_movements_nonzero', sql`${t.quantity} <> 0`),
  check(
    'stock_movements_direction',
    sql`(${t.kind}::text in ('IN', 'REPACK_IN', 'OPEN_IN') and ${t.quantity} > 0)
      or (${t.kind}::text in ('USE', 'DISCARD', 'REPACK_OUT', 'OPEN_OUT') and ${t.quantity} < 0)
      or ${t.kind}::text = 'ADJUST'`,
  ),
  check('stock_movements_repack_lot', sql`(${t.kind}::text in ('REPACK_OUT', 'OPEN_OUT')) = (${t.repackLotId} is not null)`),
  index('stock_movements_lot').on(t.lotId),
  index('stock_movements_repack_lot').on(t.repackLotId),
]);

/** "Conferi" (D85): conferência periódica de um lote (umidade, bicho, vedação), com a data e o que viu. */
export const stockChecks = pgTable('stock_checks', {
  id: pk(),
  lotId: uuid('lot_id').notNull().references(() => stockLots.id),
  checkDate: day('check_date').notNull(),
  notes: text('notes'),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index('stock_checks_lot').on(t.lotId)]);

// ─────────────────────────── bot (@deprecated: sai no T3) ───────────────────────────
/** @deprecated: sai no T3 */
export const botMessages = pgTable('bot_messages', {
  id: pk(),
  telegramUpdateId: bigint('telegram_update_id', { mode: 'number' }).notNull().unique(), // idempotência (Telegram reenvia)
  telegramChatId: bigint('telegram_chat_id', { mode: 'number' }).notNull(),
  userId: uuid('user_id').notNull().references(() => users.id),
  messageType: botMessageType('message_type').notNull(),
  rawText: text('raw_text'),
  transcription: text('transcription'),
  parsedPayload: jsonb('parsed_payload'),   // saída estruturada do LLM (validada por Zod)
  confidence: smallint('confidence'),       // 0–100
  status: botMessageStatus('status').notNull().default('RECEIVED'),
  transactionId: uuid('transaction_id').references(() => transactions.id),
  errorMessage: text('error_message'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('bot_user_created').on(t.userId, t.createdAt)]);

// ─────────────────────────── audit ───────────────────────────
export const auditLog = pgTable('audit_log', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: uuid('user_id').references(() => users.id),
  entity: varchar('entity', { length: 60 }).notNull(),
  entityId: uuid('entity_id').notNull(),
  action: varchar('action', { length: 30 }).notNull(), // CREATE, UPDATE, DELETE, CONFIRM_PAYMENT, ANTICIPATE, REFUND...
  before: jsonb('before'),
  after: jsonb('after'),
  createdAt: createdAt(),
}, (t) => [index('audit_entity').on(t.entity, t.entityId)]);
