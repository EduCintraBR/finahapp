import { describe, expect, it } from 'vitest';
import { PREPARATION_LIMITS, RequestQuota } from './request-quota';

describe('RequestQuota', () => {
  it('janela deslizante: o pedido além do teto espera a vaga do mais antigo', () => {
    let t = 1_000_000;
    const q = new RequestQuota(60_000, 3, () => t);
    expect([q.take('a'), q.take('a')]).toEqual([0, 0]);
    t += 30_000;
    expect(q.take('a')).toBe(0);
    expect(q.take('a')).toBe(30_000);
    expect(q.take('b')).toBe(0); // outra chave tem a própria cota
    t += 29_999;
    expect(q.take('a')).toBe(1);
    t += 1;
    // Os dois primeiros saíram da janela; o pedido recusado não contou.
    expect([q.take('a'), q.take('a'), q.take('a')]).toEqual([0, 0, 30_000]);
  });

  it('limites combinados com a Cibersecurity', () => {
    expect(PREPARATION_LIMITS).toEqual({
      windowMs: 60_000,
      perAccount: 60,
      perIp: 120,
      renewWindowMs: 600_000,
      renewPerAccount: 3,
    });
  });
});
