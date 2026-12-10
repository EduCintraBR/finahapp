'use client';

import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { HiddenChart } from '@/components/money/hidden-chart';
import { useMoney } from '@/components/money/hide-values';
import { useAxisMoney } from '@/components/money/use-axis-money';
import type { BudgetLevel } from '@/domain/budgets/budgets';

export type BudgetChartPoint = {
  month: string;
  label: string;
  spentCents: number;
  limitCents: number | null;
  level: BudgetLevel | null;
  selected: boolean;
};

/** Eixo X só com o mês ("nov"), e o ano no janeiro ("jan/27"): os 6 rótulos cabem em 375px; o ano completo fica na
 * tabela e na dica. */
const monthTick = (label: string) => (label.startsWith('jan') ? label : label.slice(0, 3));

/** Concreto: gasto em tinta/mudo, estouro em perigo (`--destructive`), sem amarelo em barra. */
const barFill = (d: BudgetChartPoint) =>
  d.level === 'over' ? 'var(--destructive)' : d.selected ? 'var(--foreground)' : 'var(--muted-foreground)';

const LEVEL_TEXT: Record<BudgetLevel, string> = {
  ok: 'no controle',
  warning: 'perto do limite',
  over: 'passou',
};

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

function ChartTooltip({ active, payload }: TooltipContentProps<ValueType, NameType>) {
  const { brl } = useMoney();
  const p = active ? (payload?.[0]?.payload as BudgetChartPoint | undefined) : undefined;
  if (!p) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-meta text-popover-foreground shadow-overlay">
      <div className="mb-1 font-medium">{cap(p.label)}</div>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">Gasto</span>
        <span className="font-medium tabular-nums">{brl(p.spentCents)}</span>
      </div>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">Orçamento</span>
        <span className="tabular-nums">{p.limitCents === null ? 'Sem limite' : brl(p.limitCents)}</span>
      </div>
      {p.level && <div className="mt-1 text-muted-foreground">{LEVEL_TEXT[p.level]}</div>}
    </div>
  );
}

/**
 * Gasto (barras em tinta, estouro em perigo) × orçamento de cada mês (linha tracejada), nos últimos 6 meses.
 * O mês escolhido fica em tinta cheia; os valores exatos ficam no tooltip e na tabela acessível.
 */
export function BudgetChart({ data, title }: { data: BudgetChartPoint[]; title: string }) {
  const { hidden, brl } = useMoney();
  const axisLabel = useAxisMoney();
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-muted-foreground" aria-hidden>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 bg-foreground" /> Gasto
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 bg-destructive" /> Passou
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-4 border-t-2 border-dashed border-foreground" /> Orçamento
        </span>
      </div>
      {hidden ? (
        <HiddenChart className="h-48 md:h-60" />
      ) : (
        <>
          <div className="h-48 w-full md:h-60" role="img" aria-label={title}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="label"
                  tickFormatter={monthTick}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                  interval={0}
                />
                <YAxis
                  tickFormatter={axisLabel}
                  tickLine={false}
                  axisLine={false}
                  width="auto"
                  tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                />
                <Tooltip content={ChartTooltip} cursor={{ fill: 'var(--muted)', opacity: 0.4 }} />
                <Bar dataKey="spentCents" name="Gasto" radius={[2, 2, 0, 0]} isAnimationActive={false}>
                  {data.map((d) => (
                    <Cell key={d.month} fill={barFill(d)} />
                  ))}
                </Bar>
                <Line
                  dataKey="limitCents"
                  name="Orçamento"
                  type="linear"
                  stroke="var(--foreground)"
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  connectNulls={false}
                  dot={{ r: 3, fill: 'var(--foreground)', strokeWidth: 0 }}
                  activeDot={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <details className="text-sm">
            <summary className="inline-flex min-h-11 cursor-pointer items-center text-meta font-semibold text-muted-foreground underline decoration-rule-strong underline-offset-4">
              Ver em tabela
            </summary>
            <table className="mt-2 w-full text-meta tabular-nums">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1.5 text-left font-medium">Mês</th>
                  <th className="py-1.5 text-right font-medium">Gasto</th>
                  <th className="py-1.5 text-right font-medium">Orçamento</th>
                </tr>
              </thead>
              <tbody>
                {data.map((d) => (
                  <tr key={d.month} className="border-t">
                    <td className="py-1.5">{cap(d.label)}</td>
                    <td className="py-1.5 text-right">{brl(d.spentCents)}</td>
                    <td className="py-1.5 text-right">
                      {d.limitCents === null ? 'Sem limite' : brl(d.limitCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </div>
  );
}
