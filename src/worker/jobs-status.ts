/**
 * Resultado da última geração de fixos e benefícios do worker, para a saúde interna (`/api/health/ops`).
 *
 * - Arquivo: default `/ops-status/worker/worker-jobs.json` quando `/ops-status/worker` existir (mesma subpasta do
 *   sinal de vida), com fallback `/tmp/finah-worker-jobs.json` em ambiente local/testes (ou caminho explícito em
 *   `WORKER_JOBS_STATUS_FILE`). Gravado atomicamente (arquivo temporário + rename).
 * - Conteúdo: só horário e contagens. Nunca nome, valor ou texto de erro (nem no log, que leva só o código).
 * - Os dois geradores rodam de forma independente: uma falha inteira nos fixos não impede os benefícios.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { errorCode } from '@/server/error-code';
import type { GenerationResult } from '@/server/recurring';
import { DEFAULT_OPS_WORKER_DIR } from './heartbeat';

export const DEFAULT_OPS_JOBS_STATUS_FILE = '/ops-status/worker/worker-jobs.json';
export const FALLBACK_JOBS_STATUS_FILE = '/tmp/finah-worker-jobs.json';

/** Contagem de um gerador. `ok` é falso se algum item falhou ou se o gerador inteiro caiu. */
export type JobCount = { ok: boolean; created: number; failed: number };

export type JobsStatus = {
  /** Fim da execução, em segundos desde 1970 (como o status do backup). */
  timestamp: number;
  recurring: JobCount;
  benefits: JobCount;
};

export function resolveWorkerJobsStatusFile(
  env: Record<string, string | undefined> = process.env,
  dirExists: (path: string) => boolean = existsSync,
): string {
  const configured = env.WORKER_JOBS_STATUS_FILE?.trim();
  if (configured) return configured;
  return dirExists(DEFAULT_OPS_WORKER_DIR) ? DEFAULT_OPS_JOBS_STATUS_FILE : FALLBACK_JOBS_STATUS_FILE;
}

export async function writeJobsStatusFile(filePath: string, status: JobsStatus): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, `${JSON.stringify(status)}\n`, 'utf8');
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function runOne(
  label: string,
  generate: () => Promise<GenerationResult>,
  log: (msg: string) => void,
  error: (msg: string) => void,
): Promise<JobCount> {
  try {
    const { created, failed } = await generate();
    log(`[worker] ${label}: ${created} gerados, ${failed} com erro`);
    return { ok: failed === 0, created, failed };
  } catch (err) {
    error(`[worker] ${label}: falha geral: ${errorCode(err)}`);
    return { ok: false, created: 0, failed: 1 };
  }
}

export type GenerationJobDeps = {
  recurring: () => Promise<GenerationResult>;
  benefits: () => Promise<GenerationResult>;
  statusFile: string;
  now?: () => number;
  log?: (msg: string) => void;
  error?: (msg: string) => void;
};

/** Roda fixos e depois benefícios, cada um protegido, e grava o resultado. Nunca lança. */
export async function runGenerationJob(deps: GenerationJobDeps): Promise<JobsStatus> {
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  const recurring = await runOne('fixos', deps.recurring, log, error);
  const benefits = await runOne('benefícios', deps.benefits, log, error);
  const status: JobsStatus = {
    timestamp: Math.floor((deps.now ?? Date.now)() / 1000),
    recurring,
    benefits,
  };
  try {
    await writeJobsStatusFile(deps.statusFile, status);
  } catch (err) {
    error(`[worker] não consegui gravar o status da geração: ${errorCode(err)}`);
  }
  return status;
}
