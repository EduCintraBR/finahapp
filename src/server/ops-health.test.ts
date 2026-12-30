import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPublicPath } from '@/auth.config';
import {
  checkDrillStatus,
  checkProvisionerStatus,
  DEFAULT_BACKUP_STATUS_FILE,
  DEFAULT_JOBS_MAX_AGE_SECONDS,
  DEFAULT_PROVISIONER_MAX_AGE_SECONDS,
  handleOpsHealthRequest,
  isAuthorizedBearer,
  MIN_OPS_HEALTH_TOKEN_LENGTH,
  opsHealthConfig,
  OpsHealthRateLimiter,
} from './ops-health';
import { generateHousehold, type HouseholdGenerators, runGenerationJob } from '@/worker/jobs-status';

const VALID_TOKEN = 'a'.repeat(MIN_OPS_HEALTH_TOKEN_LENGTH); // 32 chars exatos
const SHORT_TOKEN = 'a'.repeat(MIN_OPS_HEALTH_TOKEN_LENGTH - 1); // 31 chars (inválido)

function makeReq(authHeader?: string, ip = '203.0.113.10'): Request {
  const headers = new Headers();
  if (authHeader !== undefined) headers.set('authorization', authHeader);
  headers.set('x-real-ip', ip);
  return new Request('http://localhost:3000/api/health/ops', { method: 'GET', headers });
}

function freshLimiter() {
  return new OpsHealthRateLimiter({ windowMs: 60_000, maxRequestsPerIp: 30, maxEntries: 100 });
}

describe('configuração, autenticação e visibilidade de /api/health/ops', () => {
  it('usa subpastas isoladas /ops-status/worker e /ops-status/backup por padrão', () => {
    expect(DEFAULT_BACKUP_STATUS_FILE).toBe('/ops-status/backup/backup-status.json');
    const cfg = opsHealthConfig({}, (p) => p === '/ops-status/worker');
    expect(cfg.workerHeartbeatFile).toBe('/ops-status/worker/worker-heartbeat');
    expect(cfg.backupStatusFile).toBe('/ops-status/backup/backup-status.json');
  });

  it('libera /api/health/ops no isPublicPath sem exigir login de sessão', () => {
    expect(isPublicPath('/api/health')).toBe(true);
    expect(isPublicPath('/api/health/ops')).toBe(true);
    expect(isPublicPath('/api/entries')).toBe(false);
  });

  it('compara Bearer token em tempo constante exigindo mínimo de 32 caracteres', () => {
    expect(isAuthorizedBearer(`Bearer ${VALID_TOKEN}`, VALID_TOKEN)).toBe(true);
    expect(isAuthorizedBearer(`bearer ${VALID_TOKEN}`, VALID_TOKEN)).toBe(true);
    expect(isAuthorizedBearer(`Bearer ${SHORT_TOKEN}`, SHORT_TOKEN)).toBe(false);
    expect(isAuthorizedBearer(`Bearer ${VALID_TOKEN.slice(0, -1)}x`, VALID_TOKEN)).toBe(false);
    expect(isAuthorizedBearer('Bearer curto', VALID_TOKEN)).toBe(false);
    expect(isAuthorizedBearer('Basic abc', VALID_TOKEN)).toBe(false);
    expect(isAuthorizedBearer('Bearer ', VALID_TOKEN)).toBe(false);
    expect(isAuthorizedBearer(null, VALID_TOKEN)).toBe(false);
  });

  it('retorna 401 indistinguível com Cache-Control e Vary quando OPS_HEALTH_TOKEN está ausente ou < 32 chars', async () => {
    for (const env of [{}, { OPS_HEALTH_TOKEN: '' }, { OPS_HEALTH_TOKEN: SHORT_TOKEN }]) {
      const res = await handleOpsHealthRequest(makeReq(`Bearer ${SHORT_TOKEN}`), {
        env,
        limiter: freshLimiter(),
      });
      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('vary')).toBe('Authorization');
      expect(await res.json()).toEqual({ ok: false });
    }
  });

  it('retorna 401 sem token ou com token inválido (com Vary: Authorization)', async () => {
    const env = { OPS_HEALTH_TOKEN: VALID_TOKEN };

    for (const header of [undefined, '', 'Basic 123', 'Bearer errado', `Bearer ${VALID_TOKEN}extra`]) {
      const res = await handleOpsHealthRequest(makeReq(header), { env, limiter: freshLimiter() });
      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('vary')).toBe('Authorization');
      expect(await res.json()).toEqual({ ok: false });
    }
  });

  it('aplica rate limit por IP retornando 429 + Retry-After + Vary + no-store e respeita teto de memória', async () => {
    const nowMs = Date.parse('2026-12-02T18:00:00.000Z');
    const limiter = new OpsHealthRateLimiter({ windowMs: 60_000, maxRequestsPerIp: 2, maxEntries: 3 });
    const env = { OPS_HEALTH_TOKEN: VALID_TOKEN };

    const r1 = await handleOpsHealthRequest(makeReq('Bearer errado', '198.51.100.1'), {
      env,
      nowMs,
      limiter,
    });
    const r2 = await handleOpsHealthRequest(makeReq('Bearer errado', '198.51.100.1'), {
      env,
      nowMs: nowMs + 1_000,
      limiter,
    });
    const r3 = await handleOpsHealthRequest(makeReq('Bearer errado', '198.51.100.1'), {
      env,
      nowMs: nowMs + 2_000,
      limiter,
    });

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
    expect(r3.headers.get('cache-control')).toBe('no-store');
    expect(r3.headers.get('vary')).toBe('Authorization');
    expect(Number(r3.headers.get('retry-after'))).toBeGreaterThanOrEqual(58);
    expect(await r3.json()).toEqual({ ok: false });

    // Outro IP continua independente e teto maxEntries=3 evita vazamento de memória
    for (const ip of ['198.51.100.2', '198.51.100.3', '198.51.100.4', '198.51.100.5']) {
      const r = await handleOpsHealthRequest(makeReq('Bearer errado', ip), {
        env,
        nowMs: nowMs + 2_000,
        limiter,
      });
      expect(r.status).toBe(401);
    }
    expect(limiter.size()).toBeLessThanOrEqual(3);

    // Após a janela expirar, volta a aceitar requisições
    const afterWindow = await handleOpsHealthRequest(makeReq('Bearer errado', '198.51.100.5'), {
      env,
      nowMs: nowMs + 65_000,
      limiter,
    });
    expect(afterWindow.status).toBe(401);
  });
});

