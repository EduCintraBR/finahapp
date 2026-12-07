import Link from 'next/link';
import { Amount } from '@/components/money/amount';
import { cn } from '@/lib/utils';

export type BarListItem = {
  key: string;
  label: string;
  cents: number;
  /** porcentagem já calculada por quem chama (ex.: a fatia do total) */
  pct: number;
  href?: string;
  /** "Outras": barra no tom mudo */
  tone?: 'default' | 'other';
};

const pctFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });

/**
 * Ranking em barras horizontais (DESIGN.md, painel "Gastos do mês"): cada linha tem nome, % e valor em texto e uma
 * barra de 6px proporcional à maior (só estilo, `aria-hidden`), em tinta 2; "Outras" no tom mudo. Sem cor por
 * categoria e sem animação de crescimento. Com `href`, a linha inteira é o link (≥ 48px).
 */
export function BarList({
  items,
  maxCents,
  label,
  className,
}: {
  items: BarListItem[];
  maxCents: number;
  /** nome da lista para leitor de tela, ex.: "Gastos por categoria" */
  label?: string;
  className?: string;
}) {
  return (
    <ul data-slot="bar-list" aria-label={label} className={cn('flex flex-col', className)}>
      {items.map((it) => {
        const width = maxCents > 0 ? Math.min(Math.max(it.cents / maxCents, 0), 1) * 100 : 0;
        const row = (
          <>
            <span className="flex items-baseline gap-3">
              <span className="min-w-0 flex-1 truncate text-sm">{it.label}</span>
              <span className="text-meta text-muted-foreground tabular-nums">
                {pctFormat.format(it.pct)}%
              </span>
              <Amount cents={it.cents} className="text-sm font-medium" />
            </span>
            <span aria-hidden className="block h-1.5 w-full">
              <span
                className={cn(
                  'block h-full rounded-[1px]',
                  it.tone === 'other' ? 'bg-input' : 'bg-muted-foreground',
                )}
                style={{ width: `${width}%` }}
              />
            </span>
          </>
        );
        const box = 'flex min-h-12 flex-col justify-center gap-1.5 py-1.5';
        return (
          <li key={it.key}>
            {it.href ? (
              <Link
                href={it.href}
                className={cn(
                  box,
                  '-mx-2 px-2 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60',
                )}
              >
                {row}
              </Link>
            ) : (
              <div className={box}>{row}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
