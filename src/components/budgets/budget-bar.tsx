import { Amount } from '@/components/money/amount';
import { Tag } from '@/components/ui/tag';
import type { BudgetLevel } from '@/domain/budgets/budgets';
import { formatBRL } from '@/domain/money';
import { cn } from '@/lib/utils';

export const LEVEL_LABEL: Record<BudgetLevel, string> = {
  ok: 'No controle',
  warning: 'Perto do limite',
  over: 'Passou',
};

/** Tag de situação Concreto (DESIGN.md §8): "Perto do limite" só com fio (sem amarelo); "Passou" em perigo. */
export function LevelBadge({ level, className }: { level: BudgetLevel; className?: string }) {
  return (
    <Tag tone={level === 'over' ? 'late' : level === 'warning' ? 'neutral' : 'paid'} className={className}>
      {LEVEL_LABEL[level]}
    </Tag>
  );
}

/**
 * Barra do orçamento Concreto (D79, DESIGN.md §8): barra quadrada de 10px com borda `border-input` (≥ 3:1), gasto
 * cheio em tinta (ou `bg-destructive` quando passa do limite), centavos visíveis e o que falta/passou em texto.
 * Mantém `role="progressbar"` com `aria-valuetext` completo.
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
  size?: 'sm' | 'md';
}) {
  const over = level === 'over';
  return (
    <div className="space-y-1.5">
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(percent, 100)}
        aria-valuetext={`${percent}% do orçamento: ${formatBRL(spentCents)} de ${formatBRL(limitCents)}`}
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
        <span className={cn(over && 'font-medium text-destructive')}>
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
