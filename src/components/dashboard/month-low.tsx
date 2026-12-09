'use client';

import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';
import { useAxisMoney } from '@/components/money/use-axis-money';
import { formatDateBR, type ISODate } from '@/domain/dates';
import type { Cents } from '@/domain/money';
import { cn } from '@/lib/utils';

/** Menor saldo na faixa dos meses, em valor curto (o exato está no card do mês). Oculto, fica a data, sem vermelho. */
export function MonthLow({ cents, date }: { cents: Cents; date: ISODate }) {
  const { hidden } = useMoney();
  const short = useAxisMoney();
  return (
    <span className={cn('block text-xs text-muted-foreground', !hidden && cents < 0 && 'text-destructive')}>
      menor em {formatDateBR(date).slice(0, 5)}: {hidden ? <Amount cents={cents} /> : short(cents)}
    </span>
  );
}
