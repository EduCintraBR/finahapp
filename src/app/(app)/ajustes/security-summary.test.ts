import { describe, expect, it } from 'vitest';
import { securitySummary } from './security-summary';

// 12:00 UTC = 09:00 em São Paulo: o dia não muda com o fuso
const ENABLED = new Date('2026-12-09T12:00:00Z');

describe('securitySummary', () => {
  it('0 códigos: vira aviso, com a data e o pedido de gerar novos', () => {
    expect(securitySummary(0, ENABLED)).toBe(
      'Verificação em duas etapas ativa desde 09/12/2026. Sem códigos de recuperação: se você perder o celular, ' +
        'não consegue entrar. Gere novos agora, enquanto o app autenticador ainda funciona.',
    );
  });

  it('1 código: no singular, sem aviso', () => {
    expect(securitySummary(1, ENABLED)).toBe(
      'Verificação em duas etapas ativa desde 09/12/2026, 1 código de recuperação sobrando.',
    );
  });

  it('vários códigos: no plural, sem aviso', () => {
    expect(securitySummary(8, ENABLED)).toBe(
      'Verificação em duas etapas ativa desde 09/12/2026, 8 códigos de recuperação sobrando.',
    );
  });

  it('sem data de ativação: sai o "desde …"', () => {
    expect(securitySummary(3, null)).toBe(
      'Verificação em duas etapas ativa, 3 códigos de recuperação sobrando.',
    );
    expect(securitySummary(0, undefined)).toMatch(/^Verificação em duas etapas ativa\. Sem códigos/);
  });
});
