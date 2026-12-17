/** Resposta de "Salvar saldo" (EDU-106): erro no campo ou na faixa acima do botão. `null` = nada a mostrar. */
export type FirstBalanceState = { amount?: string; date?: string; form?: string } | null;

export const FIRST_BALANCE_FAILED = 'Não foi possível salvar o saldo. Confira a internet e tente de novo.';
