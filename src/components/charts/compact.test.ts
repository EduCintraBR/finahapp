import { describe, expect, it } from 'vitest';
import { compactBRL } from './compact';

const norm = (s: string) => s.replace(/\s/g, ' ');

describe('compactBRL', () => {
  it('abrevia milhares e milhões com uma casa', () => {
    expect(norm(compactBRL(436_783))).toBe('4,4 mil');
    expect(norm(compactBRL(1_000_000))).toBe('10 mil');
    expect(norm(compactBRL(123_456_789))).toBe('1,2 mi');
  });

  it('abaixo de mil mostra o valor inteiro, sem centavos', () => {
    expect(compactBRL(98_76)).toBe('98');
    expect(compactBRL(99_99)).toBe('99');
    expect(compactBRL(0)).toBe('0');
  });

  it('negativo mantém o sinal', () => {
    expect(norm(compactBRL(-250_000))).toBe('-2,5 mil');
  });
});
