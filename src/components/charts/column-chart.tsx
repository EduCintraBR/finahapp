'use client';

import { useId, useState } from 'react';
import { Amount } from '@/components/money/amount';
import { HiddenChart } from '@/components/money/hidden-chart';
import { useMoney } from '@/components/money/hide-values';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type ColumnBar = {
  key: string;
  /** rótulo curto sob a coluna, ex.: "dez/26" */
  label: string;
  /** rótulo por extenso para a tabela, ex.: "dezembro de 2026" */
  longLabel: string;
  cents: number;
  selected?: boolean;
  /** mês futuro: previsto, só contorno tracejado */
  future?: boolean;
};

/**
 * Colunas por mês (DESIGN.md, painel "Gastos do mês"): base no zero; rótulo e valor curto sob cada coluna (nunca sobre
 * a média); escolhida em tinta, as outras no tom mudo, futuro em contorno tracejado; média em fio contínuo de tinta
 * com 1px de folga na cor da folha. O desenho é `aria-hidden`; a mesma informação vai numa `<table>` (sempre para
 * leitor de tela, e visível com "Ver em tabela"). As alturas são só estilo. Com os valores ocultos, fica só o título:
 * a forma das colunas também conta se o gasto subiu ou desceu.
 */
export function ColumnChart({
  bars,
  averageCents,
  caption,
  className,
}: {
  bars: ColumnBar[];
  averageCents?: number;
  /** título da tabela, ex.: "Saídas por mês" */
  caption: string;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();
  const { hidden, compact } = useMoney();
  const top = Math.max(0, averageCents ?? 0, ...bars.map((b) => b.cents));
  const h = (cents: number) => (top > 0 ? (Math.max(cents, 0) / top) * 100 : 0);
  return (
    <figure data-slot="column-chart" className={cn('relative flex flex-col gap-3', className)}>
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium">{caption}</span>
        {averageCents !== undefined && (
          <span className="text-meta text-muted-foreground tabular-nums">
            média <Amount cents={averageCents} />
          </span>
        )}
      </figcaption>
      {hidden ? (
        <HiddenChart className="h-53" />
      ) : (
        <>
          <div aria-hidden className="flex flex-col gap-1.5">
            <div className="relative flex h-32 items-end gap-2">
              {bars.map((b) => (
                <div key={b.key} className="flex h-full flex-1 items-end">
                  <div
                    className={cn(
                      'w-full',
                      b.future
                        ? 'border border-dashed border-foreground'
                        : b.selected
                          ? 'bg-foreground'
                          : 'bg-input',
                    )}
                    style={{ height: `${h(b.cents)}%` }}
                  />
                </div>
              ))}
              {averageCents !== undefined && top > 0 && (
                <div
                  className="pointer-events-none absolute inset-x-0 h-px bg-foreground shadow-[0_0_0_1px_var(--card)]"
                  style={{ bottom: `${h(averageCents)}%` }}
                />
              )}
            </div>
            <div className="flex gap-2">
              {bars.map((b) => (
                <div
                  key={b.key}
                  className="flex min-w-0 flex-1 flex-col items-center text-center leading-tight"
                >
                  <span
                    className={cn(
                      'text-xs',
                      b.selected ? 'font-semibold text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {b.label}
                  </span>
                  <span
                    className={cn(
                      'text-xs tabular-nums',
                      b.selected ? 'font-semibold text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {compact(b.cents)}
                  </span>
                </div>
              ))}
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-fit"
            aria-expanded={showTable}
            aria-controls={tableId}
            onClick={() => setShowTable((v) => !v)}
          >
            {showTable ? 'Ocultar tabela' : 'Ver em tabela'}
          </Button>
          <table id={tableId} className={showTable ? 'w-full text-sm' : 'sr-only'}>
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="py-2 font-normal">
                  Mês
                </th>
                <th scope="col" className="py-2 text-right font-normal">
                  Valor
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {bars.map((b) => (
                <tr key={b.key}>
                  <th scope="row" className="py-2 text-left font-normal">
                    {b.longLabel}
                    {b.selected && <span className="text-muted-foreground"> (mês escolhido)</span>}
                    {b.future && <span className="text-muted-foreground"> (previsto)</span>}
                  </th>
                  <td className="py-2 text-right tabular-nums">
                    <Amount cents={b.cents} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </figure>
  );
}
