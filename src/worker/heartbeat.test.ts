import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHeartbeatMonitor,
  DEFAULT_BOSS_STOP_TIMEOUT_MS,
  DEFAULT_OPS_HEARTBEAT_FILE,
  DEFAULT_OPS_WORKER_DIR,
  DEFAULT_WATCHDOG_MS,
  FALLBACK_HEARTBEAT_FILE,
  gracefulWatchdogExit,
  HEARTBEAT_CRON,
  heartbeatConfig,
  resolveWorkerHeartbeatFile,
  writeHeartbeatFile,
} from './heartbeat';

describe('heartbeatConfig e resolução do arquivo de vida', () => {
  it('usa /ops-status/worker/worker-heartbeat quando /ops-status/worker existe e faz fallback para /tmp caso contrário', () => {
    expect(DEFAULT_OPS_WORKER_DIR).toBe('/ops-status/worker');
    expect(DEFAULT_OPS_HEARTBEAT_FILE).toBe('/ops-status/worker/worker-heartbeat');
    expect(resolveWorkerHeartbeatFile({}, (p) => p === '/ops-status/worker')).toBe(
      DEFAULT_OPS_HEARTBEAT_FILE,
    );
    expect(resolveWorkerHeartbeatFile({}, () => false)).toBe(FALLBACK_HEARTBEAT_FILE);
    expect(resolveWorkerHeartbeatFile({ WORKER_HEARTBEAT_FILE: '  /custom/hb  ' }, () => true)).toBe(
      '/custom/hb',
    );
  });

  it('usa padrões esperados de cron e watchdog', () => {
    const warn = vi.fn();
    expect(heartbeatConfig({}, { warn, dirExists: () => true })).toEqual({
      filePath: DEFAULT_OPS_HEARTBEAT_FILE,
      watchdogMs: DEFAULT_WATCHDOG_MS,
    });
    expect(HEARTBEAT_CRON).toBe('*/5 * * * *');
    expect(DEFAULT_WATCHDOG_MS).toBe(900_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it('faz fallback seguro para WORKER_WATCHDOG_MS inválido', () => {
    for (const invalid of ['0', '-500', 'abc', '12.5']) {
      const warn = vi.fn();
      const cfg = heartbeatConfig({ WORKER_WATCHDOG_MS: invalid }, { warn, dirExists: () => false });
      expect(cfg.watchdogMs).toBe(DEFAULT_WATCHDOG_MS);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  });
});

describe('arquivo de vida (liveness file)', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finah-worker-hb-'));
  });

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('grava atomicamente no boot e atualiza conteúdo e mtime em cada heartbeat sem sobrar .tmp', async () => {
    const filePath = join(dir, 'nested', 'worker-heartbeat');
    let clock = Date.parse('2026-12-02T18:00:00.000Z');
    const log = vi.fn();

    const monitor = createHeartbeatMonitor({
      filePath,
      watchdogMs: DEFAULT_WATCHDOG_MS,
      now: () => clock,
      log,
      onWatchdogTimeout: vi.fn(),
    });

    await monitor.recordBoot();
    expect(await readFile(filePath, 'utf8')).toBe('2026-12-02T18:00:00.000Z\n');
    expect(monitor.lastHeartbeatAt()).toBe(clock);

    const bootStat = await stat(filePath);
    await new Promise((r) => setTimeout(r, 20));
    clock = Date.parse('2026-12-02T18:05:00.000Z');

    await monitor.recordHeartbeat();
    expect(await readFile(filePath, 'utf8')).toBe('2026-12-02T18:05:00.000Z\n');
    expect(monitor.lastHeartbeatAt()).toBe(clock);

    const beatStat = await stat(filePath);
    expect(beatStat.mtimeMs).toBeGreaterThanOrEqual(bootStat.mtimeMs);
    expect(await readdir(join(dir, 'nested'))).toEqual(['worker-heartbeat']);
  });

  it('writeHeartbeatFile sobrescreve o arquivo existente mantendo apenas o último timestamp', async () => {
    const filePath = join(dir, 'hb');
    await writeHeartbeatFile(filePath, Date.parse('2026-12-02T10:00:00.000Z'));
    await writeHeartbeatFile(filePath, Date.parse('2026-12-02T10:05:00.000Z'));
    expect(await readFile(filePath, 'utf8')).toBe('2026-12-02T10:05:00.000Z\n');
  });
});

describe('watchdog em memória', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finah-worker-wd-'));
    vi.useFakeTimers();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('conta tempo apenas em memória: arquivo velho em disco de execução anterior NÃO causa loop de restart', async () => {
    const filePath = join(dir, 'worker-heartbeat');
    const now = Date.parse('2026-12-02T18:00:00.000Z');
    vi.setSystemTime(now);

    // Simula arquivo antigo deixado em volume persistente (2 horas atrás) antes do restart
    await writeFile(filePath, '2026-12-02T16:00:00.000Z\n', 'utf8');
    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
    await utimes(filePath, twoHoursAgo, twoHoursAgo);

    const onTimeout = vi.fn();
    const monitor = createHeartbeatMonitor({
      filePath,
      watchdogMs: 900_000,
      checkIntervalMs: 60_000,
      now: () => Date.now(),
      onWatchdogTimeout: onTimeout,
    });

    // Mesmo antes de gravar o boot ou se o arquivo no disco fosse alterado externamente para mtime antigo,
    // o watchdog se baseia exclusivamente no relógio em memória.
    monitor.startWatchdog();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(onTimeout).not.toHaveBeenCalled();

    // Também após recordBoot + mtime externo antigo, não deve disparar antes de 15 min em memória
    await monitor.recordBoot();
    await utimes(filePath, twoHoursAgo, twoHoursAgo);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(onTimeout).not.toHaveBeenCalled();

    monitor.stopWatchdog();
  });

  it('dispara onWatchdogTimeout quando ultrapassa a janela sem heartbeat e para o timer', async () => {
    const filePath = join(dir, 'hb');
    vi.setSystemTime(Date.parse('2026-12-02T18:00:00.000Z'));

    const onTimeout = vi.fn();
    const error = vi.fn();
    const monitor = createHeartbeatMonitor({
      filePath,
      watchdogMs: 900_000,
      checkIntervalMs: 60_000,
      now: () => Date.now(),
      error,
      onWatchdogTimeout: onTimeout,
    });

    await monitor.recordBoot();
    monitor.startWatchdog();

    // 15 min exatos ainda está dentro da janela (> 900_000)
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(onTimeout).not.toHaveBeenCalled();

    // Na próxima checagem (16 min), passa do limite e dispara exatamente uma vez
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toContain('watchdog');

    // Avançar mais tempo não dispara novamente
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('não dispara enquanto heartbeats chegam dentro da janela', async () => {
    const filePath = join(dir, 'hb');
    vi.setSystemTime(Date.parse('2026-12-02T18:00:00.000Z'));

    const onTimeout = vi.fn();
    const monitor = createHeartbeatMonitor({
      filePath,
      watchdogMs: 900_000,
      checkIntervalMs: 60_000,
      now: () => Date.now(),
      log: vi.fn(),
      onWatchdogTimeout: onTimeout,
    });

    await monitor.recordBoot();
    monitor.startWatchdog();

    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await monitor.recordHeartbeat();
    }

    expect(onTimeout).not.toHaveBeenCalled();
    monitor.stopWatchdog();
  });

  it('limpa o timer no stopWatchdog (shutdown gracioso)', async () => {
    const filePath = join(dir, 'hb');
    vi.setSystemTime(Date.parse('2026-12-02T18:00:00.000Z'));

    const onTimeout = vi.fn();
    const monitor = createHeartbeatMonitor({
      filePath,
      watchdogMs: 900_000,
      checkIntervalMs: 60_000,
      now: () => Date.now(),
      onWatchdogTimeout: onTimeout,
    });

    await monitor.recordBoot();
    monitor.startWatchdog();
    monitor.stopWatchdog();

    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});

describe('gracefulWatchdogExit', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('aguarda bot.stop e boss.stop({ graceful: true, timeout }) antes de chamar exit(1)', async () => {
    const order: string[] = [];
    const stopBot = vi.fn(async () => {
      order.push('bot.stop');
    });
    const stopBoss = vi.fn(async (opts: { graceful: true; timeout: number }) => {
      expect(opts).toEqual({ graceful: true, timeout: DEFAULT_BOSS_STOP_TIMEOUT_MS });
      order.push('boss.stop');
    });
    const exit = vi.fn((code: number) => {
      order.push(`exit:${code}`);
    });

    await gracefulWatchdogExit({ stopBot, stopBoss, exit, error: vi.fn() });

    expect(order).toEqual(['bot.stop', 'boss.stop', 'exit:1']);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('ainda chama exit(1) quando boss.stop rejeita', async () => {
    const error = vi.fn();
    const exit = vi.fn();
    const stopBoss = vi.fn(async () => {
      throw new Error('db connection lost');
    });

    await gracefulWatchdogExit({ stopBoss, exit, error });

    expect(stopBoss).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('ainda chama exit(1) se boss.stop travar além do limite', async () => {
    vi.useFakeTimers();
    const error = vi.fn();
    const exit = vi.fn();
    const stopBoss = vi.fn(() => new Promise<void>(() => {}));

    const done = gracefulWatchdogExit({ stopBoss, exit, stopTimeoutMs: 1_000, error });
    await vi.advanceTimersByTimeAsync(3_000);
    await done;

    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalled();
  });
});
