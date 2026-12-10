import { beforeEach, describe, expect, it } from 'vitest';
import { invalidateDailyGeneration, runOncePerDay } from './daily-generation';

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
    await runOncePerDay('2026-10-15', ok);
    await runOncePerDay('2026-10-15', ok);
    expect(calls).toBe(1);
    await runOncePerDay('2026-10-16', ok);
    expect(calls).toBe(2);
  });

  it('com item falhando não marca o dia', async () => {
    await runOncePerDay('2026-10-15', async () => {
      calls++;
      return 1;
    });
    await runOncePerDay('2026-10-15', ok);
    await runOncePerDay('2026-10-15', ok);
    expect(calls).toBe(2);
  });

  it('chamadas ao mesmo tempo esperam a mesma execução', async () => {
    let release = () => {};
    const slow = () =>
      new Promise<number>((resolve) => {
        calls++;
        release = () => resolve(0);
      });
    const a = runOncePerDay('2026-10-15', slow);
    const b = runOncePerDay('2026-10-15', slow);
    release();
    await Promise.all([a, b]);
    expect(calls).toBe(1);
  });

  it('desmarcar faz a próxima chamada rodar; mudança durante a execução não marca o dia', async () => {
    await runOncePerDay('2026-10-15', ok);
    invalidateDailyGeneration();
    await runOncePerDay('2026-10-15', ok);
    expect(calls).toBe(2);

    invalidateDailyGeneration();
    await runOncePerDay('2026-10-15', async () => {
      calls++;
      invalidateDailyGeneration(); // alguém mudou o saldo inicial enquanto gerava
      return 0;
    });
    await runOncePerDay('2026-10-15', ok);
    expect(calls).toBe(4);
  });
});
