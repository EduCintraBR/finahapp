/**
 * Seed idempotente: 2 usuários (do .env), categorias (seed-data.ts) e a conta principal.
 * Pode rodar quantas vezes quiser:
 *  - usuários: upsert por email (nome, cor e senha voltam a ser os do .env);
 *  - categorias: só insere as que faltam (edições feitas no app são preservadas);
 *  - conta principal: criada uma única vez. O saldo inicial NUNCA é alterado por um novo seed,
 *    porque mudaria o saldo derivado de todo o histórico.
 *
 * Uso apenas em desenvolvimento e testes: `pnpm db:seed` (só roda com `NODE_ENV=development` ou `test` e fica fora da
 * imagem de produção). O `pnpm db:seed` usa `development` por padrão (`scripts/seed-dev.env`), mas um `NODE_ENV` do
 * ambiente ou do `.env` vence esse padrão.
 */
import { pathToFileURL } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isISODate } from '@/domain/dates';
import { tryParseBRL } from '@/domain/money';
import { hashPassword } from '@/server/auth/password';
import { FOUNDING_HOUSEHOLD_ID } from './backfill-central';
import { assertDatabaseName, CENTRAL_DB } from './central';
import { createCentralDb, type AnyCentralDB } from './central-client';
import { accounts, households, memberships } from './central-schema';
import { centralDatabaseUrl } from './central-setup';
import { createDb, type AnyDB } from './client';
import { ROLES, sanitizeErrorMessage } from './roles';
import { auditLog, bankAccounts, categories, users } from './schema';
import { seedCategories } from './seed-data';

const optional = (s: z.ZodType<string>) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), s.optional());

const userSchema = (n: 1 | 2) =>
  z.object({
    name: z
      .string({ error: `SEED_USER${n}_NAME é obrigatório.` })
      .trim()
      .min(1)
      .max(80),
    email: z
      .email({ error: `SEED_USER${n}_EMAIL precisa ser um email válido.` })
      .trim()
      .toLowerCase()
      .max(160),
    password: z
      .string({ error: `SEED_USER${n}_PASSWORD é obrigatório.` })
      .min(10, { error: `SEED_USER${n}_PASSWORD precisa ter pelo menos 10 caracteres.` }),
    color: optional(z.string().max(16)).transform((v) => v ?? null),
  });

export const seedConfigSchema = z
  .object({
    users: z.tuple([userSchema(1), userSchema(2)]),
    account: z.object({
      name: z.string().trim().min(1).max(80),
      openingBalance: z.string().transform((v, ctx) => {
        const r = tryParseBRL(v);
        if (!r.ok) {
          ctx.addIssue({ code: 'custom', message: `SEED_OPENING_BALANCE: ${r.error}` });
          return z.NEVER;
        }
        return r.value;
      }),
      openingBalanceDate: z.string().refine(isISODate, {
        error: 'SEED_OPENING_BALANCE_DATE precisa estar no formato AAAA-MM-DD.',
      }),
    }),
  })
  .refine((c) => c.users[0].email !== c.users[1].email, {
    error: 'Os dois usuários precisam de emails diferentes.',
  });

export type SeedConfig = z.output<typeof seedConfigSchema>;

export function seedConfigFromEnv(env: Record<string, string | undefined>): SeedConfig {
  const user = (n: 1 | 2) => ({
    name: env[`SEED_USER${n}_NAME`],
    email: env[`SEED_USER${n}_EMAIL`],
    password: env[`SEED_USER${n}_PASSWORD`],
    color: env[`SEED_USER${n}_COLOR`],
  });
  const parsed = seedConfigSchema.safeParse({
    users: [user(1), user(2)],
    account: {
      name: env.SEED_ACCOUNT_NAME || 'Conta principal',
      openingBalance: env.SEED_OPENING_BALANCE ?? '',
      openingBalanceDate: env.SEED_OPENING_BALANCE_DATE ?? '',
    },
  });
  if (!parsed.success) {
    throw new Error(
      `Configuração do seed inválida:\n${parsed.error.issues.map((i) => `  - ${i.message}`).join('\n')}`,
    );
  }
  return parsed.data;
}

