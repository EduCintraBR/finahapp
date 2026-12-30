import { describe, expect, it } from 'vitest';
import { readFirstStepChoice } from './first-step-cookie';

const FAMILY = '11111111-1111-4111-8111-111111111111';

describe('escolha do primeiro passo no aparelho (EDU-106)', () => {
  it.each(['later', 'dismissed'] as const)('%s vale como escolha', (choice) => {
    expect(readFirstStepChoice(choice)).toBe(choice);
  });

  it.each([undefined, '', 'outra', `${FAMILY}:later`, `${FAMILY}:dismissed`, `${FAMILY}:`])(
    '%s não é escolha (o formato antigo, com a Família, é ignorado)',
    (value) => {
      expect(readFirstStepChoice(value)).toBeNull();
    },
  );
});
