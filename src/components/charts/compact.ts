import type { Cents } from '@/domain/money';

const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });

/**
 * Valor curto para rótulo de gráfico ("4,4 mil", "1,2 mi"), em reais inteiros (os centavos são cortados, não
 * arredondados). Só apresentação: o valor exato fica sempre ao lado, na tabela ou no `<Amount>`.
 */
export function compactBRL(cents: Cents): string {
  return compact.format(Math.trunc(cents / 100));
}
