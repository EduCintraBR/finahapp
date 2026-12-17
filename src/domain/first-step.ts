/** Primeiro passo da Família nova (EDU-106): o que o Início mostra. Regra pura; a Família 1 nem chega aqui. */

export type FirstStepFacts = {
  /** nenhum lançamento feito por pessoa, na mão ou importado */
  empty: boolean;
  /** o saldo inicial já foi salvo por alguém */
  balanceConfirmed: boolean;
  hasCard: boolean;
  hasRecurring: boolean;
};

/** Escolha que vale só no aparelho: `later` = "Agora não"; `dismissed` = "Dispensar". */
export type FirstStepChoice = 'later' | 'dismissed';

export type FirstStepView = {
  /** a tela "Vamos começar" no lugar do Início */
  welcome: boolean;
  /** o bloco "Primeiros passos" dentro do Início */
  steps: boolean;
  /** "Saldo inicial não informado." sob o saldo, mesmo com lançamentos */
  balanceNotice: boolean;
};

export function firstStepView(facts: FirstStepFacts, choice: FirstStepChoice | null): FirstStepView {
  const welcome = facts.empty && !facts.balanceConfirmed && choice === null;
  return {
    welcome,
    steps: facts.empty && !welcome && choice !== 'dismissed',
    balanceNotice: !facts.balanceConfirmed && !welcome,
  };
}
