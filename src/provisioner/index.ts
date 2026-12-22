import { setTimeout as wait } from 'node:timers/promises';
import postgres from 'postgres';
import { centralDatabaseUrl } from '../db/central-setup';
import { PROVISION_CENTRAL_LOCK_TIMEOUT_MS } from '../db/provision-household';
import { ROLES } from '../db/roles';
import { errorCode } from '../server/error-code';
import { runAttempt } from './attempt';
import { claimSignup, cleanSignup, cleanUnsavedCodes, drain, UNSAVED_CLEANUP_PER_CYCLE } from './requests';
import { clearStatus, reportStatus } from './status';

async function main() {
  const url = centralDatabaseUrl(process.env.CENTRAL_DATABASE_URL ?? '');
  const file = process.env.PROVISIONER_STATUS_FILE;
  if (!file) throw new Error('Configuração ausente.');
  // Uma conexão segura a trava de sessão e outra atualiza o estado.
  const sql = postgres(url, {
    max: 2,
    onnotice: () => {},
    connection: { lock_timeout: PROVISION_CENTRAL_LOCK_TIMEOUT_MS },
  });
  let running = true;
  process.once('SIGTERM', () => {
    running = false;
  });
  process.once('SIGINT', () => {
    running = false;
  });
  try {
    const [role] = await sql`SELECT current_user AS name, current_setting('is_superuser') AS elevated`;
    if (role?.name !== ROLES.provisioner || role.elevated !== 'off') throw new Error('Papel inválido.');
    // Sem isso, o arquivo da versão anterior faria o healthcheck passar antes do 1º ciclo desta.
    await clearStatus(file);
    let cleanupAt = 0;
    while (running) {
      try {
        if (Date.now() >= cleanupAt) {
          while (running && (await cleanSignup(sql))) {
            /* uma transação por cadastro */
          }
          // "Guardei" vencido (EDU-202), com teto por ciclo.
          await drain(
            () => cleanUnsavedCodes(sql),
            () => running,
            UNSAVED_CLEANUP_PER_CYCLE,
          );
          cleanupAt = Date.now() + 900_000;
        }
        const full = (await claimSignup(sql)) === 'full' ? 1 : 0;
        const report = () => reportStatus(sql, file, full, console.error);
        await runAttempt(sql, { url, report, log: console.error, running: () => running });
        await report();
      } catch (err) {
        console.error(`[provision] cycle code=${errorCode(err)}`);
      }
      if (running) await wait(5_000);
    }
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(`[provision] start code=${errorCode(err)}`);
  process.exitCode = 1;
});
