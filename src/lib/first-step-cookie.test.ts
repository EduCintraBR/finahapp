import { describe, expect, it } from 'vitest';
import { firstStepCookieValue, readFirstStepChoice } from './first-step-cookie';

const FAMILY = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('escolha do primeiro passo no aparelho (EDU-106)', () => {
  it.each(['later', 'dismissed'] as const)('%s vale só para a Família que escolheu', (choice) => {
    const value = firstStepCookieValue(FAMILY, choice);
    expect(readFirstStepChoice(value, FAMILY)).toBe(choice);
    expect(readFirstStepChoice(value, OTHER)).toBeNull();
  });

  it.each([undefined, '', 'later', `${FAMILY}:`, `${FAMILY}:outra`])('%s não é escolha', (value) => {
    expect(readFirstStepChoice(value, FAMILY)).toBeNull();
  });
});