describe('avaliação de arquivos em GET /api/health/ops', () => {
  let dir = '';
  const nowMs = Date.parse('2026-12-02T18:00:00.000Z');
  const nowSec = Math.floor(nowMs / 1000);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finah-ops-health-'));
  });

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function writeWorker(ageSeconds: number) {
    const file = join(dir, 'worker-heartbeat');
    const ts = new Date(nowMs - ageSeconds * 1000);
    await writeFile(file, `${ts.toISOString()}\n`, 'utf8');
    await utimes(file, ts, ts);
    return file;
  }

  async function writeBackup(content: string) {
    const file = join(dir, 'backup-status.json');
    await writeFile(file, content, 'utf8');
    return file;
  }

  it('retorna 200 com Vary: Authorization quando worker e backup estão saudáveis (offsite ok ou skipped, last_ok opcional)', async () => {
    const workerFile = await writeWorker(120);
    const backupFile = await writeBackup(
      JSON.stringify({
        status: 'ok',
        timestamp: nowSec - 3600,
        offsite: 'ok',
        last_ok: nowSec - 3600,
        balanceCents: 999_999,
      }),
    );

    const res = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: backupFile,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('vary')).toBe('Authorization');
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      worker: { ok: true, status: 'ok', ageSeconds: 120, maxAgeSeconds: 900 },
      backup: {
        ok: true,
        status: 'ok',
        offsite: 'ok',
        ageSeconds: 3600,
        lastOkAgeSeconds: 3600,
        maxAgeSeconds: 93600,
      },
      jobs: {
        ok: true,
        status: 'missing',
        ageSeconds: null,
        maxAgeSeconds: 93600,
        recurring: null,
        benefits: null,
      },
      restore: { ok: true, status: 'missing', ageSeconds: null, maxAgeSeconds: 3024000 },
    });
    const raw = JSON.stringify(body);
    expect(raw).not.toContain(dir);
    expect(raw).not.toContain(VALID_TOKEN);
    expect(raw).not.toContain('balanceCents');

    // offsite: "skipped" e last_ok ausente continuam saudáveis
    await writeBackup(JSON.stringify({ status: 'ok', timestamp: nowSec - 600, offsite: 'skipped' }));
    const resSkipped = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: backupFile,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(resSkipped.status).toBe(200);
    expect((await resSkipped.json()).backup).toMatchObject({
      ok: true,
      status: 'ok',
      offsite: 'skipped',
      lastOkAgeSeconds: null,
    });

    // last_ok: null explícito também é aceito
    await writeBackup(
      JSON.stringify({ status: 'ok', timestamp: nowSec - 600, offsite: 'ok', last_ok: null }),
    );
    const resNullLastOk = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: backupFile,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(resNullLastOk.status).toBe(200);
    expect((await resNullLastOk.json()).backup).toMatchObject({
      ok: true,
      status: 'ok',
      lastOkAgeSeconds: null,
    });
  });

  it('status do backup com local, failed_count e failed_targets (EDU-93) é aceito e os identificadores não vão para a resposta', async () => {
    const workerFile = await writeWorker(60);
    const uuid = '22222222-2222-4222-8222-222222222222';
    const backupFile = await writeBackup(
      JSON.stringify({
        status: 'error',
        timestamp: nowSec - 600,
        local: 'ok',
        offsite: 'error',
        last_ok: nowSec - 86_400,
        failed_count: 1,
        failed_targets: [uuid],
      }),
    );
    const res = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: backupFile,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(res.status).toBe(503);
    const raw = await res.text();
    expect(JSON.parse(raw).backup).toMatchObject({ ok: false, status: 'error', offsite: 'error' });
    expect(raw).not.toContain(uuid);
    expect(raw).not.toContain('failed_');
  });

  it('retorna 503 com Vary: Authorization quando o heartbeat do worker está expirado ou ausente', async () => {
    const backupFile = await writeBackup(
      JSON.stringify({ status: 'ok', timestamp: nowSec - 600, offsite: 'ok' }),
    );

    const staleWorker = await writeWorker(901);
    const resStale = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: staleWorker,
        BACKUP_STATUS_FILE: backupFile,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(resStale.status).toBe(503);
    expect(resStale.headers.get('vary')).toBe('Authorization');
    expect(await resStale.json()).toMatchObject({
      ok: false,
      worker: { ok: false, status: 'stale', ageSeconds: 901, maxAgeSeconds: 900 },
      backup: { ok: true, status: 'ok' },
    });

    const resMissing = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: join(dir, 'nao-existe'),
        BACKUP_STATUS_FILE: backupFile,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(resMissing.status).toBe(503);
    expect(await resMissing.json()).toMatchObject({
      ok: false,
      worker: { ok: false, status: 'missing', ageSeconds: null },
      backup: { ok: true, status: 'ok' },
    });
  });

  it('retorna 503 quando o backup está ausente, corrompido, expirado, com erro ou falha no off-site', async () => {
    const workerFile = await writeWorker(60);

    const resMissing = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: join(dir, 'missing.json'),
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(resMissing.status).toBe(503);
    expect((await resMissing.json()).backup).toMatchObject({ ok: false, status: 'missing' });

    for (const bad of [
      '{json quebrado',
      JSON.stringify({ status: 'maybe', timestamp: nowSec, offsite: 'ok' }),
      JSON.stringify({ status: 'ok', timestamp: nowSec, offsite: 'ok', last_ok: 'invalido' }),
      JSON.stringify({ status: 'ok', timestamp: nowSec, offsite: 'ok', last_ok: 0 }),
      JSON.stringify({ status: 'ok', timestamp: nowSec, offsite: 'ok', last_ok: -10 }),
    ]) {
      const backupFile = await writeBackup(bad);
      const resInvalid = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
        env: {
          OPS_HEALTH_TOKEN: VALID_TOKEN,
          WORKER_HEARTBEAT_FILE: workerFile,
          BACKUP_STATUS_FILE: backupFile,
          WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
        },
        nowMs,
        limiter: freshLimiter(),
      });
      expect(resInvalid.status).toBe(503);
      expect((await resInvalid.json()).backup).toMatchObject({
        ok: false,
        status: 'invalid',
        lastOkAgeSeconds: null,
      });
    }

    const errFile = await writeBackup(
      JSON.stringify({
        status: 'error',
        timestamp: nowSec - 60,
        offsite: 'skipped',
        last_ok: nowSec - 86_400,
      }),
    );
    const resErr = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: errFile,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(resErr.status).toBe(503);
    expect((await resErr.json()).backup).toMatchObject({
      ok: false,
      status: 'error',
      offsite: 'skipped',
      ageSeconds: 60,
      lastOkAgeSeconds: 86_400,
    });

    const offsiteErrFile = await writeBackup(
      JSON.stringify({ status: 'ok', timestamp: nowSec - 60, offsite: 'error' }),
    );
    const resOffsite = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: offsiteErrFile,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(resOffsite.status).toBe(503);
    expect((await resOffsite.json()).backup).toMatchObject({
      ok: false,
      status: 'offsite_error',
      offsite: 'error',
    });

    const staleBackup = await writeBackup(
      JSON.stringify({ status: 'ok', timestamp: nowSec - 93_601, offsite: 'ok' }),
    );
    const resStale = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: staleBackup,
        WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(resStale.status).toBe(503);
    expect((await resStale.json()).backup).toMatchObject({
      ok: false,
      status: 'stale',
      ageSeconds: 93_601,
      maxAgeSeconds: 93_600,
    });
  });
});

