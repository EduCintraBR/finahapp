/**
 * Prepara o banco central `finah_central` no deploy (EDU-80). Docker: serviço one-shot `migrate`, antes do banco da
 * Família (EDU-210), em 3 passos, cada um num processo com só a credencial que precisa:
 *
 *   node dist/central.mjs prepare   superusuário: tira o CONNECT de PUBLIC em `postgres`/`template1`, cria o central
 *                                   (template0, sem CONNECT de PUBLIC) e aplica donos e privilégios (1ª passada,
 *                                   sem conferir o catálogo: o banco ainda é o da versão anterior)
 *   node dist/central.mjs migrate   finah_provisioner: aplica `drizzle-central/`
 *   node dist/central.mjs grants    superusuário: reaplica os privilégios, exigindo todas as tabelas, e confere o
 *                                   catálogo inteiro (2ª passada)
 *
 * `DATABASE_URL` aponta para qualquer banco do cluster (o da Família); o script troca só o nome do banco.
 */
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { applySqlMigrations } from './apply-migrations';
import {
  applyCentralGrants,
  CENTRAL_DB,
  ensureCentralDatabase,
  restrictSystemDatabases,
  sanitizeDatabaseUrl,
} from './central';
import { sanitizeErrorMessage } from './roles';

/** Limite por espera de trava, inclusive nas consultas que antecedem as migrações. */
export const MIGRATION_LOCK_TIMEOUT_MS = 5_000;

export const CENTRAL_STEPS = ['prepare', 'migrate', 'grants'] as const;
export type CentralStep = (typeof CENTRAL_STEPS)[number];

export function isCentralStep(value: string | undefined): value is CentralStep {
  return (CENTRAL_STEPS as readonly string[]).includes(value ?? '');
}

/** A mesma URL (usuário, senha, host), apontando para o banco `name`, com query params validados/limpos. */
export function centralDatabaseUrl(url: string, name: string = CENTRAL_DB): string {
  return sanitizeDatabaseUrl(url, name);
}

async function tableExists(sql: postgres.Sql, qualifiedName: string): Promise<boolean> {
  const [row] = await sql.unsafe<{ exists: boolean }[]>('SELECT to_regclass($1) IS NOT NULL AS exists', [
    qualifiedName,
  ]);
  return Boolean(row?.exists);
}

/**
 * Trava fail-closed (EDU-82): antes de aplicar `drizzle-central/` (que inclui a 0003 gravando `backfill_closed`),
 * recusa seguir se já há usuários em `public.users` na Família, `backfill_closed` ainda não existe em
 * `central_meta` e `public.accounts` ainda não existe ou está vazia. Banco novo (`users` vazia) e ambiente já
 * migrado (`accounts` populada ou `backfill_closed` presente) passam normalmente.
 */
async function assertCentralMigrateSafe(
  familyUrl: string,
  central: postgres.Sql,
  open: (url: string) => postgres.Sql,
): Promise<void> {
  if (await tableExists(central, 'public.central_meta')) {
    const [closed] = await central.unsafe<{ ok: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM public.central_meta WHERE key = 'backfill_closed') AS ok`,
    );
    if (closed?.ok) return;
  }
  if (await tableExists(central, 'public.accounts')) {
    const [hasAccounts] = await central.unsafe<{ ok: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM public.accounts LIMIT 1) AS ok`,
    );
    if (hasAccounts?.ok) return;
  }

  const family = open(familyUrl);
  try {
    if (!(await tableExists(family, 'public.users'))) return;
    const [hasUsers] = await family.unsafe<{ ok: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM public.users LIMIT 1) AS ok`,
    );
    if (hasUsers?.ok) {
      throw new Error(
        'Migração do banco central recusada: public.users já tem usuários, mas public.accounts está vazia e backfill_closed ainda não existe. Rode o backfill e --conferir antes de publicar esta versão.',
      );
    }
  } finally {
    await family.end();
  }
}

export interface CentralStepOptions {
  dbName?: string;
  migrationsFolder?: string;
}

export async function runCentralStep(
  step: CentralStep,
  databaseUrl: string,
  options: CentralStepOptions = {},
): Promise<void> {
  const dbName = options.dbName ?? CENTRAL_DB;
  const open = (url: string) =>
    postgres(url, { max: 1, onnotice: () => {}, connection: { lock_timeout: MIGRATION_LOCK_TIMEOUT_MS } });

  if (step === 'prepare') {
    const cluster = open(databaseUrl);
    try {
      const [ctx] = await cluster.unsafe<{ is_superuser: boolean }[]>(
        `SELECT current_setting('is_superuser') = 'on' AS is_superuser`,
      );
      if (!ctx?.is_superuser) {
        throw new Error('Conexão precisa ser superusuário.');
      }
      await restrictSystemDatabases(cluster);
      await ensureCentralDatabase(cluster, dbName);
    } finally {
      await cluster.end();
    }
  }

  const central = open(centralDatabaseUrl(databaseUrl, dbName));
  try {
    if (step === 'migrate') {
      await assertCentralMigrateSafe(databaseUrl, central, open);
      await applySqlMigrations(
        central,
        options.migrationsFolder ?? process.env.CENTRAL_MIGRATIONS_DIR ?? 'drizzle-central',
      );
    } else {
      await applyCentralGrants(central, {
        requireAllTables: step === 'grants',
        verifyCatalog: step === 'grants',
      });
    }
  } finally {
    await central.end();
  }
}

// Confere também o nome do arquivo de entrada: empacotado dentro de outro script, o `import.meta.url` deste módulo
// é o do pacote, e o bloco rodaria junto (mesmo cuidado do roles.ts).
const entry = process.argv[1];
const isMain =
  entry !== undefined &&
  import.meta.url === pathToFileURL(entry).href &&
  /(^|[\\/])(central-setup\.ts|central\.mjs)$/.test(entry);
if (isMain) {
  const step = process.argv[2];
  const url = process.env.DATABASE_URL;
  if (!isCentralStep(step)) {
    console.error(`[central] passo inválido. Use: ${CENTRAL_STEPS.join(' | ')}.`);
    process.exit(64);
  }
  if (!url) {
    console.error('[central] DATABASE_URL não definida.');
    process.exit(1);
  }
  try {
    await runCentralStep(step, url);
    console.log(`[central] ${step}: ok.`);
  } catch (err) {
    const password = URL.canParse(url) ? new URL(url).password : '';
    console.error(`[central] ${step} falhou: ${sanitizeErrorMessage(err, [password])}`);
    process.exitCode = 1;
  }
}