export type SeedReport = {
  usersCreated: number;
  usersUpdated: number;
  categoriesCreated: number;
  accountCreated: boolean;
};

/** Lista de permissão (EDU-113): qualquer outro valor, inclusive NODE_ENV ausente ou vazio, é recusado. */
const SEED_ALLOWED_NODE_ENVS = new Set(['development', 'test']);

export function assertSeedAllowed(env: Record<string, string | undefined> = process.env): void {
  const raw = env.NODE_ENV;
  if (raw !== undefined && SEED_ALLOWED_NODE_ENVS.has(raw.trim().toLowerCase())) return;
  const received = raw === undefined ? 'NODE_ENV ausente' : `NODE_ENV=${JSON.stringify(raw)}`;
  throw new Error(
    `O seed só roda com NODE_ENV=development ou NODE_ENV=test (recebido: ${received}). Ele sobrescreve senhas de usuários.`,
  );
}

export type SeedCentralOptions = {
  db: AnyCentralDB;
  /** Nome do banco da Família (usado só quando `ensureHousehold` não é `false`). */
  dbName?: string;
  /**
   * `true` (padrão em chamadas diretas): garante a linha da Família em `households` (precisa de `finah_provisioner`
   * ou dono local). `false` (usado com `finah_app` depois do passo `household`): exige a linha já existente.
   */
  ensureHousehold?: boolean;
};

/**
 * Registra a Família inicial em `households` no central (idempotente).
 * Em ambientes com papéis mínimos, roda separado como `finah_provisioner` (`node dist/seed.mjs household`),
 * preservando `finah_app` sem INSERT em `households`.
 */
export async function seedHousehold(
  centralDb: AnyCentralDB,
  dbName: string,
): Promise<{ householdId: string; dbName: string; created: boolean }> {
  assertSeedAllowed();
  const validName = assertDatabaseName(dbName);
  if (validName === CENTRAL_DB) {
    throw new Error('O banco da Família não pode ser o banco central.');
  }
  // Import tardio: o módulo importa um JSON, que o carregador do Playwright (o E2E usa `seed` daqui) não aceita.
  const { EXPECTED_SCHEMA_VERSION } = await import('./schema-version');
  const inserted = await centralDb
    .insert(households)
    .values({
      id: FOUNDING_HOUSEHOLD_ID,
      dbName: validName,
      status: 'active',
      schemaVersion: EXPECTED_SCHEMA_VERSION,
    })
    .onConflictDoNothing({ target: households.id })
    .returning({ id: households.id });
  const [row] = await centralDb
    .select({ id: households.id, dbName: households.dbName, status: households.status })
    .from(households)
    .where(eq(households.id, FOUNDING_HOUSEHOLD_ID));
  if (!row || row.dbName !== validName || row.status !== 'active') {
    throw new Error('Linha da Família inicial no central diverge do esperado.');
  }
  return { householdId: row.id, dbName: row.dbName, created: inserted.length > 0 };
}

