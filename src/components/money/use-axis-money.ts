'use client';

import type { Cents } from '@/domain/money';
import { MASK } from '@/lib/hide-values';
import { useMoney } from './hide-values';

const compact = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** Rótulo do eixo em reais compactos ("R$ 1,2 mil"); os valores exatos ficam na dica e na tabela. */
export function useAxisMoney(): (cents: Cents) => string {
  const { hidden } = useMoney();
  return (cents) => (hidden ? MASK : compact.format(Math.trunc(cents / 100)));
}
