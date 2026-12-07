import { formatBRL, type Cents } from '@/domain/money';
import { cn } from '@/lib/utils';

/**
 * Valor em BRL (DESIGN.md §4, semântica do dinheiro). `direction` põe o sinal: entrada (+, verde) ou saída (−, tinta;
 * o vermelho é só de atraso e negativo). `pending` é só visual: previsto/pendente em tinta 2 com sublinhado tracejado,
 * sempre com o sinal. `balance` marca um saldo: negativo fica em perigo. Nenhuma conta muda aqui.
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
  pending?: boolean;
  balance?: boolean;
  className?: string;
  'data-testid'?: string;
}) {
  const text = formatBRL(cents);
  return (
    <span
      data-testid={testId}
      data-pending={pending || undefined}
      className={cn(
        'whitespace-nowrap tabular-nums',
        direction === 'in' && 'text-income',
        direction === 'out' && 'text-foreground',
        pending &&
          'text-muted-foreground underline decoration-current decoration-dashed decoration-1 underline-offset-[0.3em]',
        balance && cents < 0 && 'text-destructive',
        className,
      )}
    >
      {direction === 'in' ? '+ ' : direction === 'out' ? '− ' : ''}
      {text}
    </span>
  );
}

const INFLOW = new Set(['INCOME', 'TRANSFER_IN', 'ADJUSTMENT_IN']);
export const directionOf = (kind: string): 'in' | 'out' => (INFLOW.has(kind) ? 'in' : 'out');
