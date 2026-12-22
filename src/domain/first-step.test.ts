import { describe, expect, it } from 'vitest';
import { firstStepView, type FirstStepFacts } from './first-step';

const NEW: FirstStepFacts = { empty: true, balanceConfirmed: false, hasCard: false, hasRecurring: false };
const view = (facts: Partial<FirstStepFacts>, choice: Parameters<typeof firstStepView>[1] = null) =>
  firstStepView({ ...NEW, ...facts }, choice);

describe('firstStepView (EDU-106)', () => {
  it('Família nova sem nada: só "Vamos começar"', () => {
    expect(view({})).toEqual({ welcome: true, steps: false, balanceNotice: false });
  });

  it('saldo confirmado: Início com "Primeiros passos", sem aviso', () => {
    expect(view({ balanceConfirmed: true })).toEqual({ welcome: false, steps: true, balanceNotice: false });
  });

  it('"Agora não": Início com o bloco e o aviso do saldo', () => {
    expect(view({}, 'later')).toEqual({ welcome: false, steps: true, balanceNotice: true });
  });

  it('"Dispensar" tira o bloco e não traz "Vamos começar" de volta', () => {
    expect(view({ balanceConfirmed: true }, 'dismissed')).toEqual({
      welcome: false,
      steps: false,
      balanceNotice: false,
    });
    expect(view({}, 'dismissed')).toEqual({ welcome: false, steps: false, balanceNotice: true });
  });

  it('o primeiro lançamento tira o bloco; sem saldo confirmado, o aviso fica', () => {
    expect(view({ empty: false, balanceConfirmed: true })).toEqual({
      welcome: false,
      steps: false,
      balanceNotice: false,
    });
    expect(view({ empty: false })).toEqual({ welcome: false, steps: false, balanceNotice: true });
  });

  it('cartão ou fixo cadastrado não muda o que aparece', () => {
    expect(view({ hasCard: true, hasRecurring: true })).toEqual(view({}));
  });
});
