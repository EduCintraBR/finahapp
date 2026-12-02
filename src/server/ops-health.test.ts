import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPublicPath } from '@/auth.config';
import { handleOpsHealthRequest, isAuthorizedBearer } from './ops-health';

const VALID_TOKEN = 'ops-health-token-a1b2c3d4e5f6g7h8';

function makeReq(authHeader?: string): Request {
  const headers = new Headers();
  if (authHeader !== undefined) headers.set('authorization', authHeader);
  return new Request('http://localhost:3000/api/health/ops', { method: 'GET', headers });
}

describe('autenticação e visibilidade de /api/health/ops', () => {
  it('libera /api/health/ops no isPublicPath sem exigir login de sessão', () => {
    expect(isPublicPath('/api/health')).toBe(true);
    expect(isPublicPath('/api/health/ops')).toBe(true);
    expect(isPublicPath('/api/entries')).toBe(false);
  });

  it('compara Bearer token em tempo constante inclusive para tamanhos diferentes', () => {
    expect(isAuthorizedBearer(`Bearer ${VALID_TOKEN}`, VALID_TOKEN)).toBe(true);
    expect(isAuthorizedBearer(`bearer ${VALID_TOKEN}`, VALID_TOKEN)).toBe(true);
    expect(isAuthorizedBearer(`Bearer ${VALID_TOKEN.slice(0, -1)}x`, VALID_TOKEN)).toBe(false);
    expect(isAuthorizedBearer('Bearer curto', VALID_TOKEN)).toBe(false);
    expect(isAuthorizedBearer('Basic abc', VALID_TOKEN)).toBe(false);
    expect(isAuthorizedBearer('Bearer ', VALID_TOKEN)).toBe(false);
    expect(isAuthorizedBearer(null, VALID_TOKEN)).toBe(false);
  });

  it('retorna 503 sem vazar detalhes quando OPS_HEALTH_TOKEN não está configurado', async () => {
    const res = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), { env: {} });
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: false });
  });

  it('retorna 401 sem token ou com token inválido', async () => {
    const env = { OPS_HEALTH_TOKEN: VALID_TOKEN };

    for (const header of [undefined, '', 'Basic 123', 'Bearer errado', `Bearer ${VALID_TOKEN}extra`]) {
      const res = await handleOpsHealthRequest(makeReq(header), { env });
      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({ ok: false });
    }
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

  it('retorna 200 quando worker e backup estão saudáveis (offsite ok ou skipped, last_ok opcional) e sem vazar caminhos/dados', async () => {
    const workerFile = await writeWorker(120);
    const backupFile = await writeBackup(
      JSON.stringify({
        status: 'ok',
        timestamp: nowSec - 3600,
        offsite: 'ok',
        last_ok: nowSec - 3600,
        // campo extra inesperado jamais deve aparecer na resposta
        balanceCents: 999_999,
      }),
    );

    const res = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: backupFile,
      },
      nowMs,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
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
    });
    const raw = JSON.stringify(body);
    expect(raw).not.toContain(dir);
    expect(raw).not.toContain(VALID_TOKEN);
    expect(raw).not.toContain('balanceCents');

    // offsite: "skipped" e last_ok ausente continuam saudáveis sem quebrar
    await writeBackup(JSON.stringify({ status: 'ok', timestamp: nowSec - 600, offsite: 'skipped' }));
    const resSkipped = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: backupFile,
      },
      nowMs,
    });
    expect(resSkipped.status).toBe(200);
    expect((await resSkipped.json()).backup).toMatchObject({
      ok: true,
      status: 'ok',
      offsite: 'skipped',
      lastOkAgeSeconds: null,
    });

    // last_ok: null explícito também é aceito sem quebrar
    await writeBackup(
      JSON.stringify({ status: 'ok', timestamp: nowSec - 600, offsite: 'ok', last_ok: null }),
    );
    const resNullLastOk = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: backupFile,
      },
      nowMs,
    });
    expect(resNullLastOk.status).toBe(200);
    expect((await resNullLastOk.json()).backup).toMatchObject({
      ok: true,
      status: 'ok',
      lastOkAgeSeconds: null,
    });
  });

  it('retorna 503 quando o heartbeat do worker está expirado ou ausente', async () => {
    const backupFile = await writeBackup(
      JSON.stringify({ status: 'ok', timestamp: nowSec - 600, offsite: 'ok' }),
    );

    // Worker expirado (> 15 min)
    const staleWorker = await writeWorker(901);
    const resStale = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: staleWorker,
        BACKUP_STATUS_FILE: backupFile,
      },
      nowMs,
    });
    expect(resStale.status).toBe(503);
    expect(await resStale.json()).toMatchObject({
      ok: false,
      worker: { ok: false, status: 'stale', ageSeconds: 901, maxAgeSeconds: 900 },
      backup: { ok: true, status: 'ok' },
    });

    // Worker ausente
    const resMissing = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: join(dir, 'nao-existe'),
        BACKUP_STATUS_FILE: backupFile,
      },
      nowMs,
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

    // Ausente
    const resMissing = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: join(dir, 'missing.json'),
      },
      nowMs,
    });
    expect(resMissing.status).toBe(503);
    expect((await resMissing.json()).backup).toMatchObject({ ok: false, status: 'missing' });

    // Corrompido (JSON inválido, schema inválido e last_ok inválido)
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
        },
        nowMs,
      });
      expect(resInvalid.status).toBe(503);
      expect((await resInvalid.json()).backup).toMatchObject({
        ok: false,
        status: 'invalid',
        lastOkAgeSeconds: null,
      });
    }

    // Status error mantendo lastOkAgeSeconds do último backup bem-sucedido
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
      },
      nowMs,
    });
    expect(resErr.status).toBe(503);
    expect((await resErr.json()).backup).toMatchObject({
      ok: false,
      status: 'error',
      offsite: 'skipped',
      ageSeconds: 60,
      lastOkAgeSeconds: 86_400,
    });

    // Offsite error
    const offsiteErrFile = await writeBackup(
      JSON.stringify({ status: 'ok', timestamp: nowSec - 60, offsite: 'error' }),
    );
    const resOffsite = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: offsiteErrFile,
      },
      nowMs,
    });
    expect(resOffsite.status).toBe(503);
    expect((await resOffsite.json()).backup).toMatchObject({
      ok: false,
      status: 'offsite_error',
      offsite: 'error',
    });

    // Expirado (> 26 h)
    const staleBackup = await writeBackup(
      JSON.stringify({ status: 'ok', timestamp: nowSec - 93_601, offsite: 'ok' }),
    );
    const resStale = await handleOpsHealthRequest(makeReq(`Bearer ${VALID_TOKEN}`), {
      env: {
        OPS_HEALTH_TOKEN: VALID_TOKEN,
        WORKER_HEARTBEAT_FILE: workerFile,
        BACKUP_STATUS_FILE: staleBackup,
      },
      nowMs,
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
