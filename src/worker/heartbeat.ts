/**
 * Prova de vida (liveness) e watchdog em memória do container `worker`.
 *
 * - Arquivo de vida: default `/ops-status/worker/worker-heartbeat` quando `/ops-status/worker`
 *   existir (subpasta isolada no volume compartilhado `ops_status`), com fallback
 *   `/tmp/finah-worker-heartbeat` em ambiente local/testes (ou caminho explícito em
 *   `WORKER_HEARTBEAT_FILE`). Gravado atomicamente no boot (após `boss.start()`) e a cada execução
 *   bem-sucedida do job `heartbeat` (a cada 5 min).
 * - Watchdog em memória: conta o tempo desde o último `heartbeat` usando apenas `lastHeartbeatAt`
 *   em memória — NUNCA pelo `mtime` do arquivo (o volume sobrevive ao restart e um arquivo velho
 *   causaria loop de reinício). Ao estourar a janela (padrão 15 min), encerra `pg-boss` de forma
 *   limpa com timeout antes de sair com código 1.
 * - Limite conhecido: watchdog e job `heartbeat` rodam no mesmo processo Node; se o event loop
 *   congelar completamente, o timer do watchdog não dispara. O healthcheck do Docker Compose
 *   (`node -e` com `statSync` sobre o arquivo de heartbeat) e o monitor externo (PULL em
 *   `GET /api/health/ops`) cobrem esse caso.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const HEARTBEAT_CRON = '*/5 * * * *';
export const DEFAULT_OPS_WORKER_DIR = '/ops-status/worker';
export const DEFAULT_OPS_HEARTBEAT_FILE = '/ops-status/worker/worker-heartbeat';
export const FALLBACK_HEARTBEAT_FILE = '/tmp/finah-worker-heartbeat';
export const DEFAULT_WATCHDOG_MS = 15 * 60 * 1000;
export const DEFAULT_WATCHDOG_CHECK_INTERVAL_MS = 60 * 1000;
export const DEFAULT_BOSS_STOP_TIMEOUT_MS = 10_000;

export type HeartbeatConfig = {
  filePath: string;
  watchdogMs: number;
};

/**
 * Resolve o caminho do arquivo de heartbeat:
 * 1. `WORKER_HEARTBEAT_FILE` explícito, se definido;
 * 2. `/ops-status/worker/worker-heartbeat`, se o diretório `/ops-status/worker` existir;
 * 3. `/tmp/finah-worker-heartbeat` como fallback em ambiente local/testes.
 */
export function resolveWorkerHeartbeatFile(
  env: Record<string, string | undefined> = process.env,
  dirExists: (path: string) => boolean = existsSync,
): string {
  const configured = env.WORKER_HEARTBEAT_FILE?.trim();
  if (configured) return configured;
  return dirExists(DEFAULT_OPS_WORKER_DIR) ? DEFAULT_OPS_HEARTBEAT_FILE : FALLBACK_HEARTBEAT_FILE;
}

function parseWatchdogMs(raw: string | undefined, warn: (msg: string) => void): number {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_WATCHDOG_MS;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    warn(`[worker] WORKER_WATCHDOG_MS inválido; usando padrão de ${DEFAULT_WATCHDOG_MS} ms.`);
    return DEFAULT_WATCHDOG_MS;
  }
  return parsed;
}

export function heartbeatConfig(
  env: Record<string, string | undefined> = process.env,
  opts: { warn?: (msg: string) => void; dirExists?: (path: string) => boolean } = {},
): HeartbeatConfig {
  const warn = opts.warn ?? console.warn;
  const filePath = resolveWorkerHeartbeatFile(env, opts.dirExists);
  const watchdogMs = parseWatchdogMs(env.WORKER_WATCHDOG_MS, warn);
  return { filePath, watchdogMs };
}

