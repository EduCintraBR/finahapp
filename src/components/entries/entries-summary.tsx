'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Amount } from '@/components/money/amount';
import { Figure, FigureGrid } from '@/components/ui/figure';
import type { CashSummary } from '@/db/queries/reports';
import { cn } from '@/lib/utils';

/**
 * Resumo compacto de Lançamentos (UX-5, U4): "Saídas do mês" fica sempre à vista; no celular (< 768px) os quatro
 * números do mês ficam recolhidos atrás de "Ver resumo do mês" para a lista entrar na 1ª dobra; a partir do iPad
 * retrato (md), a grade aparece aberta sem precisar tocar. Uma única `FigureGrid` no DOM (sem duplicar `kpi-*`).
 */
export function EntriesSummary({ summary, suffix = '' }: { summary: CashSummary; suffix?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Resumo do mês" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b pb-3">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">Saídas do mês</p>
          <p className="text-meta text-muted-foreground">já saiu e a pagar, com atrasados</p>
        </div>
        <div data-testid="kpi-saidas" className="text-right">
          <Amount
            cents={summary.outTotalCents}
            direction={summary.outTotalCents > 0 ? 'out' : undefined}
            className="text-figure-m font-semibold tracking-[-0.01em] [font-stretch:105%]"
          />
        </div>
      </div>

      <button
        type="button"
        aria-expanded={open}
        aria-controls="lancamentos-resumo-grid"
        onClick={() => setOpen((v) => !v)}
        className="-my-1 inline-flex min-h-11 items-center gap-1.5 rounded-md px-1 text-sm font-semibold text-muted-foreground transition-[color,background-color] duration-120 ease-concreto hover:bg-accent hover:text-foreground md:hidden"
      >
        {open ? 'Ocultar resumo do mês' : 'Ver resumo do mês'}
        <ChevronDown
          aria-hidden
          className={cn(
            'size-4 transition-[transform] duration-120 ease-concreto motion-reduce:transition-none',
            open && 'rotate-180',
          )}
        />
      </button>

      <div id="lancamentos-resumo-grid" className={cn(!open && 'hidden md:block')}>
        <FigureGrid>
          <Figure label="Entrou" href={`/resumo/entrou${suffix}`} data-testid="kpi-entrou">
            <Amount
              cents={summary.incomeReceivedCents}
              direction={summary.incomeReceivedCents > 0 ? 'in' : undefined}
            />
          </Figure>
          <Figure label="Saiu" href={`/resumo/saiu${suffix}`} data-testid="kpi-saiu">
            <Amount cents={summary.outPaidCents} direction={summary.outPaidCents > 0 ? 'out' : undefined} />
          </Figure>
          <Figure label="A receber" href={`/resumo/a-receber${suffix}`} data-testid="kpi-a-receber">
            <Amount
              cents={summary.incomePendingCents}
              direction={summary.incomePendingCents > 0 ? 'in' : undefined}
              pending={summary.incomePendingCents > 0}
            />
          </Figure>
          <Figure label="A pagar" href={`/resumo/a-pagar${suffix}`} data-testid="kpi-a-pagar">
            <Amount
              cents={summary.outPendingCents}
              direction={summary.outPendingCents > 0 ? 'out' : undefined}
              pending={summary.outPendingCents > 0}
            />
          </Figure>
        </FigureGrid>
      </div>
    </section>
  );
}