export async function seed(db: AnyDB, config: SeedConfig, central?: SeedCentralOptions): Promise<SeedReport> {
  assertSeedAllowed();
  const hashes = await Promise.all(config.users.map((u) => hashPassword(u.password)));

  const { report, seededUsers } = await db.transaction(async (tx) => {
    const report: SeedReport = {
      usersCreated: 0,
      usersUpdated: 0,
      categoriesCreated: 0,
      accountCreated: false,
    };
    const seededUsers: {
      id: string;
      name: string;
      email: string;
      passwordHash: string;
      role: 'titular' | 'conjuge';
    }[] = [];

    for (const [i, u] of config.users.entries()) {
      const values = {
        name: u.name,
        email: u.email,
        passwordHash: hashes[i]!,
        color: u.color,
      };
      const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, u.email));
      let id: string;
      if (existing) {
        // EDU-162: o seed deixa o tour como visto (senão ele abriria por cima de todos os e2e); mantém a data que já houver
        await tx
          .update(users)
          .set({ ...values, tourVistoEm: sql`coalesce(${users.tourVistoEm}, now())` })
          .where(eq(users.id, existing.id));
        id = existing.id;
        report.usersUpdated++;
      } else {
        const [created] = await tx
          .insert(users)
          .values({ ...values, tourVistoEm: new Date() })
          .returning({ id: users.id });
        id = created!.id;
        await tx.insert(auditLog).values({
          entity: 'users',
          entityId: id,
          action: 'CREATE',
          after: { name: u.name, email: u.email, source: 'SEED' },
        });
        report.usersCreated++;
      }
      seededUsers.push({
        id,
        name: u.name,
        email: u.email,
        passwordHash: hashes[i]!,
        role: i === 0 ? 'titular' : 'conjuge',
      });
    }

    for (const kind of ['EXPENSE', 'INCOME'] as const) {
      const rows = seedCategories[kind].map((c) => ({
        name: c.name,
        kind,
        icon: c.icon,
        aliases: [...c.aliases],
      }));
      const inserted = await tx
        .insert(categories)
        .values(rows)
        .onConflictDoNothing()
        .returning({ id: categories.id });
      report.categoriesCreated += inserted.length;
    }

    const [primary] = await tx
      .select({ id: bankAccounts.id })
      .from(bankAccounts)
      .where(eq(bankAccounts.isPrimary, true));
    if (!primary) {
      const after = {
        name: config.account.name,
        isPrimary: true,
        openingBalanceCents: config.account.openingBalance,
        openingBalanceDate: config.account.openingBalanceDate,
      };
      const [created] = await tx.insert(bankAccounts).values(after).returning({ id: bankAccounts.id });
      await tx.insert(auditLog).values({
        entity: 'bank_accounts',
        entityId: created!.id,
        action: 'CREATE',
        after: { ...after, source: 'SEED' },
      });
      report.accountCreated = true;
    }

    // Sanidade: o seed precisa terminar com exatamente 2 usuários e 1 conta principal.
    const [{ count } = { count: 0 }] = await tx.select({ count: sql<number>`count(*)::int` }).from(users);
    if (count !== 2) throw new Error(`Esperava 2 usuários após o seed, encontrei ${count}.`);

    return { report, seededUsers };
  });

  if (central) {
    if (central.ensureHousehold !== false) {
      await seedHousehold(central.db, central.dbName ?? 'finah');
    }
    await central.db.transaction(async (tx) => {
      const [hh] = await tx
        .select({ id: households.id })
        .from(households)
        .where(eq(households.id, FOUNDING_HOUSEHOLD_ID));
      if (!hh) {
        throw new Error('Família inicial não encontrada no central: rode o passo household antes do seed.');
      }
      for (const u of seededUsers) {
        const [byId] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, u.id));
        if (byId) {
          // Atualiza só colunas liberadas a finah_app em ACCOUNT_LOGIN_UPDATE (nunca status).
          await tx
            .update(accounts)
            .set({ name: u.name, passwordHash: u.passwordHash, updatedAt: new Date() })
            .where(eq(accounts.id, u.id));
        } else {
          await tx.insert(accounts).values({
            id: u.id,
            email: u.email,
            name: u.name,
            passwordHash: u.passwordHash,
          });
        }
        await tx
          .insert(memberships)
          .values({ accountId: u.id, householdId: FOUNDING_HOUSEHOLD_ID, role: u.role })
          .onConflictDoNothing({ target: memberships.accountId });
      }
    });
  }

  return report;
}

