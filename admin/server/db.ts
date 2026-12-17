/** Conexão do painel com o banco central, e só com ele. Os dados vão por partes, nunca numa URL montada. */
import postgres from 'postgres';
import { ROLES } from '../../src/db/roles';
import { adminDbConfigFromEnv, type AdminDbConfig } from './env';

export function openAdminDb(config: AdminDbConfig, max = 2): postgres.Sql {
  return postgres({
    ...config,
    username: ROLES.adminLogin,
    // O papel aceita 3 conexões: 2 do painel e 1 de folga.
    max,
    connect_timeout: 10,
    onnotice: () => {},
  });
}

let pool: postgres.Sql | undefined;

export function adminDb(): postgres.Sql {
  return (pool ??= openAdminDb(adminDbConfigFromEnv()));
}
