/**
 * "Agora não" e "Dispensar" do primeiro passo (EDU-106) valem só neste aparelho: ficam num cookie que o servidor lê
 * para já montar a tela certa. Guarda a Família junto, para a escolha de uma não valer em outra no mesmo aparelho.
 */
import type { FirstStepChoice } from '@/domain/first-step';

export const FIRST_STEP_COOKIE = 'finah-first-step';
/** 1 ano. Gravado pelo servidor: o limite de 7 dias do Safari só vale para o cookie gravado pela página. */
export const FIRST_STEP_MAX_AGE = 31_536_000;

export const isFirstStepChoice = (v: unknown): v is FirstStepChoice => v === 'later' || v === 'dismissed';

export const firstStepCookieValue = (householdId: string, choice: FirstStepChoice) =>
  `${householdId}:${choice}`;

export function readFirstStepChoice(value: string | undefined, householdId: string): FirstStepChoice | null {
  const [family, choice] = (value ?? '').split(':');
  return family === householdId && isFirstStepChoice(choice) ? choice : null;
}
