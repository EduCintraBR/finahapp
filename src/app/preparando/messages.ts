export type Clickable = 'tentar' | 'guardei' | 'novos-codigos';
// failed: o pedido não chegou ou a resposta não serve. limitado: 429, com a espera em segundos.
export type ActionError = 'failed' | { limitado: number };
// released: a espera do 429 acabou e o leitor de tela é avisado.
export type ActionStatus = 'pending' | 'released' | ActionError;

const FAILED: Record<Clickable, string> = {
  tentar: 'Não foi possível enviar o pedido agora. Confira a internet e tente de novo.',
  guardei: 'Não foi possível confirmar agora. Confira a internet e tente de novo.',
  'novos-codigos': 'Não foi possível gerar os códigos agora. Confira a internet e tente de novo.',
};

export const TOO_MANY = 'Muitas tentativas. Tente de novo em instantes.';
export const RELEASED = 'Você já pode tentar de novo.';
// "Guardei" recusado: outra aba ou aparelho gerou códigos novos depois dos que estavam na tela.
export const REPLACED = 'Foram gerados códigos novos em outra tela, e os que estavam aqui deixaram de valer.';

export function isActionError(status: ActionStatus | undefined): status is ActionError {
  return status === 'failed' || typeof status === 'object';
}

export function actionMessage(action: Clickable, error: ActionError) {
  if (error === 'failed') return FAILED[action];
  // Espera longa só existe para códigos novos: "em instantes" seria falso para vários minutos.
  if (action === 'novos-codigos' && error.limitado > 60)
    return `Você pediu códigos novos várias vezes em pouco tempo. Tente de novo em cerca de ${Math.ceil(error.limitado / 60)} minutos.`;
  return TOO_MANY;
}
