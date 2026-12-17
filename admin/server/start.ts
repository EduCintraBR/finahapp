/**
 * Partida do contêiner do painel: confere a configuração e o login no banco e só então abre a porta. O `server.js` do
 * standalone não serve aqui: ele abre a porta primeiro e não deixa barrar o pedido antes do Next.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminLoginProblems, hasAdminIdentity } from '../../src/db/admin-login';
import { ROLES, sanitizeErrorMessage } from '../../src/db/roles';
import { openAdminDb } from './db';
import { adminConfigFromEnv, type AdminDbConfig } from './env';
import { isAllowed } from './guard';

const PORT = 3000;

async function checkDatabaseLogin(db: AdminDbConfig): Promise<void> {
  const sql = openAdminDb(db, 1);
  try {
    if (!(await hasAdminIdentity(sql))) throw new Error(`a conexão não entrou como ${ROLES.admin}.`);
    const problems = await adminLoginProblems(sql);
    if (problems.length > 0) throw new Error(`${ROLES.adminLogin} fora do esperado: ${problems.join('; ')}.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function start(): Promise<void> {
  const config = adminConfigFromEnv();
  await checkDatabaseLogin(config.db);

  const dir = dirname(fileURLToPath(import.meta.url));
  const build = JSON.parse(readFileSync(join(dir, '.next/required-server-files.json'), 'utf8'));
  // O mesmo que o server.js gerado pelo Next faz: no standalone não há next.config para ler.
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(build.config);
  const { default: next } = await import('next');
  const app = next({ dev: false, dir, hostname: '0.0.0.0', port: PORT });
  await app.prepare();
  const handle = app.getRequestHandler();

  const server = createServer((req, res) => {
    const allowed = isAllowed(
      { url: req.url, host: req.headers.host, remoteAddress: req.socket.remoteAddress },
      config,
    );
    if (!allowed) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
      res.end('Acesso recusado.\n');
      return;
    }
    void handle(req, res);
  });
  // O painel não usa WebSocket.
  server.on('upgrade', (_req, socket) => socket.destroy());
  server.listen(PORT, '0.0.0.0', () => console.log(`[painel] no ar na porta ${PORT}.`));
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0));
}

start().catch((err: unknown) => {
  const secrets = [process.env.FINAH_ADMIN_DB_PASSWORD ?? '', process.env.ADMIN_AUTH_SECRET ?? ''];
  console.error(`[painel] partida recusada: ${sanitizeErrorMessage(err, secrets)}`);
  process.exit(1);
});
