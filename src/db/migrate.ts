/**
 * Aplica as migrações de `drizzle/` (as mesmas que o teste de aceitação usa).
 * Dev: `pnpm db:migrate`. Docker: serviço one-shot `migrate` (`node dist/migrate.mjs`).
 */
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from './client';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('[migrate] DATABASE_URL não definida.');
  process.exit(1);
}

const { db, client } = createDb(url, { max: 1 });
try {
  // A versão anterior segue no ar durante o migrate (EDU-151): sem trava livre em 5s, falha e nada é trocado.
  await client.unsafe("SET lock_timeout = '5s'");
  await migrate(db, { migrationsFolder: process.env.MIGRATIONS_DIR ?? 'drizzle' });
  console.log('[migrate] migrações aplicadas.');
} catch (err) {
  console.error('[migrate] falhou:', err);
  process.exitCode = 1;
} finally {
  await client.end();
}
