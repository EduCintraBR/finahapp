/**
 * Endpoint operacional `GET /api/health/ops` (PULL para Uptime Kuma / monitoramento externo).
 *
 * Lê apenas metadados operacionais em subpastas isoladas do volume compartilhado `ops_status`:
 * - `WORKER_HEARTBEAT_FILE` (`/ops-status/worker/worker-heartbeat`, mtime/idade em segundos)
 * - `BACKUP_STATUS_FILE` (`/ops-status/backup/backup-status.json`, `{ status, timestamp, offsite, last_ok? }`)
 * - `WORKER_JOBS_STATUS_FILE` (`/ops-status/worker/worker-jobs.json`, última geração de fixos e benefícios: só
 *   horário e contagens). Arquivo ausente não é falha (publicação nova antes da primeira execução); última execução
 *   com erro, arquivo ilegível ou geração mais velha que `OPS_JOBS_MAX_AGE_SECONDS` (padrão 26 h) responde 503.
 * - `DRILL_STATUS_FILE` (`/ops-status/backup/restore-drill.json`, ensaio mensal de restauração: só resultado e
 *   horário). Arquivo ausente não é falha (antes do primeiro ensaio); falha, arquivo ilegível ou ensaio mais velho que
 *   `OPS_DRILL_MAX_AGE_SECONDS` (padrão 35 dias) responde 503.
 *
 * Hardening:
 * - Rate limit em memória por IP (janela deslizante com teto de entradas e limpeza automática).
 * - Exige `OPS_HEALTH_TOKEN` com pelo menos 32 caracteres via `Authorization: Bearer <token>`,
 *   comparado em tempo constante (`crypto.timingSafeEqual` sobre SHA-256).
 * - Responde sempre `401` `{ ok: false }` tanto se o token estiver ausente/curto quanto se a
 *   credencial falhar (não revela se a rota está configurada); `503` só para requisições
 *   autenticadas com worker ou backup degradado.
 * - Cabeçalhos `Cache-Control: no-store` e `Vary: Authorization` em todas as respostas.
 * - Não consulta o banco e nunca retorna dados financeiros, segredos ou caminhos de arquivo.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { clientIp } from '@/server/auth/authenticate';
import { resolveWorkerHeartbeatFile } from '@/worker/heartbeat';
import { type JobCount, resolveWorkerJobsStatusFile } from '@/worker/jobs-status';

export const DEFAULT_BACKUP_STATUS_FILE = '/ops-status/backup/backup-status.json';
export const DEFAULT_WORKER_MAX_AGE_SECONDS = 15 * 60; // 15 min
export const DEFAULT_BACKUP_MAX_AGE_SECONDS = 26 * 60 * 60; // 26 h (janela diária + folga)
export const DEFAULT_JOBS_MAX_AGE_SECONDS = 26 * 60 * 60; // 26 h (geração diária às 00:05 + folga)
export const DEFAULT_DRILL_STATUS_FILE = '/ops-status/backup/restore-drill.json';
export const DEFAULT_DRILL_MAX_AGE_SECONDS = 35 * 24 * 60 * 60; // 35 dias (ensaio no dia 1 + folga)
export const DEFAULT_PROVISIONER_MAX_AGE_SECONDS = 15 * 60; // 15 min, como no worker
export const MIN_OPS_HEALTH_TOKEN_LENGTH = 32;

export type OpsHealthRateLimitOptions = {
  windowMs: number;
  maxRequestsPerIp: number;
  maxEntries: number;
  now?: () => number;
};

export const DEFAULT_OPS_RATE_LIMIT: OpsHealthRateLimitOptions = {
  windowMs: 60 * 1000, // 1 minuto
  maxRequestsPerIp: 30,
  maxEntries: 1_000,
};

export type OpsRateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Rate limit em memória por IP (janela deslizante) com limite de cardinalidade para evitar
 * crescimento ilimitado de memória sob rajadas de IPs distintos.
 */
