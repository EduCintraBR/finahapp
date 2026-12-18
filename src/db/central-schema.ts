/**
 * Schema Drizzle do banco central `finah_central` (EDU-80, Famílias F1-1).
 * Guarda contas, Famílias, convites e o painel; nunca dado financeiro (esse fica no banco de cada Família).
 * Migrações em `drizzle-central/` (`pnpm db:generate:central`). Permissões em `src/db/central.ts` (condição C1).
 */
import { sql } from 'drizzle-orm';
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  varchar,
  integer,
  bigint,
  timestamp,
  jsonb,
  index,
  check,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const pk = () => uuid('id').primaryKey().defaultRandom();

export const accountStatus = pgEnum('account_status', ['active', 'blocked', 'leaving']);
export const householdStatus = pgEnum('household_status', [
  'provisioning',
  'active',
  'blocked',
  'deleting',
  'deleted',
]);
export const membershipRole = pgEnum('membership_role', ['titular', 'conjuge']);
export const inviteKind = pgEnum('invite_kind', ['titular', 'conjuge']);
export const deletionKind = pgEnum('deletion_kind', ['household', 'saida']);
export const deletionStatus = pgEnum('deletion_status', [
  'pending',
  'cancelled',
  'approved',
  'waiting_exports',
  'done',
]);

/** Login de quem usa o app. O `id` é o mesmo de `users.id` no banco da Família (as FKs de lá continuam valendo). */
export const accounts = pgTable(
  'accounts',
  {
    id: pk(),
    email: varchar('email', { length: 160 }).notNull().unique(),
    name: varchar('name', { length: 80 }).notNull(),
    passwordHash: text('password_hash').notNull(), // argon2id
    totpSecret: text('totp_secret'), // cifrado (AES-256-GCM), como em `users`
    totpPendingSecret: text('totp_pending_secret'),
    totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true }),
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    recoveryCodeHashes: text('recovery_code_hashes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    pendingRecoveryCodeHashes: text('pending_recovery_code_hashes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    sessionVersion: integer('session_version').notNull().default(1),
    status: accountStatus('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  },
  // O app grava o e-mail já em minúsculas (`authenticate.ts`); o banco garante (sem duas contas por caixa).
  (t) => [check('accounts_email_lower', sql`${t.email} = lower(${t.email})`)],
);

/**
 * Uma Família e o banco dela. `db_name` nasce no próprio banco (`hh_` + 12 hex aleatórios), nunca vem do usuário;
 * a Família 1 usa o nome do banco atual. O app não grava aqui (só lê); o provisioner é o dono.
 */
export const households = pgTable(
  'households',
  {
    id: pk(),
    dbName: varchar('db_name', { length: 63 })
      .notNull()
      .unique()
      .default(sql`('hh_' || left(replace(gen_random_uuid()::text, '-', ''), 12))`),
    status: householdStatus('status').notNull().default('provisioning'),
    schemaVersion: text('schema_version'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('households_db_name_format', sql`${t.dbName} ~ '^[a-z_][a-z0-9_]{0,62}$'`)],
);

/** Na v1 uma pessoa fica em uma Família só: `account_id` é a chave. */
export const memberships = pgTable(
  'memberships',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id),
    role: membershipRole('role').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp('left_at', { withTimezone: true }),
  },
  (t) => [index('memberships_household_idx').on(t.householdId)],
);

export const adminUsers = pgTable(
  'admin_users',
  {
    id: pk(),
    email: varchar('email', { length: 160 }).notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    totpSecret: text('totp_secret'),
    totpPendingSecret: text('totp_pending_secret'),
    totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true }),
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    recoveryCodeHashes: text('recovery_code_hashes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    sessionVersion: integer('session_version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('admin_users_email_lower', sql`${t.email} = lower(${t.email})`)],
);

/** Só o hash do token fica gravado. Convite de titular não tem Família; de cônjuge, tem. */
export const invites = pgTable(
  'invites',
  {
    id: pk(),
    tokenHash: text('token_hash').notNull().unique(),
    kind: inviteKind('kind').notNull(),
    householdId: uuid('household_id').references(() => households.id),
    createdByAccountId: uuid('created_by_account_id').references(() => accounts.id, { onDelete: 'set null' }),
    createdByAdminId: uuid('created_by_admin_id').references(() => adminUsers.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'invites_household_by_kind',
      sql`(${t.kind} = 'titular' AND ${t.householdId} IS NULL) OR (${t.kind} = 'conjuge' AND ${t.householdId} IS NOT NULL)`,
    ),
    index('invites_household_idx').on(t.householdId),
  ],
);

/** Pedido de exclusão da Família ou de saída do cônjuge. `proof` guarda só contagens, sem dado pessoal. */
export const deletionRequests = pgTable(
  'deletion_requests',
  {
    id: pk(),
    kind: deletionKind('kind').notNull(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id),
    requestedByAccountId: uuid('requested_by_account_id').references(() => accounts.id, {
      onDelete: 'set null',
    }),
    status: deletionStatus('status').notNull().default('pending'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    executeAfter: timestamp('execute_after', { withTimezone: true }).notNull(),
    doneAt: timestamp('done_at', { withTimezone: true }),
    proof: jsonb('proof'),
  },
  (t) => [
    index('deletion_requests_household_idx').on(t.householdId),
    // Sem pedido com carência zero ou no passado (o app não grava `requested_at`).
    check('deletion_requests_execute_after', sql`${t.executeAfter} > ${t.requestedAt}`),
  ],
);

/**
 * Registro do painel, só de acréscimo: o `finah_admin` só tem INSERT. Sem dado financeiro.
 * `household_id` e `target_account_id` ficam sem FK para o registro sobreviver à exclusão.
 */
export const adminAudit = pgTable(
  'admin_audit',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    adminUserId: uuid('admin_user_id').references(() => adminUsers.id),
    action: varchar('action', { length: 60 }).notNull(),
    householdId: uuid('household_id'),
    targetAccountId: uuid('target_account_id'),
    detail: jsonb('detail'),
    createdAt: createdAt(),
  },
  (t) => [index('admin_audit_household_idx').on(t.householdId)],
);

/**
 * Metadados e marcas do banco central (EDU-81). O `finah_provisioner` é o dono; o `finah_app` só tem SELECT.
 * A migração da EDU-82 grava `backfill_closed` para fechar a cópia de `users` → `accounts` (A1): dali em diante
 * o central é a fonte do login, e copiar de novo reviveria contas apagadas ou senhas antigas.
 */
export const centralMeta = pgTable('central_meta', {
  key: varchar('key', { length: 60 }).primaryKey(),
  setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Auditoria de eventos de segurança da conta (EDU-82): troca de senha, 2FA, recuperação e logout global.
 * Gravada na mesma transação central da mudança em `accounts`. `account_id` fica sem FK para não bloquear
 * a exclusão da conta (LGPD). `after` só guarda os marcadores fechados (`mfa`, `security`, `remaining`),
 * nunca senha, hash, segredo/código TOTP, código de recuperação, token ou e-mail.
 */
export const accountAudit = pgTable(
  'account_audit',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    accountId: uuid('account_id').notNull(),
    action: varchar('action', { length: 60 }).notNull(),
    after: jsonb('after'),
    createdAt: createdAt(),
  },
  (t) => [index('account_audit_account_idx').on(t.accountId)],
);
