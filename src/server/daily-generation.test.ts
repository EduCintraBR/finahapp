import { beforeEach, describe, expect, it } from 'vitest';
import { invalidateDailyGeneration, runOncePerDay } from './daily-generation';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

describe('trava diária da geração (EDU-36)', () => {
  let calls = 0;
  const ok = async () => {
    calls++;
    return 0;
  };
  beforeEach(() => {
    invalidateDailyGeneration();
    calls = 0;
  });

  it('roda uma vez no dia e de novo quando o dia muda', async () => {
    await runOncePerDay(A, '2026-10-15', ok);
    await runOncePerDay(A, '2026-10-15', ok);
    expect(calls).toBe(1);
    await runOncePerDay(A, '2026-10-16', ok);
    expect(calls).toBe(2);
  });

  it('com item falhando não marca o dia', async () => {
    await runOncePerDay(A, '2026-10-15', async () => {
      calls++;
      return 1;
    });
    await runOncePerDay(A, '2026-10-15', ok);
    await runOncePerDay(A, '2026-10-15', ok);
    expect(calls).toBe(2);
  });

  it('chamadas ao mesmo tempo esperam a mesma execução', async () => {
    let release = () => {};
    const slow = () =>
      new Promise<number>((resolve) => {
        calls++;
        release = () => resolve(0);
      });
    const a = runOncePerDay(A, '2026-10-15', slow);
    const b = runOncePerDay(A, '2026-10-15', slow);
    release();
    await Promise.all([a, b]);
    expect(calls).toBe(1);
  });

  it('desmarcar faz a próxima chamada rodar; mudança durante a execução não marca o dia', async () => {
    await runOncePerDay(A, '2026-10-15', ok);
    invalidateDailyGeneration();
    await runOncePerDay(A, '2026-10-15', ok);
    expect(calls).toBe(2);

    invalidateDailyGeneration();
    await runOncePerDay(A, '2026-10-15', async () => {
      calls++;
      invalidateDailyGeneration(); // alguém mudou o saldo inicial enquanto gerava
      return 0;
    });
    await runOncePerDay(A, '2026-10-15', ok);
    expect(calls).toBe(4);
  });

  it('por Família (EDU-85): o dia feito numa não vale para a outra', async () => {
    await runOncePerDay(A, '2026-10-15', ok);
    await runOncePerDay(B, '2026-10-15', ok);
    await runOncePerDay(A, '2026-10-15', ok);
    await runOncePerDay(B, '2026-10-15', ok);
    expect(calls).toBe(2);
  });

  it('por Família (EDU-85): falha numa não marca a outra e não impede a outra de marcar', async () => {
    await runOncePerDay(A, '2026-10-15', async () => {
      calls++;
      return 1;
    });
    await runOncePerDay(B, '2026-10-15', ok);
    await runOncePerDay(B, '2026-10-15', ok);
    await runOncePerDay(A, '2026-10-15', ok);
    expect(calls).toBe(3);
  });

  it('por Família (EDU-85): desmarcar uma não desmarca a outra; sem id desmarca todas', async () => {
    await runOncePerDay(A, '2026-10-15', ok);
    await runOncePerDay(B, '2026-10-15', ok);
    invalidateDailyGeneration(A);
    await runOncePerDay(A, '2026-10-15', ok);
    await runOncePerDay(B, '2026-10-15', ok);
    expect(calls).toBe(3);
    invalidateDailyGeneration();
    await runOncePerDay(A, '2026-10-15', ok);
    await runOncePerDay(B, '2026-10-15', ok);
    expect(calls).toBe(5);
  });

  it('por Família (EDU-85): execução em andamento numa não é reaproveitada pela outra', async () => {
    let release = () => {};
    const slow = () =>
      new Promise<number>((resolve) => {
        calls++;
        release = () => resolve(0);
      });
    const a = runOncePerDay(A, '2026-10-15', slow);
    const b = runOncePerDay(B, '2026-10-15', ok);
    await b;
    release();
    await a;
    expect(calls).toBe(2);
  });

  it('sem householdId recusa', async () => {
    await expect(runOncePerDay('', '2026-10-15', ok)).rejects.toThrow(/householdId/);
    expect(calls).toBe(0);
  });
});