export class OpsHealthRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(private readonly opts: OpsHealthRateLimitOptions = DEFAULT_OPS_RATE_LIMIT) {
    this.now = opts.now ?? Date.now;
  }

  consume(ip: string, nowMs: number = this.now()): OpsRateLimitResult {
    const key = ip || 'unknown';
    const current = this.pruneKey(key, nowMs);

    if (current.length >= this.opts.maxRequestsPerIp) {
      const oldestCounting = current[current.length - this.opts.maxRequestsPerIp]!;
      const retryMs = Math.max(1, oldestCounting + this.opts.windowMs - nowMs);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)) };
    }

    if (!this.hits.has(key) && this.hits.size >= this.opts.maxEntries) {
      this.evict(nowMs);
    }

    current.push(nowMs);
    // Reinsere para manter ordem LRU no Map
    this.hits.delete(key);
    this.hits.set(key, current);
    return { allowed: true };
  }

  size(): number {
    return this.hits.size;
  }

  private pruneKey(key: string, nowMs: number): number[] {
    const list = (this.hits.get(key) ?? []).filter((ts) => nowMs - ts < this.opts.windowMs);
    if (list.length === 0) this.hits.delete(key);
    else this.hits.set(key, list);
    return list;
  }

  private evict(nowMs: number): void {
    for (const [k, list] of this.hits) {
      const active = list.filter((ts) => nowMs - ts < this.opts.windowMs);
      if (active.length === 0) this.hits.delete(k);
      else this.hits.set(k, active);
    }
    while (this.hits.size >= this.opts.maxEntries) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }
}

const globalForOpsLimiter = globalThis as unknown as { __finahOpsHealthLimiter?: OpsHealthRateLimiter };

export function opsHealthLimiter(): OpsHealthRateLimiter {
  globalForOpsLimiter.__finahOpsHealthLimiter ??= new OpsHealthRateLimiter();
  return globalForOpsLimiter.__finahOpsHealthLimiter;
}

