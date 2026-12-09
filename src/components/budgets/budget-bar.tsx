import { Tag } from '@/components/ui/tag';
import type { BudgetLevel } from '@/domain/budgets/budgets';

/** Sem 'use client' de propósito: a barra é do cliente, mas `LEVEL_LABEL` é um objeto lido por Server Components. */
export { BudgetBar } from './budget-bar-view';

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