describe('última geração de fixos e benefícios em GET /api/health/ops (EDU-33)', () => {
  let dir = '';
  const nowMs = Date.parse('2026-12-02T18:00:00.000Z');
  const nowSec = Math.floor(nowMs / 1000);
  const silent = { log: () => {}, error: () => {} };
  /** Uma Família só, como era antes da EDU-85. */
  const oneHousehold = (g: HouseholdGenerators) => async () => [
    { ok: true as const, value: await generateHousehold('00000000-0000-4000-8000-00000000000a', g, silent) },
  ];
  // Texto de erro com nome e valor fictícios: não pode aparecer nem no arquivo nem na resposta.
  const leaky = () => Promise.reject(new Error('Fixo Aluguel Fictício R$ 1.234,56 falhou'));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finah-ops-jobs-'));
  });

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function healthy() {
    const workerFile = join(dir, 'worker-heartbeat');
    await writeFile(workerFile, 'x\n', 'utf8');
    const ts = new Date(nowMs - 60_000);
    await utimes(workerFile, ts, ts);
    const backupFile = join(dir, 'backup-status.json');
    await writeFile(
      backupFile,
      JSON.stringify({ status: 'ok', timestamp: nowSec - 600, offsite: 'ok' }),
      'utf8',
    );
    return { workerFile, backupFile };
  }

  async function ask(jobsFile: string, extraEnv: Record<string, string> = {}) {
    const { workerFile, backupFile } = await healthy();
    return handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: backupFile,
        WORKER_JOBS_STATUS_FILE: jobsFile,
        ...extraEnv,
      },
      nowMs,
      limiter: freshLimiter(),
    });
  }

  it('usa /ops-status/worker/worker-jobs.json por padrão, ao lado do sinal de vida', () => {
    expect(opsHealthConfig({}, (p) => p === '/ops-status/worker').workerJobsStatusFile).toBe(
      '/ops-status/worker/worker-jobs.json',
    );
    expect(opsHealthConfig({}, () => false).workerJobsStatusFile).toBe('/tmp/finah-worker-jobs.json');
  });

  it('arquivo ausente logo após a publicação não gera alarme falso antes da primeira execução', async () => {
    const res = await ask(join(dir, 'worker-jobs.json'));
    expect(res.status).toBe(200);
    expect((await res.json()).jobs).toEqual({
      ok: true,
      status: 'missing',
      ageSeconds: null,
      maxAgeSeconds: DEFAULT_JOBS_MAX_AGE_SECONDS,
      recurring: null,
      benefits: null,
    });
  });

  it('responde 503 após uma execução com falha e volta a 200 após uma execução boa', async () => {
    const jobsFile = join(dir, 'worker-jobs.json');
    await runGenerationJob({
      runAll: oneHousehold({
        recurring: async () => ({ created: 2, failed: 1 }),
        benefits: async () => ({ created: 3, failed: 0 }),
      }),
      statusFile: jobsFile,
      now: () => nowMs - 30_000,
      ...silent,
    });
    const bad = await ask(jobsFile);
    expect(bad.status).toBe(503);
    expect(await bad.json()).toMatchObject({
      ok: false,
      worker: { ok: true },
      backup: { ok: true },
      jobs: {
        ok: false,
        status: 'failed',
        ageSeconds: 30,
        recurring: { ok: false, created: 2, failed: 1 },
        benefits: { ok: true, created: 3, failed: 0 },
      },
    });

    await runGenerationJob({
      runAll: oneHousehold({
        recurring: async () => ({ created: 1, failed: 0 }),
        benefits: async () => ({ created: 0, failed: 0 }),
      }),
      statusFile: jobsFile,
      now: () => nowMs,
      ...silent,
    });
    const good = await ask(jobsFile);
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({ ok: true, jobs: { ok: true, status: 'ok', ageSeconds: 0 } });
  });

  it('a resposta e o arquivo não têm nome, valor nem texto de erro', async () => {
    const jobsFile = join(dir, 'worker-jobs.json');
    await runGenerationJob({
      runAll: oneHousehold({ recurring: leaky, benefits: leaky }),
      statusFile: jobsFile,
      now: () => nowMs,
      ...silent,
    });
    const file = await readFile(jobsFile, 'utf8');
    expect(JSON.parse(file)).toEqual({
      timestamp: nowSec,
      recurring: { ok: false, created: 0, failed: 1 },
      benefits: { ok: false, created: 0, failed: 1 },
    });
    // campos a mais no arquivo (por exemplo, texto de erro) nunca vão para a resposta
    await writeFile(
      jobsFile,
      JSON.stringify({ ...JSON.parse(file), error: 'Fixo Aluguel Fictício R$ 1.234,56 falhou' }),
      'utf8',
    );
    const res = await ask(jobsFile);
    expect(res.status).toBe(503);
    const raw = await res.text();
    for (const text of [file, raw]) {
      expect(text).not.toMatch(/Aluguel|Fictício|1\.234|R\$|falhou/);
      expect(text).not.toContain(dir);
    }
  });

  it('arquivo corrompido ou fora do formato responde 503 como inválido', async () => {
    const jobsFile = join(dir, 'worker-jobs.json');
    const count = { ok: true, created: 1, failed: 0 };
    for (const bad of [
      '{json quebrado',
      '[]',
      JSON.stringify({ timestamp: nowSec, recurring: count }),
      JSON.stringify({ timestamp: 0, recurring: count, benefits: count }),
      JSON.stringify({ timestamp: nowSec, recurring: count, benefits: { ok: true, created: -1, failed: 0 } }),
      JSON.stringify({ timestamp: nowSec, recurring: count, benefits: { ok: 'sim', created: 1, failed: 0 } }),
    ]) {
      await writeFile(jobsFile, bad, 'utf8');
      const res = await ask(jobsFile);
      expect(res.status).toBe(503);
      expect((await res.json()).jobs).toMatchObject({ ok: false, status: 'invalid', recurring: null });
    }
  });

  async function writeJobs(jobsFile: string, ageSeconds: number, ok = true) {
    const count = { ok, created: 1, failed: ok ? 0 : 1 };
    await writeFile(
      jobsFile,
      JSON.stringify({
        timestamp: nowSec - ageSeconds,
        recurring: count,
        benefits: { ok: true, created: 0, failed: 0 },
      }),
      'utf8',
    );
  }

  it('limite de idade padrão de 26 h, ajustável por OPS_JOBS_MAX_AGE_SECONDS', () => {
    expect(DEFAULT_JOBS_MAX_AGE_SECONDS).toBe(26 * 60 * 60);
    expect(opsHealthConfig({}).jobsMaxAgeSeconds).toBe(93600);
    expect(opsHealthConfig({ OPS_JOBS_MAX_AGE_SECONDS: '7200' }).jobsMaxAgeSeconds).toBe(7200);
    expect(opsHealthConfig({ OPS_JOBS_MAX_AGE_SECONDS: 'x' }).jobsMaxAgeSeconds).toBe(93600);
  });

  it('última geração com mais de 26 h responde 503 como parada; até 26 h segue 200', async () => {
    const jobsFile = join(dir, 'worker-jobs.json');
    await writeJobs(jobsFile, 93600);
    const limit = await ask(jobsFile);
    expect(limit.status).toBe(200);
    expect((await limit.json()).jobs).toMatchObject({
      ok: true,
      status: 'ok',
      ageSeconds: 93600,
      maxAgeSeconds: 93600,
    });

    await writeJobs(jobsFile, 93601);
    const old = await ask(jobsFile);
    expect(old.status).toBe(503);
    expect(await old.json()).toMatchObject({
      ok: false,
      worker: { ok: true },
      backup: { ok: true },
      jobs: { ok: false, status: 'stale', ageSeconds: 93601, maxAgeSeconds: 93600 },
    });
  });

  it('o limite de idade segue OPS_JOBS_MAX_AGE_SECONDS e conta do timestamp gravado, não da data do arquivo', async () => {
    const jobsFile = join(dir, 'worker-jobs.json');
    await writeJobs(jobsFile, 7201);
    // arquivo tocado agora: a idade ainda vem do timestamp de dentro dele
    await utimes(jobsFile, new Date(nowMs), new Date(nowMs));
    const res = await ask(jobsFile, { OPS_JOBS_MAX_AGE_SECONDS: '7200' });
    expect(res.status).toBe(503);
    expect((await res.json()).jobs).toMatchObject({ status: 'stale', ageSeconds: 7201, maxAgeSeconds: 7200 });
  });

  it('geração com falha e também velha responde failed, não stale', async () => {
    const jobsFile = join(dir, 'worker-jobs.json');
    await writeJobs(jobsFile, 200_000, false);
    const res = await ask(jobsFile);
    expect(res.status).toBe(503);
    expect((await res.json()).jobs).toMatchObject({ ok: false, status: 'failed', ageSeconds: 200_000 });
  });

  it('arquivo de status que existe mas não pode ser lido (EISDIR) responde 503 como inválido', async () => {
    const jobsFile = join(dir, 'worker-jobs.json');
    await mkdir(jobsFile);
    const res = await ask(jobsFile);
    expect(res.status).toBe(503);
    expect((await res.json()).jobs).toEqual({
      ok: false,
      status: 'invalid',
      ageSeconds: null,
      maxAgeSeconds: DEFAULT_JOBS_MAX_AGE_SECONDS,
      recurring: null,
      benefits: null,
    });
  });
});