export type OpsHealthConfig = {
  token: string | null;
  workerHeartbeatFile: string;
  backupStatusFile: string;
  workerJobsStatusFile: string;
  drillStatusFile: string;
  provisionerStatusFile: string | null;
  workerMaxAgeSeconds: number;
  backupMaxAgeSeconds: number;
  jobsMaxAgeSeconds: number;
  drillMaxAgeSeconds: number;
  provisionerMaxAgeSeconds: number;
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

export type JobsHealth = {
  ok: boolean;
  /** `missing`: ainda não rodou desde a publicação (não é falha). */
  status: 'ok' | 'failed' | 'stale' | 'missing' | 'invalid';
  ageSeconds: number | null;
  maxAgeSeconds: number;
  recurring: JobCount | null;
  benefits: JobCount | null;
};

export type DrillHealth = {
  ok: boolean;
  /** `missing`: o primeiro ensaio ainda não rodou (não é falha). */
  status: 'ok' | 'failed' | 'stale' | 'missing' | 'invalid';
  ageSeconds: number | null;
  maxAgeSeconds: number;
};

export type ProvisionerHealth = {
  ok: boolean;
  status: 'ok' | 'failed' | 'stale' | 'missing' | 'invalid';
  ageSeconds: number | null;
  maxAgeSeconds: number;
};

export type OpsHealthPayload = {
  ok: boolean;
  worker: WorkerHealth;
  backup: BackupHealth;
  jobs: JobsHealth;
  restore: DrillHealth;
  provisioner?: ProvisionerHealth;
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
  const rawToken = env.OPS_HEALTH_TOKEN?.trim() || null;
  const token = rawToken && rawToken.length >= MIN_OPS_HEALTH_TOKEN_LENGTH ? rawToken : null;
  return {
    token,
    workerHeartbeatFile: resolveWorkerHeartbeatFile(env, dirExists),
    workerJobsStatusFile: resolveWorkerJobsStatusFile(env, dirExists),
    backupStatusFile: env.BACKUP_STATUS_FILE?.trim() || DEFAULT_BACKUP_STATUS_FILE,
    drillStatusFile: env.DRILL_STATUS_FILE?.trim() || DEFAULT_DRILL_STATUS_FILE,
    provisionerStatusFile: env.PROVISIONER_STATUS_FILE?.trim() || null,
    workerMaxAgeSeconds: parsePositiveSeconds(env.OPS_WORKER_MAX_AGE_SECONDS, DEFAULT_WORKER_MAX_AGE_SECONDS),
    backupMaxAgeSeconds: parsePositiveSeconds(env.OPS_BACKUP_MAX_AGE_SECONDS, DEFAULT_BACKUP_MAX_AGE_SECONDS),
    jobsMaxAgeSeconds: parsePositiveSeconds(env.OPS_JOBS_MAX_AGE_SECONDS, DEFAULT_JOBS_MAX_AGE_SECONDS),
    drillMaxAgeSeconds: parsePositiveSeconds(env.OPS_DRILL_MAX_AGE_SECONDS, DEFAULT_DRILL_MAX_AGE_SECONDS),
    provisionerMaxAgeSeconds: parsePositiveSeconds(
      env.OPS_PROVISIONER_MAX_AGE_SECONDS,
      DEFAULT_PROVISIONER_MAX_AGE_SECONDS,
    ),
  };
}

/**
 * Extrai token Bearer e compara em tempo constante com `crypto.timingSafeEqual`.
 * O SHA-256 normaliza os dois buffers para 32 bytes, evitando vazamento de tamanho do segredo.
 */
export function isAuthorizedBearer(authHeader: string | null, expectedToken: string): boolean {
  if (!authHeader || !expectedToken || expectedToken.length < MIN_OPS_HEALTH_TOKEN_LENGTH) return false;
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

function parseJobCount(raw: unknown): JobCount | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const count = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  if (typeof rec.ok !== 'boolean' || !count(rec.created) || !count(rec.failed)) return null;
  return { ok: rec.ok, created: rec.created as number, failed: rec.failed as number };
}

/**
 * Lê o resultado da última geração do worker. Copia só horário e contagens para a resposta.
 * Ordem: `invalid` (ilegível ou fora do formato) > `failed` > `stale` (mais velha que o limite) > `ok`. A idade conta
 * do `timestamp` gravado no arquivo. Só arquivo inexistente (`ENOENT`) vira `missing`, sem alarme.
 */
export async function checkJobsStatus(
  filePath: string,
  maxAgeSeconds: number = DEFAULT_JOBS_MAX_AGE_SECONDS,
  nowMs: number = Date.now(),
): Promise<JobsHealth> {
  const empty = { ageSeconds: null, maxAgeSeconds, recurring: null, benefits: null };
  const invalid: JobsHealth = { ok: false, status: 'invalid', ...empty };
  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT')
      return { ok: true, status: 'missing', ...empty };
    return invalid;
  }
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return invalid;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return invalid;
  const rec = data as Record<string, unknown>;
  const recurring = parseJobCount(rec.recurring);
  const benefits = parseJobCount(rec.benefits);
  const ts = rec.timestamp;
  if (!recurring || !benefits || typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return invalid;
  const ageSeconds = Math.max(0, Math.floor(nowMs / 1000 - ts));
  const status = !(recurring.ok && benefits.ok) ? 'failed' : ageSeconds > maxAgeSeconds ? 'stale' : 'ok';
  return { ok: status === 'ok', status, ageSeconds, maxAgeSeconds, recurring, benefits };
}

export async function checkDrillStatus(
  filePath: string,
  maxAgeSeconds: number,
  nowMs: number = Date.now(),
): Promise<DrillHealth> {
  const invalid: DrillHealth = { ok: false, status: 'invalid', ageSeconds: null, maxAgeSeconds };
  let data: { status?: unknown; timestamp?: unknown } | null;
  try {
    data = JSON.parse(await readFile(filePath, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ...invalid, ok: true, status: 'missing' };
    return invalid;
  }
  const ts = data?.timestamp;
  if (
    (data?.status !== 'ok' && data?.status !== 'error') ||
    typeof ts !== 'number' ||
    !Number.isFinite(ts) ||
    ts <= 0
  ) {
    return invalid;
  }
  const ageSeconds = Math.max(0, Math.floor(nowMs / 1000 - ts));
  const status = data.status === 'error' ? 'failed' : ageSeconds > maxAgeSeconds ? 'stale' : 'ok';
  return { ok: status === 'ok', status, ageSeconds, maxAgeSeconds };
}

const PROVISIONER_STATUS_MAX_BYTES = 512;
const PROVISIONER_STATUS_KEYS = new Set(['timestamp', 'failed', 'full', 'waiting']);
// EDU-202: contagem só informativa. Opcional para ler também o arquivo da versão anterior do provisioner.
const PROVISIONER_STATUS_OPTIONAL_KEYS = new Set(['unsaved']);

/**
 * Lê o arquivo de estado do provisioner (EDU-105, 5.8). Formato fechado: `timestamp` e três inteiros >= 0, mais o
 * `unsaved` opcional (EDU-202), que não muda o resultado.
 * Ordem: `invalid` > `failed` > `stale` > `ok`. `missing` é `ok: false`. Nunca devolve contagens nem ids.
 */
export async function checkProvisionerStatus(
  filePath: string,
  maxAgeSeconds: number = DEFAULT_PROVISIONER_MAX_AGE_SECONDS,
  nowMs: number = Date.now(),
): Promise<ProvisionerHealth> {
  const invalid: ProvisionerHealth = { ok: false, status: 'invalid', ageSeconds: null, maxAgeSeconds };
  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { ok: false, status: 'missing', ageSeconds: null, maxAgeSeconds };
    }
    return invalid;
  }
  if (content.length === 0 || Buffer.byteLength(content, 'utf8') > PROVISIONER_STATUS_MAX_BYTES) {
    return invalid;
  }
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return invalid;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return invalid;
  const rec = data as Record<string, unknown>;
  const keys = Object.keys(rec);
  const required = keys.filter((k) => PROVISIONER_STATUS_KEYS.has(k));
  if (
    required.length !== PROVISIONER_STATUS_KEYS.size ||
    !keys.every((k) => PROVISIONER_STATUS_KEYS.has(k) || PROVISIONER_STATUS_OPTIONAL_KEYS.has(k))
  ) {
    return invalid;
  }
  const nonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  const ts = rec.timestamp;
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof ts !== 'number' || !Number.isInteger(ts) || ts <= 0 || ts > nowSec) return invalid;
  if (!nonNegInt(rec.failed) || !nonNegInt(rec.full) || !nonNegInt(rec.waiting)) return invalid;
  if ('unsaved' in rec && !nonNegInt(rec.unsaved)) return invalid;
  const ageSeconds = nowSec - ts;
  const status =
    rec.failed > 0 || rec.full > 0 || rec.waiting > 0
      ? 'failed'
      : ageSeconds > maxAgeSeconds
        ? 'stale'
        : 'ok';
  return { ok: status === 'ok', status, ageSeconds, maxAgeSeconds };
}

