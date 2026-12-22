/**
 * Aplica as migrações de `drizzle/` (as mesmas que o teste de aceitação usa).
 * Dev: passo do `pnpm db:migrate`, depois dos papéis e do banco central (EDU-218). Docker: serviço one-shot
 * `migrate` (`node dist/migrate.mjs`), na mesma ordem.
 *
 * Segura a mesma trava do migrate das Famílias no banco central (E4): o banco principal também é uma Família,
 * e duas publicações em paralelo não podem aplicar `drizzle/` nele ao mesmo tempo. Sem central, roda sem trava.
 */
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { pathToFileURL } from 'node:url';
import { CENTRAL_DB } from './central';
import { centralDatabaseUrl } from './central-setup';
import { createDb } from './client';
import { withOptionalCentralLock } from './migrate-lock';

export async function runMigrate(
  url: string,
  options: { centralDb?: string; migrationsFolder?: string; log?: (line: string) => void } = {},
): Promise<void> {
  const log = options.log ?? (() => {});
  const migrationsFolder = options.migrationsFolder ?? process.env.MIGRATIONS_DIR ?? 'drizzle';
  await withOptionalCentralLock(
    centralDatabaseUrl(url, options.centralDb ?? CENTRAL_DB),
    async () => {
      const { db, client } = createDb(url, { max: 1 });
      try {
        // A versão anterior segue no ar durante o migrate (EDU-151): sem trava livre em 5s, falha e nada é trocado.
        await client.unsafe("SET lock_timeout = '5s'");
        await migrate(db, { migrationsFolder });
      } finally {
        await client.end();
      }
    },
    log,
  );
}

// Mesmo cuidado do central-setup.ts: só roda como entrada, nunca empacotado dentro de outro script.
const entry = process.argv[1];
const isMain =
  entry !== undefined &&
  import.meta.url === pathToFileURL(entry).href &&
  /(^|[\\/])migrate\.(ts|mjs)$/.test(entry);
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('[migrate] DATABASE_URL não definida.');
    process.exit(1);
  }
  try {
    await runMigrate(url, { log: (line) => console.log(line) });
    console.log('[migrate] migrações aplicadas.');
  } catch (err) {
    console.error('[migrate] falhou:', err);
    process.exitCode = 1;
  }
}
