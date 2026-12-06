import { describe, expect, it } from 'vitest';
import { dayLabel } from './day-label';

describe('dayLabel', () => {
  it('escreve o dia por extenso, sem " · "', () => {
    expect(dayLabel('2026-12-04')).toBe('Sexta, 4 de dezembro');
    expect(dayLabel('2026-12-05')).toBe('Sábado, 5 de dezembro');
    expect(dayLabel('2026-12-06')).toBe('Domingo, 6 de dezembro');
    expect(dayLabel('2026-03-02')).toBe('Segunda, 2 de março');
  });

  it('acerta a virada de ano e o 29 de fevereiro', () => {
    expect(dayLabel('2026-12-31')).toBe('Quinta, 31 de dezembro');
    expect(dayLabel('2027-01-01')).toBe('Sexta, 1º de janeiro');
    expect(dayLabel('2028-02-29')).toBe('Terça, 29 de fevereiro');
  });

  it('o dia 1 é ordinal (1º); os outros, cardinais', () => {
    expect(dayLabel('2026-12-01')).toBe('Terça, 1º de dezembro');
    expect(dayLabel('2026-12-10')).toBe('Quinta, 10 de dezembro');
    expect(dayLabel('2026-12-21')).toBe('Segunda, 21 de dezembro');
  });

  it('põe o ano quando pedido', () => {
    expect(dayLabel('2025-11-28', { withYear: true })).toBe('Sexta, 28 de novembro de 2025');
  });

  it('não depende do fuso do processo', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'Pacific/Kiritimati';
    try {
      expect(dayLabel('2026-12-04')).toBe('Sexta, 4 de dezembro');
    } finally {
      process.env.TZ = tz;
    }
  });
});
