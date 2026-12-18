/**
 * Prepara o banco central `finah_central` no deploy (EDU-80). Docker: serviço one-shot `migrate`, depois do banco da
 * Família, em 3 passos, cada um num processo com só a credencial que precisa:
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
  assertDatabaseName,
  CENTRAL_DB,
  ensureCentralDatabase,
  restrictSystemDatabases,
} from './central';
import { sanitizeErrorMessage } from './roles';

export const CENTRAL_STEPS = ['prepare', 'migrate', 'grants'] as const;
export type CentralStep = (typeof CENTRAL_STEPS)[number];

export function isCentralStep(value: string | undefined): value is CentralStep {
  return (CENTRAL_STEPS as readonly string[]).includes(value ?? '');
}

/** A mesma URL (usuário, senha, host), apontando para o banco `name`. */
export function centralDatabaseUrl(url: string, name: string = CENTRAL_DB): string {
  const u = new URL(url);
  u.pathname = `/${assertDatabaseName(name)}`;
  return u.toString();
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
  const open = (url: string) => postgres(url, { max: 1, onnotice: () => {} });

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