describe('ensaio mensal de restauração em GET /api/health/ops (EDU-38)', () => {
  const nowMs = Date.parse('2026-12-02T18:00:00.000Z');
  const nowSec = Math.floor(nowMs / 1000);
  const day = 24 * 60 * 60;
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finah-ops-drill-'));
  });

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function check(content: string | null, env: Record<string, string> = {}) {
    const file = join(dir, 'restore-drill.json');
    if (content !== null) await writeFile(file, content, 'utf8');
    const cfg = opsHealthConfig({ DRILL_STATUS_FILE: file, ...env });
    return checkDrillStatus(cfg.drillStatusFile, cfg.drillMaxAgeSeconds, nowMs);
  }
  const json = (status: string, ageSeconds: number) =>
    JSON.stringify({ status, timestamp: nowSec - ageSeconds });

  it('antes do primeiro ensaio, arquivo ausente não é falha', async () => {
    expect(await check(null)).toMatchObject({ ok: true, status: 'missing', maxAgeSeconds: 35 * day });
    expect(opsHealthConfig({}).drillStatusFile).toBe('/ops-status/backup/restore-drill.json');
  });

  it('ensaio bom vale por 35 dias; falho ou vencido não', async () => {
    expect(await check(json('ok', 35 * day))).toMatchObject({ ok: true, status: 'ok' });
    expect(await check(json('ok', 35 * day + 1))).toMatchObject({ ok: false, status: 'stale' });
    expect(await check(json('error', 60))).toMatchObject({ ok: false, status: 'failed' });
  });

  it('arquivo ilegível não passa por bom', async () => {
    for (const content of ['', 'null', '{"status":"ok"}', '{"status":"talvez","timestamp":1}']) {
      expect(await check(content)).toMatchObject({ ok: false, status: 'invalid' });
    }
  });

  it('ensaio que falhou derruba a rota para 503', async () => {
    await writeFile(join(dir, 'restore-drill.json'), json('error', 60), 'utf8');
    const res = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: { OPS_HEALTH_TOKEN: VALID_TOKEN, DRILL_STATUS_FILE: join(dir, 'restore-drill.json') },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(res.status).toBe(503);
    expect((await res.json()).restore).toEqual({
      ok: false,
      status: 'failed',
      ageSeconds: 60,
      maxAgeSeconds: 35 * day,
    });
  });
});

