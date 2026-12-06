import { describe, expect, it } from 'vitest';
import { withDetail } from './split-url';

const ID = '3f6c1a2e-8b1d-4c5e-9f00-1234567890ab';

describe('withDetail (painel do detalhe em /lancamentos)', () => {
  it('abre mantendo mês e filtros', () => {
    expect(withDetail('mes=2026-11&tipo=EXPENSE', ID)).toBe(`?mes=2026-11&tipo=EXPENSE&detalhe=${ID}`);
  });

  it('troca de linha substitui o detalhe, sem repetir o parâmetro', () => {
    expect(withDetail(`mes=2026-11&detalhe=${ID}`, 'outro')).toBe('?mes=2026-11&detalhe=outro');
  });

  it('fechar tira só o detalhe; sem mais nada, fica sem query', () => {
    expect(withDetail(`mes=2026-11&q=luz&detalhe=${ID}`, null)).toBe('?mes=2026-11&q=luz');
    expect(withDetail(`detalhe=${ID}`, null)).toBe('');
  });

  it('aceita o objeto de parâmetros da página', () => {
    expect(withDetail({ status: 'PENDING', detalhe: ID }, null)).toBe('?status=PENDING');
  });
});
