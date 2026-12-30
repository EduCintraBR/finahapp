/**
 * "Agora não" e "Dispensar" do primeiro passo (EDU-106) valem só neste aparelho: ficam num cookie que o servidor lê
 * para já montar a tela certa. Guarda só a escolha, sem nada da Família; sair da conta apaga o cookie
 * (`signOutAndForget`), então ele não passa de uma Família para outra.
 */
import type { FirstStepChoice } from '@/domain/first-step';

export const FIRST_STEP_COOKIE = 'finah-first-step';
/** 30 dias, como a sessão. Gravado pelo servidor: o limite de 7 dias do Safari só vale para o cookie gravado pela página. */
export const FIRST_STEP_MAX_AGE = 2_592_000;

export const isFirstStepChoice = (v: unknown): v is FirstStepChoice => v === 'later' || v === 'dismissed';

/** O formato antigo (`<Família>:<escolha>`) não vale: os primeiros passos voltam a aparecer. */
export const readFirstStepChoice = (value: string | undefined): FirstStepChoice | null =>
  isFirstStepChoice(value) ? value : null;
