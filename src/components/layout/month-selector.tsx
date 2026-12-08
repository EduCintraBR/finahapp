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
 * Fora do mês atual, a volta fica à vista (sem amarelo): abaixo de 768px o mês vira um link de 2 linhas nos 44px
 * ("Nov 2026" e, embaixo, "voltar para dez."); a partir de 768px, um botão quieto ao lado da seta. A troca
 * de mês é anunciada por um `role="status"` invisível, não pelo link. Abaixo de 768px o mês vai abreviado, para as setas
 * caberem com 44px ao lado do perfil e do olho; o leitor de tela sempre ouve o nome por extenso.
 */
export function MonthSelector({ currentMonth, className }: { currentMonth: ISODate; className?: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = parseMonthParam(params.get(MONTH_PARAM)) ?? currentMonth;
  // formulários, detalhes e configurações não dependem do mês: o seletor só confundiria
  if (!isMonthRoute(pathname)) return null;

  const hrefFor = (month: ISODate) => {
    const next = new URLSearchParams(params.toString());
    next.delete('detalhe'); // D-UI-8: o lançamento aberto ao lado é de outro mês
    if (month === currentMonth) next.delete(MONTH_PARAM);
    else next.set(MONTH_PARAM, toMonthParam(month));
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };

  const isCurrent = selected === currentMonth;
  const label = formatMonthLabel(selected);
  const currentName = formatMonthLabel(currentMonth).split(' ')[0]!;
  const back = `Voltar para ${currentName}`;
  const monthText = <span className="inline-block first-letter:uppercase">{label}</span>;
  const shortText = (
    <span className="inline-block first-letter:uppercase">{`${label.slice(0, 3)} ${label.slice(-4)}`}</span>
  );

  return (
    <div className={cn('flex flex-none items-center', className)}>
      <Button asChild variant="ghost" size="icon" aria-label="Mês anterior" aria-keyshortcuts="[">
        <Link href={hrefFor(addMonths(selected, -1))} scroll={false} data-shortcut="month-prev">
          <ChevronLeft className="size-5" />
        </Link>
      </Button>
      {isCurrent ? (
        <span className="flex min-h-11 items-center px-1 text-base font-semibold whitespace-nowrap">
          <span aria-hidden className="md:hidden">
            {shortText}
          </span>
          <span className="max-md:sr-only">{monthText}</span>
        </span>
      ) : (
        <>
          <Link
            href={hrefFor(currentMonth)}
            scroll={false}
            aria-label={`${label.charAt(0).toUpperCase()}${label.slice(1)}. ${back}`}
            className="flex min-h-11 flex-col items-center justify-center rounded-md px-1 leading-tight whitespace-nowrap focus-visible:outline-offset-[-2px] md:hidden"
          >
            <span className="text-base font-semibold">{shortText}</span>
            <span className="text-xs text-muted-foreground underline underline-offset-2">
              voltar para {currentName.slice(0, 3)}.
            </span>
          </Link>
          <span className="hidden min-h-11 items-center px-1 text-base font-semibold whitespace-nowrap md:flex">
            {monthText}
          </span>
        </>
      )}
      <Button asChild variant="ghost" size="icon" aria-label="Próximo mês" aria-keyshortcuts="]">
        <Link href={hrefFor(addMonths(selected, 1))} scroll={false} data-shortcut="month-next">
          <ChevronRight className="size-5" />
        </Link>
      </Button>
      {!isCurrent && (
        <Button asChild variant="ghost" size="sm" className="ml-1 hidden md:inline-flex">
          <Link href={hrefFor(currentMonth)} scroll={false}>
            {back}
          </Link>
        </Button>
      )}
      <span role="status" className="sr-only">
        {label}
      </span>
    </div>
  );
}
