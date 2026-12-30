/**
 * Alvo de toque: 44 px é a regra (botão `h-11`). O boundingBox do Chromium volta em float32 e às vezes mede
 * 44 − 2^-16 (43,99998 px) num cartão em y fracionário; a folga de 0,01 px cobre só esse erro. É menor que a unidade de
 * layout (1/64 px), então um alvo de fato menor que 44 px continua reprovando.
 */
import { expect } from '@playwright/test';

export const ALVO_MIN = 44;
export const SUBPIXEL = 0.01;

export function expectAlvo(px: number, rotulo?: string, { soft = false }: { soft?: boolean } = {}) {
  (soft ? expect.soft : expect)(px, rotulo).toBeGreaterThanOrEqual(ALVO_MIN - SUBPIXEL);
}
