import { describe, expect, it } from 'vitest';
import { buildRuler } from './ruler';

describe('buildRuler', () => {
  it('um quadrado por dia do mês: passado, hoje e futuro', () => {
    const r = buildRuler('2026-12-01', '2026-12-05', []);
    expect(r.days).toHaveLength(31);
    expect(r.days.slice(0, 5).map((d) => d.state)).toEqual(['past', 'past', 'past', 'past', 'today']);
    expect(r.days[5]!.state).toBe('future');
    expect(r.days.at(-1)).toMatchObject({ date: '2026-12-31', day: 31 });
    expect(buildRuler('2028-02-01', '2028-02-10', []).days).toHaveLength(29);
  });

  it('sem "hoje" em mês passado ou futuro', () => {
    expect(buildRuler('2026-11-01', '2026-12-05', []).days.every((d) => d.state === 'past')).toBe(true);
    expect(buildRuler('2027-01-01', '2026-12-05', []).days.every((d) => d.state === 'future')).toBe(true);
  });

  it('marca a pagar, a receber e atrasada, com as contagens da legenda', () => {
    const r = buildRuler('2026-12-01', '2026-12-05', [
      { dueDate: '2026-12-03', income: false }, // atrasada
      { dueDate: '2026-12-05', income: false }, // vence hoje: a pagar
      { dueDate: '2026-12-10', income: false },
      { dueDate: '2026-12-20', income: true },
      { dueDate: null, income: false }, // sem vencimento: fora da régua
    ]);
    expect(r.counts).toEqual({ late: 1, lateReceive: 0, pay: 2, receive: 1 });
    expect(r.days.filter((d) => d.mark).map((d) => [d.day, d.mark])).toEqual([
      [3, 'late'],
      [5, 'pay'],
      [10, 'pay'],
      [20, 'receive'],
    ]);
  });

  it('no mesmo dia, atrasada vence a pagar, que vence a receber', () => {
    const r = buildRuler('2026-12-01', '2026-12-20', [
      { dueDate: '2026-12-08', income: true },
      { dueDate: '2026-12-08', income: false },
      { dueDate: '2026-12-25', income: true },
      { dueDate: '2026-12-25', income: false },
    ]);
    expect(r.days[7]!.mark).toBe('late');
    expect(r.days[24]!.mark).toBe('pay');
  });

  it('receita atrasada tem marca própria; no mesmo dia a conta atrasada prevalece', () => {
    const r = buildRuler('2026-12-01', '2026-12-10', [
      { dueDate: '2026-12-02', income: true }, // a receber atrasado
      { dueDate: '2026-12-04', income: true },
      { dueDate: '2026-12-04', income: false }, // atrasada vence a receita atrasada
      { dueDate: '2026-12-06', income: true },
      { dueDate: '2026-12-06', income: false }, // atrasada
    ]);
    expect(r.days[1]!.mark).toBe('lateReceive');
    expect(r.days[3]!.mark).toBe('late');
    expect(r.counts).toEqual({ late: 2, lateReceive: 3, pay: 0, receive: 0 });
  });

  it('atrasados de meses anteriores ficam no marcador antes do dia 1 com a mesma prioridade dos dias', () => {
    expect(buildRuler('2026-12-01', '2026-12-05', []).earlierMark).toBeNull();

    const onlyIncome = buildRuler('2026-12-01', '2026-12-05', [{ dueDate: '2026-11-28', income: true }]);
    expect(onlyIncome.earlierLate).toBe(1);
    expect(onlyIncome.earlierMark).toBe('lateReceive');
    expect(onlyIncome.counts).toEqual({ late: 0, lateReceive: 1, pay: 0, receive: 0 });
    expect(onlyIncome.days.some((d) => d.mark)).toBe(false);

    const onlyExpense = buildRuler('2026-12-01', '2026-12-05', [{ dueDate: '2026-11-28', income: false }]);
    expect(onlyExpense.earlierLate).toBe(1);
    expect(onlyExpense.earlierMark).toBe('late');

    // misto nas duas ordens (false → true e true → false): conta atrasada sempre prevalece
    const expThenInc = buildRuler('2026-12-01', '2026-12-05', [
      { dueDate: '2026-11-28', income: false },
      { dueDate: '2026-10-10', income: true },
    ]);
    expect(expThenInc.earlierLate).toBe(2);
    expect(expThenInc.earlierMark).toBe('late');
    expect(expThenInc.counts.late).toBe(1);
    expect(expThenInc.counts.lateReceive).toBe(1);

    const incThenExp = buildRuler('2026-12-01', '2026-12-05', [
      { dueDate: '2026-10-10', income: true },
      { dueDate: '2026-11-28', income: false },
    ]);
    expect(incThenExp.earlierLate).toBe(2);
    expect(incThenExp.earlierMark).toBe('late');
  });
});
