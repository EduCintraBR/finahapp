import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_OPS_JOBS_STATUS_FILE,
  FALLBACK_JOBS_STATUS_FILE,
  resolveWorkerJobsStatusFile,
  runGenerationJob,
} from './jobs-status';

const silent = { log: () => {}, error: () => {} };

describe('arquivo da última geração do worker', () => {
  let dir = '';
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'finah-jobs-status-'));
  });
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('resolve o caminho: explícito, pasta do worker no volume, ou /tmp', () => {
    expect(resolveWorkerJobsStatusFile({ WORKER_JOBS_STATUS_FILE: ' /x/y.json ' }, () => true)).toBe(
      '/x/y.json',
    );
    expect(resolveWorkerJobsStatusFile({}, (p) => p === '/ops-status/worker')).toBe(
      DEFAULT_OPS_JOBS_STATUS_FILE,
    );
    expect(resolveWorkerJobsStatusFile({}, () => false)).toBe(FALLBACK_JOBS_STATUS_FILE);
  });

  it('fixos caindo por inteiro não impedem os benefícios, e o job nunca lança', async () => {
    const file = join(dir, 'sub', 'worker-jobs.json');
    let benefitsRan = false;
    const status = await runGenerationJob({
      recurring: () => Promise.reject(Object.assign(new Error('Fixo Fictício 10000'), { code: '57P01' })),
      benefits: async () => {
        benefitsRan = true;
        return { created: 2, failed: 0 };
      },
      statusFile: file,
      now: () => 1_765_000_000_000,
      ...silent,
    });
    expect(benefitsRan).toBe(true);
    expect(status).toEqual({
      timestamp: 1_765_000_000,
      recurring: { ok: false, created: 0, failed: 1 },
      benefits: { ok: true, created: 2, failed: 0 },
    });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(status);
    expect(await readdir(join(dir, 'sub'))).toEqual(['worker-jobs.json']); // sem temporário esquecido
  });

  it('não lança se não conseguir gravar o arquivo', async () => {
    const blocker = join(dir, 'arquivo');
    await writeFile(blocker, 'x', 'utf8');
    const errors: string[] = [];
    const status = await runGenerationJob({
      recurring: async () => ({ created: 1, failed: 0 }),
      benefits: async () => ({ created: 0, failed: 0 }),
      statusFile: join(blocker, 'worker-jobs.json'), // pasta impossível: "arquivo" não é pasta
      log: () => {},
      error: (msg) => errors.push(msg),
    });
    expect(status.recurring.ok).toBe(true);
    // Só o código do erro (EEXIST ou ENOTDIR, conforme o sistema), nunca o caminho nem a mensagem.
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^\[worker\] não consegui gravar o status da geração: Error E[A-Z]+$/);
  });
});
