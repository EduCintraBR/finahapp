/**
 * Endpoint operacional `GET /api/health/ops` (PULL para Uptime Kuma / monitoramento externo).
 *
 * Lê apenas metadados operacionais no volume compartilhado `ops_status`:
 * - `WORKER_HEARTBEAT_FILE` (mtime/idade em segundos)
 * - `BACKUP_STATUS_FILE` (`{ status, timestamp, offsite, last_ok? }` + idade em segundos)
 *
 * Protegido por `Authorization: Bearer <OPS_HEALTH_TOKEN>` com comparação em tempo constante
 * (`crypto.timingSafeEqual`). Não consulta o banco e nunca retorna dados financeiros, segredos
 * ou caminhos de arquivo.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolveWorkerHeartbeatFile } from '@/worker/heartbeat';

export const DEFAULT_BACKUP_STATUS_FILE = '/ops-status/backup-status.json';
export const DEFAULT_WORKER_MAX_AGE_SECONDS = 15 * 60; // 15 min
export const DEFAULT_BACKUP_MAX_AGE_SECONDS = 26 * 60 * 60; // 26 h (janela diária + folga)

export type OpsHealthConfig = {
  token: string | null;
  workerHeartbeatFile: string;
  backupStatusFile: string;
  workerMaxAgeSeconds: number;
  backupMaxAgeSeconds: number;
};

export type WorkerHealth = {
  ok: boolean;
  status: 'ok' | 'stale' | 'missing';
  ageSeconds: number | null;
  maxAgeSeconds: number;
};

export type BackupOffsiteStatus = 'ok' | 'skipped' | 'error';

export type BackupHealth = {
  ok: boolean;
  status: 'ok' | 'stale' | 'error' | 'offsite_error' | 'missing' | 'invalid';
  offsite: BackupOffsiteStatus | null;
  ageSeconds: number | null;
  lastOkAgeSeconds: number | null;
  maxAgeSeconds: number;
};

export type OpsHealthPayload = {
  ok: boolean;
  worker: WorkerHealth;
  backup: BackupHealth;
};

function parsePositiveSeconds(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function opsHealthConfig(
  env: Record<string, string | undefined> = process.env,
  dirExists?: (path: string) => boolean,
): OpsHealthConfig {
  return {
    token: env.OPS_HEALTH_TOKEN?.trim() || null,
    workerHeartbeatFile: resolveWorkerHeartbeatFile(env, dirExists),
    backupStatusFile: env.BACKUP_STATUS_FILE?.trim() || DEFAULT_BACKUP_STATUS_FILE,
    workerMaxAgeSeconds: parsePositiveSeconds(env.OPS_WORKER_MAX_AGE_SECONDS, DEFAULT_WORKER_MAX_AGE_SECONDS),
    backupMaxAgeSeconds: parsePositiveSeconds(env.OPS_BACKUP_MAX_AGE_SECONDS, DEFAULT_BACKUP_MAX_AGE_SECONDS),
  };
}

/**
 * Extrai token Bearer e compara em tempo constante com `crypto.timingSafeEqual`.
 * O SHA-256 normaliza os dois buffers para 32 bytes, evitando vazamento de tamanho do segredo.
 */
export function isAuthorizedBearer(authHeader: string | null, expectedToken: string): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = match[1]!;
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expectedToken, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export async function checkWorkerHeartbeat(
  filePath: string,
  maxAgeSeconds: number,
  nowMs: number = Date.now(),
): Promise<WorkerHealth> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      return { ok: false, status: 'missing', ageSeconds: null, maxAgeSeconds };
    }
    const ageSeconds = Math.max(0, Math.floor((nowMs - info.mtimeMs) / 1000));
    const ok = ageSeconds <= maxAgeSeconds;
    return { ok, status: ok ? 'ok' : 'stale', ageSeconds, maxAgeSeconds };
  } catch {
    return { ok: false, status: 'missing', ageSeconds: null, maxAgeSeconds };
  }
}

type RawBackupStatus = {
  status: 'ok' | 'error';
  timestamp: number;
  offsite: BackupOffsiteStatus;
  lastOk: number | null;
};

