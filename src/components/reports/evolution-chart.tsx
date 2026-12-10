'use client';

import { ChevronRight } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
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

/** null = mês antes do primeiro lançamento (sem dado, não é zero): a linha só começa onde há histórico. */
export type EvolutionPoint = {
  month: string;
  label: string;
  monthlyCents: number | null;
  grossCents: number | null;
};

const SERIES = [
  { key: 'monthlyCents', name: 'Mensal', color: 'var(--series-1)' },
  { key: 'grossCents', name: 'Bruto', color: 'var(--series-2)' },
] as const;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function ChartTooltip({ active, payload, label }: TooltipContentProps<ValueType, NameType>) {
  const { brl } = useMoney();
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-meta text-popover-foreground shadow-overlay">
      <div className="mb-1 font-medium">{cap(String(label ?? ''))}</div>
      {SERIES.map((s) => {
        const p = payload.find((x) => x.dataKey === s.key);
        return (
          <div key={s.key} className="flex items-center gap-2">
            <span className="size-2 rounded-[1px]" style={{ background: s.color }} aria-hidden />
            <span className="text-muted-foreground">{s.name}</span>
            <span className="ml-auto font-medium tabular-nums">
              {p?.value == null ? '—' : brl(Number(p.value))}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Evolução dos últimos 12 meses: Gasto Mensal (caixa) × Gasto Bruto (competência), mesmo eixo. A visão escolhida
 * na tela fica em destaque; a outra segue visível, mais leve, para comparar.
 */
export function EvolutionChart({
  data,
  active = 'monthlyCents',
}: {
  data: EvolutionPoint[];
  active?: 'monthlyCents' | 'grossCents';
}) {
  const { hidden, brl } = useMoney();
  const axisLabel = useAxisMoney();
  return (
    <div className="space-y-3">
      <div className="flex gap-4 text-meta text-muted-foreground" aria-hidden>
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            {s.key === active ? (
              <span className="h-0.5 w-4 rounded-sm" style={{ background: s.color }} />
            ) : (
              <span className="w-4 border-t-[1.5px] border-dashed" style={{ borderColor: s.color }} />
            )}
            {s.name}
          </span>
        ))}
      </div>
      {hidden ? (
        <HiddenChart className="h-56 md:h-72" />
      ) : (
        <>
          <div
            className="h-56 w-full md:h-72"
            role="img"
            aria-label="Gráfico de Gasto Mensal e Bruto nos últimos 12 meses"
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                  interval="preserveStartEnd"
                  minTickGap={8}
                />
                <YAxis
                  tickFormatter={axisLabel}
                  tickLine={false}
                  axisLine={false}
                  width="auto"
                  tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                />
                <Tooltip
                  content={ChartTooltip}
                  cursor={{ stroke: 'var(--muted-foreground)', strokeWidth: 1, strokeDasharray: '3 3' }}
                />
                {SERIES.map((s) => (
                  <Line
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    name={s.name}
                    stroke={s.color}
                    strokeWidth={s.key === active ? 2.5 : 1.5}
                    strokeDasharray={s.key === active ? undefined : '4 3'}
                    connectNulls={false}
                    dot={
                      s.key === active
                        ? { r: 3.5, fill: s.color, stroke: 'var(--card)', strokeWidth: 2 }
                        : false
                    }
                    activeDot={{ r: 6, fill: s.color, stroke: 'var(--card)', strokeWidth: 2 }}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <details className="group text-sm">
            <summary className="flex min-h-11 cursor-pointer items-center gap-1.5 text-meta text-muted-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="size-4 shrink-0 group-open:rotate-90 motion-safe:transition-transform motion-safe:duration-120 motion-safe:ease-concreto"
                aria-hidden
              />
              Ver em tabela
            </summary>
            <table className="mt-2 w-full text-meta tabular-nums">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1 text-left font-normal">Mês</th>
                  <th className="py-1 text-right font-normal">Mensal</th>
                  <th className="py-1 text-right font-normal">Bruto</th>
                </tr>
              </thead>
              <tbody>
                {data.map((d) => (
                  <tr key={d.month} className="border-t">
                    <td className="py-1">{cap(d.label)}</td>
                    <td className="py-1 text-right">{d.monthlyCents == null ? '—' : brl(d.monthlyCents)}</td>
                    <td className="py-1 text-right">{d.grossCents == null ? '—' : brl(d.grossCents)}</td>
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
