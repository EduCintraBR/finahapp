import Link from 'next/link';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarClock,
  ChevronRight,
  Receipt,
  type LucideIcon,
} from 'lucide-react';
import { Amount } from '@/components/money/amount';
import { Figure, FigureGrid } from '@/components/ui/figure';
import type { CashSummary } from '@/db/queries/reports';
import { formatMonthLabel, type ISODate } from '@/domain/dates';
import { formatBRL } from '@/domain/money';
import { cn } from '@/lib/utils';

const END_LABEL: Record<CashSummary['endOfMonthKind'], string> = {
  projected: 'Previsto no fim do mês',
  actual: 'Saldo no fim do mês',
  estimated: 'Estimado no fim do mês',
};

type Tone = 'income' | 'expense' | 'warning' | 'muted';
const TONE: Record<Tone, string> = {
  income: 'bg-income/15 text-income',
  expense: 'bg-expense/15 text-expense',
  warning: 'bg-warning/20 text-warning-text',
  muted: 'bg-muted text-muted-foreground',
};

/**
 * Atalho para o detalhe de um indicador do mês (D68): ícone e rótulo em cima, o valor embaixo, sempre inteiro
 * (valor de dinheiro nunca é cortado com "…"). O valor é o primeiro (e único) do texto, e o detalhe em
 * /resumo/{slug} soma os mesmos itens.
 */
export function KpiLink({
  slug,
  label,
  hint,
  cents,
  Icon,
  tone,
  suffix = '',
}: {
  slug: string;
  label: string;
  hint?: string;
  cents: number;
  Icon: LucideIcon;
  tone: Tone;
  suffix?: string;
}) {
  return (
    <Link
      href={`/resumo/${slug}${suffix}`}
      data-testid={`kpi-${slug}`}
      className="group -m-2 block min-w-0 space-y-1 rounded-lg p-2 transition-colors outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className={cn('grid size-6 shrink-0 place-items-center rounded-full', TONE[tone])}>
          <Icon className="size-3.5" aria-hidden />
        </span>
        <span className="min-w-0 truncate">
          {label}
          {hint && <span className="hidden xl:inline"> · {hint}</span>}
        </span>
        <ChevronRight
          className="ml-auto size-3.5 shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5"
          aria-hidden
        />
      </span>
      <Amount cents={cents} className="block text-lg font-semibold whitespace-nowrap tabular-nums" />
    </Link>
  );
}

/** "R$ 3.482,17" → "3.482,17": o "R$" do número herói vai num corpo menor, em tinta 2. */
const digits = (cents: number) => formatBRL(Math.abs(cents)).replace(/^R\$\s*/, '');

/**
 * A 1ª tela da Início (U3, DESIGN.md §6): o saldo como número herói (sem card e sem degradê), o previsto do fim do
 * mês com o que ainda muda até lá e os quatro números do mês numa grade com fio, entradas à esquerda e saídas à
 * direita: o que já aconteceu (Entrou, Saiu) e o que ainda vai acontecer (A receber, A pagar; D72: com os
 * atrasados). No mês atual: o saldo de agora e para onde ele vai. Em outro mês: o saldo no fim daquele mês (real,
 * se já passou; estimado, se é futuro) e o de hoje em segundo plano. Nenhuma conta aqui: tudo vem do servidor.
 */
