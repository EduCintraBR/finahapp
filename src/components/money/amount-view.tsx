'use client';

import { formatBRL, type Cents } from '@/domain/money';
import { MASK, MASK_LABEL } from '@/lib/hide-values';
import { cn } from '@/lib/utils';
import { useMoney } from './hide-values';

/** Cor que pode depender do valor: oculto, a máscara herda a do texto ao redor. Tamanho, peso e tinta 2 ficam. */
const isValueColor = (c: string) => /(?:^|:)!?text-(?:income|expense|destructive|foreground)\b/.test(c);

/**
 * Valor em BRL (DESIGN.md §4, semântica do dinheiro). `direction` põe o sinal: entrada (+, verde) ou saída (−, tinta;
 * o vermelho é só de atraso e negativo). `pending` é só visual: previsto/pendente em tinta 2 com sublinhado tracejado,
 * sempre com o sinal. `balance` marca um saldo: negativo fica em perigo. Nenhuma conta muda aqui.
 * Com os valores ocultos, sai sempre a mesma máscara: sem sinal, cor de valor nem tracejado. O previsto só guarda a tinta 2.
 * `pending="positive"` é para totais: visível, só marca acima de zero; oculto, marca sempre, para a cor não entregar o zero.
 */
export function Amount({
  cents,
  direction,
  pending = false,
  balance = false,
  className,
  'data-testid': testId,
}: {
  cents: Cents;
  direction?: 'in' | 'out';
  pending?: boolean | 'positive';
  balance?: boolean;
  className?: string;
  'data-testid'?: string;
}) {
  const { hidden } = useMoney();
  if (hidden) {
    const neutral = className?.split(/\s+/).filter((c) => !isValueColor(c));
    return (
      <span
        data-testid={testId}
        className={cn(
          'whitespace-nowrap tabular-nums select-none',
          pending && 'text-muted-foreground',
          neutral,
        )}
      >
        <span aria-hidden="true">{MASK}</span>
        <span className="sr-only">{MASK_LABEL}</span>
      </span>
    );
  }
  const marked = pending === 'positive' ? cents > 0 : pending;
  return (
    <span
      data-testid={testId}
      data-pending={marked || undefined}
      className={cn(
        'whitespace-nowrap tabular-nums',
        direction === 'in' && 'text-income',
        direction === 'out' && 'text-foreground',
        marked &&
          'text-muted-foreground underline decoration-current decoration-dashed decoration-1 underline-offset-[0.3em]',
        balance && cents < 0 && 'text-destructive',
        className,
      )}
    >
      {direction === 'in' ? '+ ' : direction === 'out' ? '− ' : ''}
      {formatBRL(cents)}
    </span>
  );
}
