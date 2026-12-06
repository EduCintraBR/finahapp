import { describe, expect, it } from 'vitest';
import { buildCycle } from './cycle';

const texts = (c: ReturnType<typeof buildCycle>) => c.labels.map((l) => l.text);

describe('buildCycle (régua do ciclo da fatura)', () => {
  it('aberta: do fechamento anterior ao vencimento, com hoje, fecha (destaque) e vence', () => {
    const c = buildCycle({
      state: 'OPEN',
      previousClosingDate: '2026-12-03',
      closingDate: '2027-01-03',
      dueDate: '2027-01-10',
      today: '2026-12-05',
    });
    expect(texts(c)).toEqual(['hoje 05/12', 'fecha 03/01', 'vence 10/01']);
    expect(c.todayPct).toBe(5); // 2 de 38 dias
    expect(c.closingPct).toBe(82); // 31 de 38
    expect(c.filledPct).toBe(c.todayPct);
    expect(c.labels.find((l) => l.strong)?.text).toBe('fecha 03/01');
    expect(c.aria).toBe('Ciclo da fatura: hoje 05/12, fecha 03/01, vence 10/01');
  });

  it('futura: o ciclo ainda não abriu, sem hoje e sem nada preenchido', () => {
    const c = buildCycle({
      state: 'OPEN',
      previousClosingDate: '2027-01-03',
      closingDate: '2027-02-03',
      dueDate: '2027-02-10',
      today: '2026-12-05',
    });
    expect(texts(c)).toEqual(['abre 03/01', 'fecha 03/02', 'vence 10/02']);
    expect(c.todayPct).toBeNull();
    expect(c.filledPct).toBe(0);
  });

  it('aberta sem fechamento anterior (1ª fatura de crediário): começa hoje', () => {
    const c = buildCycle({
      state: 'OPEN',
      previousClosingDate: null,
      closingDate: '2026-12-20',
      dueDate: '2026-12-30',
      today: '2026-12-05',
    });
    expect(c.todayPct).toBe(0);
    expect(texts(c)[0]).toBe('hoje 05/12');
  });

  it('fechada: do fechamento ao vencimento, com fechou, hoje e vence (destaque)', () => {
    const c = buildCycle({
      state: 'CLOSED',
      previousClosingDate: '2026-11-03',
      closingDate: '2026-12-03',
      dueDate: '2026-12-10',
      today: '2026-12-05',
    });
    expect(texts(c)).toEqual(['fechou 03/12', 'hoje 05/12', 'vence 10/12']);
    expect(c.closingPct).toBe(0);
    expect(c.todayPct).toBe(29); // 2 de 7
    expect(c.labels.at(-1)?.strong).toBe(true);
  });

  it('vence hoje: um rótulo só, "vence hoje", com a marca de hoje', () => {
    const c = buildCycle({
      state: 'CLOSED',
      previousClosingDate: null,
      closingDate: '2026-12-03',
      dueDate: '2026-12-10',
      today: '2026-12-10',
    });
    expect(texts(c)).toEqual(['fechou 03/12', 'vence hoje']);
    expect(c.labels[1]?.mark).toBe('today');
    expect(c.todayPct).toBe(100);
  });

  it('paga antes do vencimento: vence sem destaque', () => {
    const c = buildCycle({
      state: 'PAID',
      previousClosingDate: null,
      closingDate: '2026-12-03',
      dueDate: '2026-12-10',
      today: '2026-12-05',
    });
    expect(c.labels.some((l) => l.strong)).toBe(false);
  });

  it('atrasada: barra cheia, "venceu" em vermelho; paga depois do vencimento, sem vermelho', () => {
    const late = buildCycle({
      state: 'OVERDUE',
      previousClosingDate: null,
      closingDate: '2026-11-03',
      dueDate: '2026-11-10',
      today: '2026-12-05',
    });
    expect(texts(late)).toEqual(['fechou 03/11', 'venceu 10/11']);
    expect(late.filledPct).toBe(100);
    expect(late.todayPct).toBeNull();
    expect(late.labels[1]).toMatchObject({ late: true, strong: true });

    const paid = buildCycle({
      previousClosingDate: null,
      state: 'PAID',
      closingDate: '2026-11-03',
      dueDate: '2026-11-10',
      today: '2026-12-05',
    });
    expect(paid.labels.some((l) => l.late)).toBe(false);
  });
});