export function HomeSummary({
  month,
  isCurrentMonth,
  accountName,
  balanceCents,
  summary,
  overdueCount,
  suffix = '',
}: {
  month: ISODate;
  isCurrentMonth: boolean;
  accountName: string;
  balanceCents: number;
  summary: CashSummary;
  /** pendentes a pagar já vencidos (a nota sob "A pagar") */
  overdueCount: number;
  suffix?: string;
}) {
  const main = isCurrentMonth ? balanceCents : summary.endOfMonthCents;
  const negative = main < 0;
  const delta = summary.endOfMonthCents - balanceCents;
  const previsto = `/resumo/previsto${suffix}`;
  return (
    <section aria-label="Saldo" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 text-sm text-muted-foreground">
            {isCurrentMonth ? 'Saldo atual' : `Saldo no fim de ${formatMonthLabel(month)}`}, {accountName}
          </p>
          <Link
            href="/conta/conferencia"
            className="-my-2 -mr-2 inline-flex min-h-11 shrink-0 items-center rounded-md px-2 text-sm font-semibold transition-[background-color] duration-120 ease-concreto hover:bg-accent"
          >
            Conferir
          </Link>
        </div>
        <p
          data-testid="balance-main"
          className={cn(
            'text-figure-xl font-[650] tracking-[-0.025em] whitespace-nowrap [font-stretch:112%] tabular-nums lg:text-[3rem]',
            negative && 'text-destructive',
          )}
        >
          {negative && '− '}
          <span
            className={cn(
              'align-[0.55em] text-[0.45em] font-medium tracking-normal',
              !negative && 'text-muted-foreground',
            )}
          >
            R$
          </span>
          {'\u00a0'}
          {digits(main)}
        </p>
        {/* D94: abre o previsto dia a dia (como chegamos nesse número, menor saldo, cartão) */}
        <Link
          href={previsto}
          data-testid="end-of-month"
          className="group -mx-2 flex items-center gap-3 rounded-md px-2 py-1 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm text-muted-foreground">
              {isCurrentMonth ? END_LABEL[summary.endOfMonthKind] : 'Saldo de hoje'}
            </span>
            <span className="flex flex-wrap items-baseline gap-x-2">
              <Amount
                cents={isCurrentMonth ? summary.endOfMonthCents : balanceCents}
                pending={isCurrentMonth}
                balance
                className="text-figure-m font-semibold tracking-[-0.01em] [font-stretch:105%]"
              />
              {isCurrentMonth && delta !== 0 && (
                <span className="text-meta whitespace-nowrap text-muted-foreground tabular-nums">
                  {delta > 0 ? '+ ' : '− '}
                  {formatBRL(Math.abs(delta))} até lá
                </span>
              )}
            </span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </Link>
      </div>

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
        <Figure
          label="A pagar"
          href={`/resumo/a-pagar${suffix}`}
          data-testid="kpi-a-pagar"
          hint={
            overdueCount > 0 ? (
              <span className="font-medium text-destructive">
                {overdueCount === 1 ? '1 conta atrasada' : `${overdueCount} contas atrasadas`}
              </span>
            ) : undefined
          }
        >
          <Amount
            cents={summary.outPendingCents}
            direction={summary.outPendingCents > 0 ? 'out' : undefined}
            pending={summary.outPendingCents > 0}
          />
        </Figure>
      </FigureGrid>
    </section>
  );
}

/**
 * Os quatro números do mês em grade, entradas à esquerda e saídas à direita: o que já aconteceu (Entrou, Saiu) e o
 * que ainda vai acontecer (A receber, A pagar; D72: com os atrasados). Cada um abre o detalhe em /resumo (D68).
 */
export function MonthKpis({
  summary,
  suffix = '',
  className,
  wide = false,
}: {
  summary: CashSummary;
  suffix?: string;
  className?: string;
  /** no desktop, os quatro numa linha só */
  wide?: boolean;
}) {
  return (
    <div className={cn('grid grid-cols-2 gap-x-4 px-4 sm:px-6', wide && 'lg:grid-cols-4', className)}>
      <div className="py-3">
        <KpiLink
          slug="entrou"
          label="Entrou"
          cents={summary.incomeReceivedCents}
          Icon={ArrowDownLeft}
          tone="income"
          suffix={suffix}
        />
      </div>
      <div className="py-3">
        <KpiLink
          slug="saiu"
          label="Saiu"
          cents={summary.outPaidCents}
          Icon={ArrowUpRight}
          tone="expense"
          suffix={suffix}
        />
      </div>
      <div className={cn('border-t border-dashed py-3', wide && 'lg:border-t-0')}>
        <KpiLink
          slug="a-receber"
          label="A receber"
          hint="previsto entrar"
          cents={summary.incomePendingCents}
          Icon={CalendarClock}
          tone="muted"
          suffix={suffix}
        />
      </div>
      <div className={cn('border-t border-dashed py-3', wide && 'lg:border-t-0')}>
        <KpiLink
          slug="a-pagar"
          label="A pagar"
          hint="contas e faturas"
          cents={summary.outPendingCents}
          Icon={Receipt}
          tone="warning"
          suffix={suffix}
        />
      </div>
    </div>
  );
}
