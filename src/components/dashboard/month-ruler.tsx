import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { compareDates, formatMonthLabel, monthStart, type ISODate } from '@/domain/dates';
import { cn } from '@/lib/utils';
import { buildRuler, type RulerCounts, type RulerItem, type RulerMark } from './ruler';

const MARK: Record<RulerMark, string> = {
  pay: 'border border-foreground',
  receive: 'rounded-full bg-income',
  late: 'bg-destructive',
  /** receita atrasada: a forma de "a receber" (círculo) com a cor de atrasado, distinta da conta atrasada */
  lateReceive: 'rounded-full bg-destructive',
};

/** a régua soma pendências da conta (`listPending`) e faturas a vencer/atrasadas (`listInvoicesDue`) */
const EMPTY = 'Nada pendente no mês.';
/** em mês futuro os fixos previstos entram em "A pagar" e "A receber", mas ainda não viraram lançamentos na régua */
// espaço não separável: "A" não fica sozinho no fim da linha em 375px
const EMPTY_FUTURE = 'Nada lançado ainda. O que os fixos preveem fica em A\u00a0pagar e A\u00a0receber.';
const FUTURE_NOTE = 'fixos fora da régua';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
type LegendKey = keyof RulerCounts;
const LEGEND: Record<LegendKey, { mark: RulerMark; text: (n: number) => string }> = {
  pay: { mark: 'pay', text: (n) => `${n} a pagar` },
  late: { mark: 'late', text: (n) => plural(n, 'atrasada', 'atrasadas') },
  lateReceive: { mark: 'lateReceive', text: (n) => plural(n, 'a receber atrasado', 'a receber atrasados') },
  receive: { mark: 'receive', text: (n) => `${n} a receber` },
};

function Mark({ kind, className }: { kind: RulerMark; className?: string }) {
  return <span className={cn('block size-2 shrink-0', MARK[kind], className)} />;
}

/**
 * Régua do mês (D-UI-4, DESIGN.md §8): um quadrado por dia (passado cheio em tinta 2, hoje amarelo, futuro em
 * contorno) e, embaixo, uma marca por dia com pendência (a pagar, a receber, atrasada, a receber atrasado); os atrasados de meses
 * anteriores ficam num marcador antes do dia 1. A régua inteira é um link para o previsto do mês. O desenho é
 * `aria-hidden`: o nome do link diz o mesmo em texto, e a legenda mostra as contagens.
 */
export function MonthRuler({
  month,
  today,
  pending,
  href,
}: {
  month: ISODate;
  today: ISODate;
  pending: RulerItem[];
  href: string;
}) {
  const { days, earlierMark, counts } = buildRuler(month, today, pending);
  const futureMonth = compareDates(monthStart(month), monthStart(today)) > 0;
  const emptyText = futureMonth ? EMPTY_FUTURE : EMPTY;
  const todayDay = days.find((d) => d.state === 'today')?.day;
  const legend = (['pay', 'late', 'lateReceive', 'receive'] as const).filter((k) => counts[k] > 0);
  const said = [
    ...legend.map((k) => LEGEND[k].text(counts[k])),
    ...(futureMonth && legend.length > 0 ? [FUTURE_NOTE] : []),
  ].join(', ');
  const label = [
    `Régua de ${formatMonthLabel(month)}`,
    todayDay ? `hoje é dia ${todayDay} de ${days.length}` : null,
    said || emptyText.slice(0, -1), // sem o ponto final: o join põe
    'Abrir o previsto do mês',
  ]
    .filter(Boolean)
    .join('. ');
  const cols = `${earlierMark ? '0.5rem ' : ''}repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <Link
      href={href}
      aria-label={label}
      data-testid="month-ruler"
      className="group -mx-2 flex flex-col gap-2 rounded-md px-2 py-2 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
    >
      <span aria-hidden className="grid gap-x-0.5 gap-y-1" style={{ gridTemplateColumns: cols }}>
        {earlierMark && <span />}
        {days.map((d) => (
          <span
            key={d.date}
            className={cn(
              'h-3.5',
              d.state === 'past' && 'bg-muted-foreground',
              d.state === 'today' && 'bg-accent-fill ring-1 ring-foreground ring-inset dark:ring-0',
              d.state === 'future' && 'border border-input',
            )}
          />
        ))}
        {earlierMark && <Mark kind={earlierMark} />}
        {days.map((d) => (
          <span key={d.date} className="flex h-2 justify-center">
            {d.mark && <Mark kind={d.mark} />}
          </span>
        ))}
      </span>
      <span aria-hidden className="flex items-start gap-2 text-meta text-muted-foreground">
        {/* a legenda quebra linha quando não cabe; a seta fica fora dela, sempre dentro da margem */}
        <span data-slot="ruler-legend" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
          {legend.length > 0 ? (
            <>
              {legend.map((k) => (
                <span key={k} className="flex items-center gap-1.5 whitespace-nowrap">
                  <Mark kind={LEGEND[k].mark} />
                  {LEGEND[k].text(counts[k])}
                </span>
              ))}
              {futureMonth && <span className="whitespace-nowrap">{FUTURE_NOTE}</span>}
            </>
          ) : (
            <span>{emptyText}</span>
          )}
        </span>
        <ChevronRight data-slot="ruler-arrow" className="size-4 shrink-0" />
      </span>
    </Link>
  );
}
