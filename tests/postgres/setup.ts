// Preparo do projeto `roles` (vitest.config.ts): roda antes de cada arquivo de `tests/postgres/`, antes dos imports dele.
// Os arquivos leem `DATABASE_URL`; aqui ele passa a ser sempre o `TEST_DATABASE_URL` já conferido. Como
// `process.loadEnvFile` não troca variável já definida, um `.env` lido depois não muda o banco.
import { localTestDatabaseUrl } from './test-database-url';

process.env.DATABASE_URL = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
process.env.CENTRAL_DATABASE_URL = '';
