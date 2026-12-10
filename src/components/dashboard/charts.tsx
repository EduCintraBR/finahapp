'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip, type TooltipContentProps } from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';

/** `href`: para onde ir ao tocar na fatia ou na legenda (detalhe da categoria, D75). */
export type Slice = { key: string; name: string; cents: number; color: string; href?: string };

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part * 100) / whole) : 0);

/**
 * Para onde foi o dinheiro: pizza (rosca) das maiores categorias + "Outras". As cores são a paleta validada
 * (CVD e contraste nos dois temas); no tema claro três delas têm contraste baixo com o fundo, por isso há sempre
 * a legenda com nome, valor e percentual (identidade nunca só pela cor) e um vão entre as fatias.
 */
export function CategoryDonut({
  slices,
  totalCents,
  centerLabel = 'Compras do mês',
  legend = true,
}: {
  slices: Slice[];
  totalCents: number;
  centerLabel?: string;
  /** false quando a tela mostra a sua própria lista ao lado (Relatórios) */
  legend?: boolean;
}) {
  const router = useRouter();
  if (slices.length === 0 || totalCents <= 0) {
    return <p className="py-8 text-center text-sm text-muted-foreground">Sem gastos neste mês ainda.</p>;
  }
  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:gap-6">
      <div
        className="relative h-44 w-44 shrink-0"
        role="img"
        aria-label={`Gastos por categoria: ${slices.map((s) => `${s.name} ${pct(s.cents, totalCents)}%`).join(', ')}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={slices}
              dataKey="cents"
              nameKey="name"
              innerRadius={56}
              outerRadius={84}
              paddingAngle={2}
              stroke="var(--card)"
              strokeWidth={2}
              isAnimationActive={false}
            >
              {slices.map((s) => (
                <Cell
                  key={s.key}
                  fill={s.color}
                  className={s.href ? 'cursor-pointer' : undefined}
                  onClick={s.href ? () => router.push(s.href!) : undefined}
                />
              ))}
            </Pie>
            <Tooltip content={(props) => <DonutTooltip {...props} total={totalCents} />} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-meta text-muted-foreground">{centerLabel}</span>
          <Amount cents={totalCents} className="text-sm font-semibold" />
        </div>
      </div>
      {legend && (
        <ul className="w-full min-w-0 flex-1 space-y-1" aria-label="Legenda das categorias">
          {slices.map((s) => (
            <li key={s.key} className="flex min-h-11 items-center gap-2 text-sm">
              <span className="size-2.5 shrink-0 rounded-xs" style={{ background: s.color }} aria-hidden />
              {s.href ? (
                <Link
                  href={s.href}
                  className="inline-flex min-h-11 min-w-0 flex-1 items-center truncate underline-offset-4 hover:underline focus-visible:underline"
                >
                  <span className="truncate">{s.name}</span>
                </Link>
              ) : (
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
              )}
              <span className="w-9 text-right text-meta text-muted-foreground tabular-nums">
                {pct(s.cents, totalCents)}%
              </span>
              <Amount cents={s.cents} className="w-24 text-right font-medium" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DonutTooltip({
  active,
  payload,
  total,
}: TooltipContentProps<ValueType, NameType> & { total: number }) {
  const { hidden, brl } = useMoney();
  if (!active || !payload?.length) return null;
  const p = payload[0]!;
  const cents = Number(p.value ?? 0);
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-meta text-popover-foreground shadow-overlay">
      <div className="font-medium">{String(p.name)}</div>
      <div className="tabular-nums">
        {!hidden && `${brl(cents)}, `}
        {pct(cents, total)}%
      </div>
    </div>
  );
}
