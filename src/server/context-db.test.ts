/**
 * EDU-84 (D2): nenhum serviço ou helper recorre a `getDb()` em reserva silenciosa quando `ctx.db` falta.
 * Sem `ctx.db`, a chamada rejeita com erro e `getDb` nunca é acionado.
 */
import { describe, expect, it, vi } from 'vitest';
import { stopBudget } from './budgets';
import type { ServiceCtx } from './context';
import { removeEntry } from './entries';
import { ensureOccurrences, ensureOccurrencesOn } from './ensure-occurrences';
import { deleteLoan } from './loans';
import { createStockLocation } from './stock';

const { getDbSpy } = vi.hoisted(() => ({ getDbSpy: vi.fn() }));
vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('@/db/client', () => ({ getDb: getDbSpy, createDb: getDbSpy }));

const ctxWithoutDb = {
  userId: '00000000-0000-4000-8000-000000000001',
  householdId: '00000000-0000-4000-8000-000000000002',
  today: '2026-04-15',
} as unknown as ServiceCtx;

const FAKE_ID = '00000000-0000-4000-8000-000000000003';

describe('D2 · sem reserva silenciosa no getDb() quando ctx.db falta', () => {
  it('ensureOccurrences e ensureOccurrencesOn rejeitam sem db e nunca chamam getDb', async () => {
    await expect(ensureOccurrences(ctxWithoutDb)).rejects.toThrow();
    await expect(ensureOccurrencesOn(undefined as never, '2026-04-15', FAKE_ID)).rejects.toThrow();
    expect(getDbSpy).not.toHaveBeenCalled();
  });

  it('serviços de finanças e estoque rejeitam sem ctx.db e nunca chamam getDb', async () => {
    await expect(removeEntry(ctxWithoutDb, FAKE_ID, 1)).rejects.toThrow();
    await expect(createStockLocation(ctxWithoutDb, 'Despensa')).rejects.toThrow();
    await expect(stopBudget(ctxWithoutDb, FAKE_ID, '2026-04-01')).rejects.toThrow();
    await expect(deleteLoan(ctxWithoutDb, FAKE_ID)).rejects.toThrow();
    expect(getDbSpy).not.toHaveBeenCalled();
  });
});
