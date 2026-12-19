/**
 * Os pontos que registram erro inesperado (ações do app e geração ao abrir uma tela) usam o resumo padronizado:
 * nome, código e regra do banco. Dado fictício.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyDB } from '@/db/client';
import { runAction, type ServiceCtx, UserError } from './context';
import { ensureOccurrences } from './ensure-occurrences';

const MARCADOR = 'MARCADOR-FICTICIO-456';

vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('./recurring', () => ({ generateOccurrences: () => Promise.reject(dbError()) }));
vi.mock('./benefits', () => ({ generateBenefitCredits: () => Promise.reject(dbError()) }));

/** Erro do banco no formato de produção: Drizzle por fora (mensagem com params), postgres.js na causa. */
function dbError() {
  return Object.assign(
    new Error(`Failed query: insert into "recurring_templates" ...\nparams: ${MARCADOR},-1`),
    {
      name: 'DrizzleQueryError',
      cause: Object.assign(new Error(`falha com ${MARCADOR}`), {
        code: '23514',
        constraint_name: 'recurring_amount_positive',
        detail: `Failing row contains (${MARCADOR}, -1)`,
      }),
    },
  );
}

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(
      args.map((a) => (a instanceof Error ? `${a.message} ${String(a.cause)}` : String(a))).join(' '),
    );
  });
});
afterEach(() => vi.restoreAllMocks());

describe('log de erro no resumo padronizado', () => {
  it('runAction: só nome, código e regra', async () => {
    const r = await runAction(() => Promise.reject(dbError()));
    expect(r.ok).toBe(false);
    expect(logged).toEqual([
      '[action] erro inesperado: DrizzleQueryError 23514 regra recurring_amount_positive',
    ]);
    expect(logged.join('\n')).not.toContain(MARCADOR);
  });

  it('runAction: erro de regra de negócio continua sem log', async () => {
    await runAction(() => Promise.reject(new UserError('Mensagem para a tela.')));
    expect(logged).toEqual([]);
  });

  it('ensureOccurrences: os dois geradores logam só nome, código e regra', async () => {
    await ensureOccurrences({
      db: {} as AnyDB,
      today: '2026-04-15',
      householdId: '00000000-0000-4000-8000-000000000001',
    });
    expect(logged).toEqual([
      '[ocorrências] falha ao gerar: DrizzleQueryError 23514 regra recurring_amount_positive',
      '[benefícios] falha ao creditar: DrizzleQueryError 23514 regra recurring_amount_positive',
    ]);
    expect(logged.join('\n')).not.toContain(MARCADOR);
  });

  it('ensureOccurrences sem ctx.db lança erro (D2: sem reserva silenciosa)', async () => {
    await expect(ensureOccurrences({} as ServiceCtx)).rejects.toThrow(/ctx\.db/);
  });
});
