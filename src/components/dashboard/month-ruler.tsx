import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { formatMonthLabel, type ISODate } from '@/domain/dates';
import { cn } from '@/lib/utils';
import { buildRuler, type RulerItem, type RulerMark } from './ruler';

const MARK: Record<RulerMark, string> = {
  pay: 'border border-foreground',
  receive: 'rounded-full bg-income',
  late: 'bg-destructive',
};

/** a régua conta só lançamentos pendentes (listPending): as faturas de cartão ficam em Cartões */
const EMPTY = 'Nenhuma conta pendente no mês. Faturas em Cartões.';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const LEGEND: Record<RulerMark, (n: number) => string> = {
  pay: (n) => plural(n, 'conta a pagar', 'contas a pagar'),
  late: (n) => plural(n, 'conta atrasada', 'contas atrasadas'),
  receive: (n) => `${n} a receber`,
};

function Mark({ kind, className }: { kind: RulerMark; className?: string }) {
  return <span className={cn('block size-2 shrink-0', MARK[kind], className)} />;
}

/**
 * Régua do mês (D-UI-4, DESIGN.md §8): um quadrado por dia (passado cheio em tinta 2, hoje amarelo, futuro em
 * contorno) e, embaixo, uma marca por dia com pendência (a pagar, a receber, atrasada); os atrasados de meses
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
  const { days, earlierLate, counts } = buildRuler(month, today, pending);
  const todayDay = days.find((d) => d.state === 'today')?.day;
  const legend = (['pay', 'late', 'receive'] as const).filter((k) => counts[k] > 0);
  const said = legend.map((k) => LEGEND[k](counts[k])).join(', ');
  const label = [
    `Régua de ${formatMonthLabel(month)}`,
    todayDay ? `hoje é dia ${todayDay} de ${days.length}` : null,
    said || EMPTY.slice(0, -1), // sem o ponto final: o join põe
    'Abrir o previsto do mês',
  ]
    .filter(Boolean)
    .join('. ');
  const cols = `${earlierLate > 0 ? '0.5rem ' : ''}repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <Link
      href={href}
      aria-label={label}
      data-testid="month-ruler"
      className="group -mx-2 flex flex-col gap-2 rounded-md px-2 py-2 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
    >
      <span aria-hidden className="grid gap-x-0.5 gap-y-1" style={{ gridTemplateColumns: cols }}>
        {earlierLate > 0 && <span />}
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
        {earlierLate > 0 && <Mark kind="late" />}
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
            legend.map((k) => (
              <span key={k} className="flex items-center gap-1.5 whitespace-nowrap">
                <Mark kind={k} />
                {LEGEND[k](counts[k])}
              </span>
            ))
          ) : (
            <span>{EMPTY}</span>
          )}
        </span>
        <ChevronRight data-slot="ruler-arrow" className="size-4 shrink-0" />
      </span>
    </Link>
  );
}
