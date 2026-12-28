import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runSeedCli } from '../src/db/seed';

/** scripts/seed-refusal.sh (EDU-122): a conferência que o compose-smoke.sh faz da recusa do seed em produção. */
const SCRIPT = join(import.meta.dirname, 'seed-refusal.sh');

const check = (rc: number, stderr: string) =>
  spawnSync('bash', ['-c', `. "${SCRIPT}"; seed_refusal_check "$1" "$2"`, '_', String(rc), stderr], {
    encoding: 'utf8',
  });

/** O que o seed de verdade escreve no stderr quando recusa NODE_ENV=production (sem conectar no banco). */
async function realRefusal(): Promise<{ code: number; stderr: string }> {
  const lines: string[] = [];
  const code = await runSeedCli(
    { NODE_ENV: 'production', DATABASE_URL: 'postgres://ficticio@db:5432/finah' },
    {
      createDb: vi.fn(),
      log: vi.fn(),
      error: (...args: unknown[]) => void lines.push(args.map(String).join(' ')),
    },
  );
  return { code, stderr: lines.join('\n') };
}

describe('scripts/seed-refusal.sh', () => {
  it('aceita a recusa real do seed (código 1 e a mensagem atual da guarda)', async () => {
    const { code, stderr } = await realRefusal();
    const r = check(code, stderr);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toBe('');
  });

  it.each([0, 2, 127])('recusa saída %i: só código 1 conta como recusa', async (rc) => {
    const { stderr } = await realRefusal();
    const r = check(rc, stderr);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(`deveria sair com 1 (saiu com ${rc})`);
  });

  it.each([
    ['vazio', ''],
    ['imagem quebrada', "Error: Cannot find module '/app/dist/seed.mjs'"],
    ['erro de conexão', '[seed] falhou: getaddrinfo ENOTFOUND db'],
    [
      'outro NODE_ENV',
      'O seed só roda com NODE_ENV=development ou NODE_ENV=test (recebido: NODE_ENV="staging")',
    ],
  ])('recusa código 1 sem a mensagem da guarda (%s)', (_nome, stderr) => {
    const r = check(1, stderr);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('sem a mensagem de recusa da guarda');
  });

  it('recusa quando o seed tentou conectar, mesmo com a mensagem da guarda', async () => {
    const { stderr } = await realRefusal();
    const r = check(1, `${stderr}\n[seed] falhou: connection refused`);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('tentou conectar antes de recusar');
  });
});