export async function evaluateOpsHealth(
  cfg: Pick<
    OpsHealthConfig,
    | 'workerHeartbeatFile'
    | 'backupStatusFile'
    | 'workerJobsStatusFile'
    | 'drillStatusFile'
    | 'workerMaxAgeSeconds'
    | 'backupMaxAgeSeconds'
    | 'jobsMaxAgeSeconds'
    | 'drillMaxAgeSeconds'
  > &
    Partial<Pick<OpsHealthConfig, 'provisionerStatusFile' | 'provisionerMaxAgeSeconds'>>,
  nowMs: number = Date.now(),
): Promise<OpsHealthPayload> {
  const [worker, backup, jobs, restore, provisioner] = await Promise.all([
    checkWorkerHeartbeat(cfg.workerHeartbeatFile, cfg.workerMaxAgeSeconds, nowMs),
    checkBackupStatus(cfg.backupStatusFile, cfg.backupMaxAgeSeconds, nowMs),
    checkJobsStatus(cfg.workerJobsStatusFile, cfg.jobsMaxAgeSeconds, nowMs),
    checkDrillStatus(cfg.drillStatusFile, cfg.drillMaxAgeSeconds, nowMs),
    cfg.provisionerStatusFile
      ? checkProvisionerStatus(
          cfg.provisionerStatusFile,
          cfg.provisionerMaxAgeSeconds ?? DEFAULT_PROVISIONER_MAX_AGE_SECONDS,
          nowMs,
        )
      : Promise.resolve(undefined),
  ]);
  const baseOk = worker.ok && backup.ok && jobs.ok && restore.ok;
  if (!provisioner) return { ok: baseOk, worker, backup, jobs, restore };
  return { ok: baseOk && provisioner.ok, worker, backup, jobs, restore, provisioner };
}

const OPS_RESPONSE_HEADERS = {
  'Cache-Control': 'no-store',
  Vary: 'Authorization',
};

export async function handleOpsHealthRequest(
  req: Request,
  opts: {
    env?: Record<string, string | undefined>;
    nowMs?: number;
    dirExists?: (path: string) => boolean;
    limiter?: OpsHealthRateLimiter;
  } = {},
): Promise<Response> {
  const nowMs = opts.nowMs ?? Date.now();
  const limiter = opts.limiter ?? opsHealthLimiter();
  const gate = limiter.consume(clientIp(req.headers), nowMs);
  if (!gate.allowed) {
    return Response.json(
      { ok: false },
      {
        status: 429,
        headers: { ...OPS_RESPONSE_HEADERS, 'Retry-After': String(gate.retryAfterSeconds) },
      },
    );
  }

  const cfg = opsHealthConfig(opts.env ?? process.env, opts.dirExists);
  if (!cfg.token || !isAuthorizedBearer(req.headers.get('authorization'), cfg.token)) {
    return Response.json({ ok: false }, { status: 401, headers: OPS_RESPONSE_HEADERS });
  }

  const payload = await evaluateOpsHealth(cfg, nowMs);
  return Response.json(payload, { status: payload.ok ? 200 : 503, headers: OPS_RESPONSE_HEADERS });
}