/** Grava timestamp ISO atomicamente (arquivo temporário + rename), atualizando o mtime. */
export async function writeHeartbeatFile(filePath: string, nowMs: number): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  const payload = `${new Date(nowMs).toISOString()}\n`;
  try {
    await writeFile(tmpPath, payload, 'utf8');
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export type WatchdogExitOptions = {
  stopBot?: () => Promise<unknown>;
  stopBoss: (opts: { graceful: true; timeout: number }) => Promise<unknown>;
  exit: (code: number) => void;
  stopTimeoutMs?: number;
  error?: (msg: string, err?: unknown) => void;
};

/**
 * Encerra recursos do worker (bot + pg-boss com timeout) antes de sair com código 1 no watchdog.
 * Garante que o processo sempre sai mesmo se `boss.stop` lançar erro ou travar além do limite.
 */
export async function gracefulWatchdogExit(opts: WatchdogExitOptions): Promise<void> {
  const stopTimeoutMs = opts.stopTimeoutMs ?? DEFAULT_BOSS_STOP_TIMEOUT_MS;
  const error = opts.error ?? console.error;

  const stopAll = async () => {
    if (opts.stopBot) {
      try {
        await opts.stopBot();
      } catch (err) {
        error('[worker] erro ao parar bot durante encerramento do watchdog:', err);
      }
    }
    try {
      await opts.stopBoss({ graceful: true, timeout: stopTimeoutMs });
    } catch (err) {
      error('[worker] erro ao encerrar pg-boss durante encerramento do watchdog:', err);
    }
  };

  let guardTimer: ReturnType<typeof setTimeout> | null = null;
  const hardTimeoutMs = stopTimeoutMs + 2_000;
  const hardTimeout = new Promise<void>((resolve) => {
    guardTimer = setTimeout(() => {
      error(`[worker] tempo limite (${hardTimeoutMs} ms) esgotado ao encerrar pg-boss no watchdog.`);
      resolve();
    }, hardTimeoutMs);
  });

  try {
    await Promise.race([stopAll(), hardTimeout]);
  } finally {
    if (guardTimer !== null) clearTimeout(guardTimer);
  }
  opts.exit(1);
}

export type HeartbeatMonitorOptions = HeartbeatConfig & {
  checkIntervalMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
  error?: (msg: string) => void;
  onWatchdogTimeout: () => Promise<void> | void;
};

export function createHeartbeatMonitor(opts: HeartbeatMonitorOptions) {
  const checkIntervalMs = opts.checkIntervalMs ?? DEFAULT_WATCHDOG_CHECK_INTERVAL_MS;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? console.log;
  const error = opts.error ?? console.error;

  // Tempo contado exclusivamente em memória (nunca pelo mtime do arquivo em disco).
  let lastHeartbeatAtMs: number | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let timedOut = false;

  async function recordBoot(): Promise<void> {
    const ts = now();
    await writeHeartbeatFile(opts.filePath, ts);
    lastHeartbeatAtMs = ts;
  }

  async function recordHeartbeat(): Promise<void> {
    const ts = now();
    await writeHeartbeatFile(opts.filePath, ts);
    lastHeartbeatAtMs = ts;
    log(`[worker] heartbeat ${new Date(ts).toISOString()}`);
  }

  function stopWatchdog(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function checkWatchdog(): boolean {
    if (timedOut || lastHeartbeatAtMs === null) return false;
    const elapsedMs = now() - lastHeartbeatAtMs;
    if (elapsedMs > opts.watchdogMs) {
      timedOut = true;
      stopWatchdog();
      error(
        `[worker] watchdog: último heartbeat há ${elapsedMs} ms (limite ${opts.watchdogMs} ms); encerrando processo.`,
      );
      void Promise.resolve(opts.onWatchdogTimeout()).catch((err) => {
        error(`[worker] watchdog: falha inesperada ao encerrar processo: ${String(err)}`);
      });
      return true;
    }
    return false;
  }

  function startWatchdog(): void {
    if (timer !== null) return;
    if (lastHeartbeatAtMs === null) lastHeartbeatAtMs = now();
    timer = setInterval(() => {
      checkWatchdog();
    }, checkIntervalMs);
  }

  return {
    recordBoot,
    recordHeartbeat,
    startWatchdog,
    stopWatchdog,
    checkWatchdog,
    lastHeartbeatAt: () => lastHeartbeatAtMs,
  };
}
