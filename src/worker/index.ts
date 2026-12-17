/**
 * Container `worker`: jobs em pg-boss (mesma imagem do app, outro entrypoint).
 * - A fila fica no banco central (EDU-85); o conteúdo dos jobs leva só ids (`jobData`).
 * - heartbeat (5 min): prova de vida (arquivo no volume `ops_status` + watchdog em memória).
 * - recurring-generate (todo dia 00:05 e ao subir): em cada Família `active` ou `blocked`, uma por vez, materializa
 *   as ocorrências de fixos (Fase 2) e os créditos de benefícios, cada um protegido; grava o total em
 *   `worker-jobs.json` (ver jobs-status.ts e household-dbs.ts).
 */
import { PgBoss } from 'pg-boss';
import { sanitizeDatabaseUrl } from '@/db/central';
import { createCentralDb } from '@/db/central-client';
import { DEFAULT_TZ, today } from '@/domain/dates';
import { generateBenefitCredits } from '@/server/benefits';
import { generateOccurrences } from '@/server/recurring';
import { createHeartbeatMonitor, gracefulWatchdogExit, HEARTBEAT_CRON, heartbeatConfig } from './heartbeat';
import { forEachHousehold, listWorkerHouseholds, readWorkerHousehold } from './household-dbs';
import { jobData } from './job-data';
import { generateHousehold, resolveWorkerJobsStatusFile, runGenerationJob } from './jobs-status';

// Os dois com `finah_app`: DATABASE_URL dá o usuário e o servidor dos bancos das Famílias (só o caminho muda).
const url = process.env.DATABASE_URL;
const centralUrl = process.env.CENTRAL_DATABASE_URL;
if (!url || !centralUrl) {
  console.error('[worker] DATABASE_URL e CENTRAL_DATABASE_URL são obrigatórias.');
  process.exit(1);
}

// Schema `pgboss` do central já é criado e atribuído ao `finah_app` pelo passo de permissões do central
// (`central.mjs grants`), sem CREATE no banco para o app.
const boss = new PgBoss({
  connectionString: sanitizeDatabaseUrl(centralUrl),
  schema: 'pgboss',
  createSchema: false,
  max: 4,
});
boss.on('error', (err) => console.error('[worker] erro no pg-boss:', err));

let stopping = false;

// Watchdog em memória: não captura congelamento total do event loop (coberto pelo healthcheck e `/api/health/ops`).
const heartbeat = createHeartbeatMonitor({
  ...heartbeatConfig(),
  onWatchdogTimeout: async () => {
    if (stopping) return;
    stopping = true;
    await gracefulWatchdogExit({
      stopBoss: (opts) => boss.stop(opts),
      exit: (code) => process.exit(code),
    });
  },
});

await boss.start();
await heartbeat.recordBoot();
heartbeat.startWatchdog();

// Limpeza idempotente de agendamento/fila legados do bot removido (T1).
const LEGACY_BOT_REMINDERS = 'bot-reminders';
await boss.unschedule(LEGACY_BOT_REMINDERS).catch(() => {});
await boss.deleteQueue(LEGACY_BOT_REMINDERS).catch(() => {});

const HEARTBEAT = 'heartbeat';
await boss.createQueue(HEARTBEAT);
await boss.schedule(HEARTBEAT, HEARTBEAT_CRON, jobData(null), { tz: DEFAULT_TZ });
await boss.work(HEARTBEAT, async () => {
  await heartbeat.recordHeartbeat();
});

// Central só para ler a lista de Famílias.
const { db: central } = createCentralDb(centralUrl, { max: 1 });
const GENERATE = 'recurring-generate';
await boss.createQueue(GENERATE);
// Diário (não só no dia 1º): se o worker ficou fora do ar, o próximo dia recupera (idempotente).
await boss.schedule(GENERATE, '5 0 * * *', jobData(null), { tz: DEFAULT_TZ });
const jobsStatusFile = resolveWorkerJobsStatusFile();
await boss.work(GENERATE, async () => {
  const day = today();
  // Uma Família por vez; fixos e benefícios independentes. O total (só horário e contagem) vai para a saúde interna.
  await runGenerationJob({
    runAll: async () =>
      forEachHousehold({
        households: await listWorkerHouseholds(central),
        reload: (householdId) => readWorkerHousehold(central, householdId),
        baseUrl: url,
        run: (db, householdId) =>
          generateHousehold(householdId, {
            recurring: () => generateOccurrences(db, day),
            benefits: () => generateBenefitCredits(db, day),
          }),
      }),
    statusFile: jobsStatusFile,
  });
});
await boss.send(GENERATE, jobData(null));

console.log('[worker] pg-boss iniciado.');

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[worker] ${signal} recebido, encerrando…`);
  heartbeat.stopWatchdog();
  await boss.stop({ graceful: true, timeout: 10_000 });
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
