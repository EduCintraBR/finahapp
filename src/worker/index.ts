/**
 * Container `worker`: jobs em pg-boss (mesma imagem do app, outro entrypoint).
 * - heartbeat (5 min): prova de vida (arquivo no volume `ops_status` + watchdog em memória).
 * - recurring-generate (todo dia 00:05 e ao subir): materializa as ocorrências de fixos (Fase 2).
 */
import { PgBoss } from 'pg-boss';
import { createDb } from '@/db/client';
import { DEFAULT_TZ, today } from '@/domain/dates';
import { generateBenefitCredits } from '@/server/benefits';
import { generateOccurrences } from '@/server/recurring';
import { createHeartbeatMonitor, gracefulWatchdogExit, HEARTBEAT_CRON, heartbeatConfig } from './heartbeat';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('[worker] DATABASE_URL não definida.');
  process.exit(1);
}

const boss = new PgBoss({ connectionString: url, schema: 'pgboss' });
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
await boss.schedule(HEARTBEAT, HEARTBEAT_CRON, null, { tz: DEFAULT_TZ });
await boss.work(HEARTBEAT, async () => {
  await heartbeat.recordHeartbeat();
});

const { db } = createDb(url, { max: 2 });
const GENERATE = 'recurring-generate';
await boss.createQueue(GENERATE);
// Diário (não só no dia 1º): se o worker ficou fora do ar, o próximo dia recupera (idempotente).
await boss.schedule(GENERATE, '5 0 * * *', null, { tz: DEFAULT_TZ });
await boss.work(GENERATE, async () => {
  const created = await generateOccurrences(db, today());
  console.log(`[worker] ocorrências geradas: ${created}`);
  const credits = await generateBenefitCredits(db, today());
  console.log(`[worker] créditos de benefícios: ${credits}`);
});
await boss.send(GENERATE, null);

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
