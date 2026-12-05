'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { addMonths, formatMonthLabel, parseMonthParam, toMonthParam, type ISODate } from '@/domain/dates';
import { cn } from '@/lib/utils';
import { MONTH_PARAM } from './month-link';
import { isMonthRoute } from './nav-items';

/**
 * Seletor de mês (?mes=AAAA-MM) das telas que dependem do mês (isMonthRoute). Sem parâmetro = mês atual. Setas de
 * 44×44 que não encolhem; os atalhos `[` e `]` (keyboard-shortcuts.tsx) clicam nelas pelo `data-shortcut`.
 * `currentMonth` vem do servidor (today() em America/Sao_Paulo), nunca do relógio do aparelho.
 */
export function MonthSelector({ currentMonth, className }: { currentMonth: ISODate; className?: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = parseMonthParam(params.get(MONTH_PARAM)) ?? currentMonth;
  // formulários, detalhes e configurações não dependem do mês: o seletor só confundiria
  if (!isMonthRoute(pathname)) return null;

  const hrefFor = (month: ISODate) => {
    const next = new URLSearchParams(params.toString());
    if (month === currentMonth) next.delete(MONTH_PARAM);
    else next.set(MONTH_PARAM, toMonthParam(month));
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };

  const isCurrent = selected === currentMonth;

  return (
    <div className={cn('flex flex-none items-center', className)}>
      <Button asChild variant="ghost" size="icon" aria-label="Mês anterior" aria-keyshortcuts="[">
        <Link href={hrefFor(addMonths(selected, -1))} scroll={false} data-shortcut="month-prev">
          <ChevronLeft className="size-5" />
        </Link>
      </Button>
      <Link
        href={hrefFor(currentMonth)}
        scroll={false}
        title={isCurrent ? undefined : 'Voltar para o mês atual'}
        className="flex min-h-11 items-center rounded-md px-1 text-base font-semibold whitespace-nowrap"
        aria-live="polite"
      >
        <span className="inline-block first-letter:uppercase">{formatMonthLabel(selected)}</span>
      </Link>
      <Button asChild variant="ghost" size="icon" aria-label="Próximo mês" aria-keyshortcuts="]">
        <Link href={hrefFor(addMonths(selected, 1))} scroll={false} data-shortcut="month-next">
          <ChevronRight className="size-5" />
        </Link>
      </Button>
    </div>
  );
}