describe('C29 · provisioner em GET /api/health/ops (EDU-105, W1/W2/U2/U3)', () => {
  const nowMs = Date.parse('2026-12-19T15:00:00.000Z');
  const nowSec = Math.floor(nowMs / 1000);
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finah-ops-prov-'));
  });

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function writeBase(backupStatus: 'ok' | 'error' = 'ok') {
    const workerFile = join(dir, 'worker-heartbeat');
    await writeFile(workerFile, 'x\n', 'utf8');
    const ts = new Date(nowMs - 60_000);
    await utimes(workerFile, ts, ts);
    const backupFile = join(dir, 'backup-status.json');
    await writeFile(
      backupFile,
      JSON.stringify({ status: backupStatus, timestamp: nowSec - 600, offsite: 'ok' }),
      'utf8',
    );
    return {
      OPS_HEALTH_TOKEN: VALID_TOKEN,
      WORKER_HEARTBEAT_FILE: workerFile,
      BACKUP_STATUS_FILE: backupFile,
      WORKER_JOBS_STATUS_FILE: join(dir, 'worker-jobs.json'),
      DRILL_STATUS_FILE: join(dir, 'restore-drill.json'),
    };
  }

  it('sem PROVISIONER_STATUS_FILE o campo não aparece e a resposta segue igual', async () => {
    const env = await writeBase();
    const res = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env,
      nowMs,
      limiter: freshLimiter(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect('provisioner' in body).toBe(false);
  });

  it('W1/W2 · provisioner ok dá 200 sem contagens; falha só no provisioner ou só no backup dá 503 independente', async () => {
    const provFile = join(dir, 'provisioner-status.json');
    await writeFile(provFile, JSON.stringify({ timestamp: nowSec - 30, failed: 0, full: 0, waiting: 0 }));

    const okRes = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: { ...(await writeBase('ok')), PROVISIONER_STATUS_FILE: provFile },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.provisioner).toEqual({
      ok: true,
      status: 'ok',
      ageSeconds: 30,
      maxAgeSeconds: DEFAULT_PROVISIONER_MAX_AGE_SECONDS,
    });
    expect(JSON.stringify(okBody)).not.toMatch(/failed|full|waiting/);

    // Só o provisioner com falha (W1): provisioner.ok=false e os outros quatro true.
    for (const payload of [
      { timestamp: nowSec - 10, failed: 1, full: 0, waiting: 0 },
      { timestamp: nowSec - 10, failed: 0, full: 1, waiting: 0 },
      { timestamp: nowSec - 10, failed: 0, full: 0, waiting: 1 },
    ]) {
      await writeFile(provFile, JSON.stringify(payload));
      const res = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
        env: { ...(await writeBase('ok')), PROVISIONER_STATUS_FILE: provFile },
        nowMs,
        limiter: freshLimiter(),
      });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toMatchObject({
        ok: false,
        worker: { ok: true },
        backup: { ok: true },
        jobs: { ok: true },
        restore: { ok: true },
        provisioner: { ok: false, status: 'failed', ageSeconds: 10 },
      });
      expect(Object.keys(body.provisioner).sort()).toEqual(['ageSeconds', 'maxAgeSeconds', 'ok', 'status']);
    }

    // Só o backup com falha (W1): backup.ok=false e provisioner.ok=true.
    await writeFile(provFile, JSON.stringify({ timestamp: nowSec - 10, failed: 0, full: 0, waiting: 0 }));
    const backupFail = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: { ...(await writeBase('error')), PROVISIONER_STATUS_FILE: provFile },
      nowMs,
      limiter: freshLimiter(),
    });
    expect(backupFail.status).toBe(503);
    expect(await backupFail.json()).toMatchObject({
      ok: false,
      backup: { ok: false },
      provisioner: { ok: true, status: 'ok' },
    });
  });

  it('arquivo ausente, velho ou com falha+velho segue a ordem invalid > failed > stale > ok', async () => {
    const provFile = join(dir, 'missing-prov.json');
    expect(await checkProvisionerStatus(provFile, 900, nowMs)).toEqual({
      ok: false,
      status: 'missing',
      ageSeconds: null,
      maxAgeSeconds: 900,
    });

    const staleFile = join(dir, 'stale.json');
    await writeFile(staleFile, JSON.stringify({ timestamp: nowSec - 901, failed: 0, full: 0, waiting: 0 }));
    expect(await checkProvisionerStatus(staleFile, 900, nowMs)).toEqual({
      ok: false,
      status: 'stale',
      ageSeconds: 901,
      maxAgeSeconds: 900,
    });

    // Falha + velho responde failed, não stale.
    await writeFile(staleFile, JSON.stringify({ timestamp: nowSec - 901, failed: 1, full: 0, waiting: 0 }));
    expect(await checkProvisionerStatus(staleFile, 900, nowMs)).toEqual({
      ok: false,
      status: 'failed',
      ageSeconds: 901,
      maxAgeSeconds: 900,
    });
  });

  it('U3 · formato fechado: campo a mais/menos, negativo, futuro, tamanho acima do limite ou EISDIR vira invalid', async () => {
    const provFile = join(dir, 'bad.json');
    for (const bad of [
      '',
      '{quebrado',
      '[]',
      JSON.stringify({ timestamp: nowSec, failed: 0, full: 0 }),
      JSON.stringify({ timestamp: nowSec, failed: 0, full: 0, waiting: 0, extra: 1 }),
      JSON.stringify({ timestamp: nowSec, failed: -1, full: 0, waiting: 0 }),
      JSON.stringify({ timestamp: nowSec, failed: 1.5, full: 0, waiting: 0 }),
      JSON.stringify({ timestamp: nowSec + 1, failed: 0, full: 0, waiting: 0 }),
      JSON.stringify({ timestamp: 0, failed: 0, full: 0, waiting: 0 }),
      JSON.stringify({ timestamp: nowSec, failed: 0, full: 0, waiting: 0, unsaved: -1 }),
      JSON.stringify({ timestamp: nowSec, failed: 0, full: 0, waiting: 0, unsaved: '2' }),
      JSON.stringify({ timestamp: nowSec, failed: 0, full: 0, unsaved: 0 }),
      JSON.stringify({ timestamp: nowSec, failed: 0, full: 0, waiting: 0, unsaved: 0, extra: 1 }),
      `{"timestamp":${nowSec},"failed":0,"full":0,"waiting":0${' '.repeat(500)}}`,
    ]) {
      await writeFile(provFile, bad);
      expect(await checkProvisionerStatus(provFile, 900, nowMs), bad.slice(0, 60)).toEqual({
        ok: false,
        status: 'invalid',
        ageSeconds: null,
        maxAgeSeconds: 900,
      });
    }

    // EDU-202: `unsaved` é opcional e só informativo; com ou sem ele, o resultado é o mesmo.
    for (const unsaved of [undefined, 0, 4]) {
      await writeFile(
        provFile,
        JSON.stringify({ timestamp: nowSec - 10, failed: 0, full: 0, waiting: 0, unsaved }),
      );
      expect(await checkProvisionerStatus(provFile, 900, nowMs)).toEqual({
        ok: true,
        status: 'ok',
        ageSeconds: 10,
        maxAgeSeconds: 900,
      });
    }

    const dirPath = join(dir, 'prov-dir');
    await mkdir(dirPath);
    expect(await checkProvisionerStatus(dirPath, 900, nowMs)).toEqual({
      ok: false,
      status: 'invalid',
      ageSeconds: null,
      maxAgeSeconds: 900,
    });
  });
});