/**
 * Mensagem do erro com a causa do Postgres. O Drizzle põe os parâmetros da consulta (e-mail, hash da senha) na
 * mensagem, depois de `params:`: esse trecho nunca é impresso.
 */
export function describeSeedError(err: unknown): string {
  const message = (err instanceof Error ? err.message : String(err)).split('\nparams:')[0]!;
  const cause =
    err instanceof Error ? (err.cause as { message?: string; code?: string } | undefined) : undefined;
  const code = cause?.code ?? (err as { code?: string } | null | undefined)?.code;
  const reason = cause?.message || cause?.code;
  // 3D000 = banco não existe; 42P01 = tabela não existe.
  const hint =
    code === '3D000' || code === '42P01'
      ? ' Rode `pnpm db:migrate` antes (cria também o banco central).'
      : '';
  return sanitizeErrorMessage(`${message}${reason ? ` (causa: ${reason})` : ''}${hint}`, []);
}

export async function runSeedCli(
  env: Record<string, string | undefined> = process.env,
  deps: {
    createDb?: typeof createDb;
    createCentralDb?: typeof createCentralDb;
    log?: (...args: unknown[]) => void;
    error?: (...args: unknown[]) => void;
  } = {},
  args: readonly string[] = process.argv.slice(2),
): Promise<number> {
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  try {
    assertSeedAllowed(env);
  } catch (err) {
    error(`[seed] ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  const url = env.DATABASE_URL;
  if (!url) {
    error('[seed] DATABASE_URL não definida.');
    return 1;
  }
  const openFamily = deps.createDb ?? createDb;
  const openCentral = deps.createCentralDb ?? createCentralDb;
  const centralUrl = env.CENTRAL_DATABASE_URL || centralDatabaseUrl(url);

  if (args[0] === 'household') {
    const { client: familyClient } = openFamily(url, { max: 1 });
    const { db: centralDb, client: centralClient } = openCentral(centralUrl, { max: 1 });
    try {
      const [ctx] = await familyClient.unsafe<{ db_name: string; usr: string; is_superuser: boolean }[]>(
        `SELECT current_database() AS db_name, current_user AS usr, current_setting('is_superuser') = 'on' AS is_superuser`,
      );
      if (ctx?.is_superuser || ctx?.usr !== ROLES.provisioner) {
        throw new Error(`O passo household roda apenas como ${ROLES.provisioner} (nunca superusuário).`);
      }
      const res = await seedHousehold(centralDb, ctx.db_name);
      log('[seed] household ok:', { dbName: res.dbName, created: res.created });
      return 0;
    } catch (err) {
      error(`[seed] falhou: ${describeSeedError(err)}`);
      return 1;
    } finally {
      await Promise.all([familyClient.end(), centralClient.end()]);
    }
  }

  const { db, client } = openFamily(url, { max: 1 });
  const { db: centralDb, client: centralClient } = openCentral(centralUrl, { max: 1 });
  try {
    const ensureHousehold = env.SEED_SKIP_HOUSEHOLD !== '1';
    const dbName = new URL(url).pathname.replace(/^\/+/, '');
    const report = await seed(db, seedConfigFromEnv(env), { db: centralDb, dbName, ensureHousehold });
    log('[seed] ok:', report);
    if (!report.accountCreated) log('[seed] conta principal já existia: saldo inicial mantido.');
    return 0;
  } catch (err) {
    error(`[seed] falhou: ${describeSeedError(err)}`);
    return 1;
  } finally {
    await Promise.all([client.end(), centralClient.end()]);
  }
}

// O nome do arquivo também conta, como em `roles.ts`: empacotado em outro script, `import.meta.url` é o do pacote.
const entry = process.argv[1];
const isMain =
  entry !== undefined &&
  import.meta.url === pathToFileURL(entry).href &&
  /(^|[\\/])seed\.(ts|mjs)$/.test(entry);
if (isMain) {
  process.exitCode = await runSeedCli();
}
