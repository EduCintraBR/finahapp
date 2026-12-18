/**
 * Configuração do E2E. Usa o Postgres do `.env` (DATABASE_URL), mas num banco à parte: finah_e2e.
 * Nunca toca no banco de uso real.
 */
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const base = process.env.DATABASE_URL;
if (!base) throw new Error('E2E: defina DATABASE_URL no .env (Postgres do docker compose).');

const url = new URL(base);
export const E2E_DB = 'finah_e2e';
export const E2E_CENTRAL_DB = 'finah_e2e_central';
const e2eUrl = new URL(url);
e2eUrl.pathname = `/${E2E_DB}`;
const e2eCentralUrl = new URL(url);
e2eCentralUrl.pathname = `/${E2E_CENTRAL_DB}`;
const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';

export const e2eEnv = {
  baseURL: 'http://localhost:3100',
  databaseUrl: e2eUrl.toString(),
  centralDatabaseUrl: e2eCentralUrl.toString(),
  adminUrl: adminUrl.toString(),
  authSecret: 'e2e-secret-nao-usar-em-producao-0123456789',
  users: {
    rodrigo: { name: 'Rodrigo', email: 'rodrigo@e2e.test', password: 'senha-e2e-rodrigo' },
    tatiane: { name: 'Tatiane', email: 'tatiane@e2e.test', password: 'senha-e2e-tatiane' },
  },
  openingBalance: '1.000,00',
};