function parseBackupStatusJson(raw: string): RawBackupStatus | null {
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const rec = data as Record<string, unknown>;
    if (rec.status !== 'ok' && rec.status !== 'error') return null;
    if (typeof rec.timestamp !== 'number' || !Number.isFinite(rec.timestamp) || rec.timestamp <= 0) {
      return null;
    }
    if (rec.offsite !== 'ok' && rec.offsite !== 'skipped' && rec.offsite !== 'error') return null;
    let lastOk: number | null = null;
    if (rec.last_ok !== undefined && rec.last_ok !== null) {
      if (typeof rec.last_ok !== 'number' || !Number.isFinite(rec.last_ok) || rec.last_ok <= 0) {
        return null;
      }
      lastOk = rec.last_ok;
    }
    return { status: rec.status, timestamp: rec.timestamp, offsite: rec.offsite, lastOk };
  } catch {
    return null;
  }
}

export async function checkBackupStatus(
  filePath: string,
  maxAgeSeconds: number,
  nowMs: number = Date.now(),
): Promise<BackupHealth> {
  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch {
    return {
      ok: false,
      status: 'missing',
      offsite: null,
      ageSeconds: null,
      lastOkAgeSeconds: null,
      maxAgeSeconds,
    };
  }

  const parsed = parseBackupStatusJson(content);
  if (!parsed) {
    return {
      ok: false,
      status: 'invalid',
      offsite: null,
      ageSeconds: null,
      lastOkAgeSeconds: null,
      maxAgeSeconds,
    };
  }

  const ageSeconds = Math.max(0, Math.floor(nowMs / 1000 - parsed.timestamp));
  const lastOkAgeSeconds =
    parsed.lastOk === null ? null : Math.max(0, Math.floor(nowMs / 1000 - parsed.lastOk));
  if (parsed.status === 'error') {
    return {
      ok: false,
      status: 'error',
      offsite: parsed.offsite,
      ageSeconds,
      lastOkAgeSeconds,
      maxAgeSeconds,
    };
  }
  if (parsed.offsite === 'error') {
    return {
      ok: false,
      status: 'offsite_error',
      offsite: parsed.offsite,
      ageSeconds,
      lastOkAgeSeconds,
      maxAgeSeconds,
    };
  }
  if (ageSeconds > maxAgeSeconds) {
    return {
      ok: false,
      status: 'stale',
      offsite: parsed.offsite,
      ageSeconds,
      lastOkAgeSeconds,
      maxAgeSeconds,
    };
  }
  return { ok: true, status: 'ok', offsite: parsed.offsite, ageSeconds, lastOkAgeSeconds, maxAgeSeconds };
}

export async function evaluateOpsHealth(
  cfg: Pick<
    OpsHealthConfig,
    'workerHeartbeatFile' | 'backupStatusFile' | 'workerMaxAgeSeconds' | 'backupMaxAgeSeconds'
  >,
  nowMs: number = Date.now(),
): Promise<OpsHealthPayload> {
  const [worker, backup] = await Promise.all([
    checkWorkerHeartbeat(cfg.workerHeartbeatFile, cfg.workerMaxAgeSeconds, nowMs),
    checkBackupStatus(cfg.backupStatusFile, cfg.backupMaxAgeSeconds, nowMs),
  ]);
  return { ok: worker.ok && backup.ok, worker, backup };
}

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export async function handleOpsHealthRequest(
  req: Request,
  opts: {
    env?: Record<string, string | undefined>;
    nowMs?: number;
    dirExists?: (path: string) => boolean;
  } = {},
): Promise<Response> {
  const cfg = opsHealthConfig(opts.env ?? process.env, opts.dirExists);
  if (!cfg.token) {
    return Response.json({ ok: false }, { status: 503, headers: NO_STORE_HEADERS });
  }
  if (!isAuthorizedBearer(req.headers.get('authorization'), cfg.token)) {
    return Response.json({ ok: false }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const payload = await evaluateOpsHealth(cfg, opts.nowMs ?? Date.now());
  return Response.json(payload, { status: payload.ok ? 200 : 503, headers: NO_STORE_HEADERS });
}
