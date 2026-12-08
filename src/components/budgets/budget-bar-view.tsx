'use client';

import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';
import type { BudgetLevel } from '@/domain/budgets/budgets';
import { cn } from '@/lib/utils';

/**
 * Barra do orçamento Concreto (D79, DESIGN.md §8): barra quadrada de 10px com borda `border-input` (≥ 3:1), gasto
 * cheio em tinta (ou `bg-destructive` quando passa do limite), centavos visíveis e o que falta/passou em texto.
 * Mantém `role="progressbar"` com `aria-valuetext` completo.
 * Com os valores ocultos, a barra, o % e a cor dela ficam; saem os reais e o vermelho do texto.
 */
export function BudgetBar({
  spentCents,
  limitCents,
  level,
  percent,
  remainingCents,
}: {
  spentCents: number;
  limitCents: number;
  level: BudgetLevel;
  percent: number;
  remainingCents: number;
}) {
  const { hidden, brl } = useMoney();
  const over = level === 'over';
  return (
    <div className="space-y-1.5">
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(percent, 100)}
        aria-valuetext={
          hidden
            ? `${percent}% do orçamento`
            : `${percent}% do orçamento: ${brl(spentCents)} de ${brl(limitCents)}`
        }
        className="relative h-2.5 w-full border border-input"
      >
        <div
          className={cn('absolute inset-y-0 left-0', over ? 'bg-destructive' : 'bg-foreground')}
          style={{ width: `${Math.min(Math.max(percent, 0), 100)}%` }}
        />
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-meta text-muted-foreground">
        <span>
          <Amount cents={spentCents} className="font-medium text-foreground" /> de{' '}
          <Amount cents={limitCents} />, {percent}%
        </span>
        <span className={cn(over && 'font-medium', over && !hidden && 'text-destructive')}>
          {remainingCents >= 0 ? (
            <>
              Falta <Amount cents={remainingCents} />
            </>
          ) : (
            <>
              Passou <Amount cents={-remainingCents} />
            </>
          )}
        </span>
      </div>
    </div>
  );
}
