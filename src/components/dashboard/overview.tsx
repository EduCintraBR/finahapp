'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';
import { Figure, FigureGrid } from '@/components/ui/figure';
import type { CashSummary } from '@/db/queries/reports';
import { formatMonthLabel, type ISODate } from '@/domain/dates';
import { cn } from '@/lib/utils';

const END_LABEL: Record<CashSummary['endOfMonthKind'], string> = {
  projected: 'Previsto no fim do mês',
  actual: 'Saldo no fim do mês',
  estimated: 'Estimado no fim do mês',
};

/**
 * A 1ª tela da Início (U3, DESIGN.md §6): o saldo como número herói (sem card e sem degradê), o previsto do fim do
 * mês com o que ainda muda até lá e os quatro números do mês numa grade com fio, entradas à esquerda e saídas à
 * direita: o que já aconteceu (Entrou, Saiu) e o que ainda vai acontecer (A receber, A pagar; D72: com os
 * atrasados). No mês atual: o saldo de agora e para onde ele vai. Em outro mês: o saldo no fim daquele mês (real,
 * se já passou; estimado, se é futuro) e o de hoje em segundo plano. Nenhuma conta aqui: tudo vem do servidor.
 * Com os valores ocultos, o saldo e a variação "até lá" perdem também o sinal e a cor.
 */
export function HomeSummary({
  month,
  isCurrentMonth,
  accountName,
  balanceCents,
  summary,
  overdueCount,
  overdueReceiveCount = 0,
  suffix = '',
  balanceNote,
  reminders,
}: {
  month: ISODate;
  isCurrentMonth: boolean;
  accountName: string;
  balanceCents: number;
  summary: CashSummary;
  /** contas e faturas a pagar já vencidas (a nota sob "A pagar") */
  overdueCount: number;
  /** receitas a receber já vencidas (a nota sob "A receber"; a régua conta à parte) */
  overdueReceiveCount?: number;
  suffix?: string;
  /** aviso logo abaixo do valor (EDU-106: saldo inicial não informado) */
  balanceNote?: React.ReactNode;
  /** Lembretes (EDU-61): logo abaixo do previsto e acima dos 4 números (DESIGN.md §6) */
  reminders?: React.ReactNode;
}) {
  const main = isCurrentMonth ? balanceCents : summary.endOfMonthCents;
  const { hidden, brl } = useMoney();
  const negative = !hidden && main < 0;
  // "R$ 3.482,17" em duas peças: o "R$" do número herói vai num corpo menor, em tinta 2
  const [symbol, digits] = brl(Math.abs(main)).split(/\s/);
  const delta = summary.endOfMonthCents - balanceCents;
  const previsto = `/resumo/previsto${suffix}`;
  return (
    // data-tour: alvo da parada 1 do tour (EDU-163); em tela baixa ele destaca só o topo (saldo e previsto)
    <section aria-label="Saldo" data-tour="saldo" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        {/* só saldo e previsto, sem os lembretes: é o que cabe acima do cartão do tour em tela baixa */}
        <div data-tour="saldo-topo" className="flex flex-col gap-1">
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
            {hidden ? (
              <Amount cents={main} />
            ) : (
              <>
                {negative && '− '}
                <span
                  className={cn(
                    'align-[0.55em] text-[0.45em] font-medium tracking-normal',
                    !negative && 'text-muted-foreground',
                  )}
                >
                  {symbol}
                </span>
                {'\u00a0'}
                {digits}
              </>
            )}
          </p>
          {balanceNote}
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
                {isCurrentMonth && (hidden || delta !== 0) && (
                  <span className="text-meta whitespace-nowrap text-muted-foreground tabular-nums">
                    {!hidden && (delta > 0 ? '+ ' : '− ')}
                    <Amount cents={Math.abs(delta)} /> até lá
                  </span>
                )}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </Link>
        </div>
        {reminders}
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
        <Figure
          label="A receber"
          href={`/resumo/a-receber${suffix}`}
          data-testid="kpi-a-receber"
          hint={
            overdueReceiveCount > 0 ? (
              <span className="font-medium text-destructive">
                {overdueReceiveCount === 1 ? '1 atrasado' : `${overdueReceiveCount} atrasados`}
              </span>
            ) : undefined
          }
        >
          <Amount
            cents={summary.incomePendingCents}
            direction={summary.incomePendingCents > 0 ? 'in' : undefined}
            pending="positive"
          />
        </Figure>
        <Figure
          label="A pagar"
          href={`/resumo/a-pagar${suffix}`}
          data-testid="kpi-a-pagar"
          hint={
            overdueCount > 0 ? (
              <span className="font-medium text-destructive">
                {overdueCount === 1 ? '1 atrasada' : `${overdueCount} atrasadas`}
              </span>
            ) : undefined
          }
        >
          <Amount
            cents={summary.outPendingCents}
            direction={summary.outPendingCents > 0 ? 'out' : undefined}
            pending="positive"
          />
        </Figure>
      </FigureGrid>
    </section>
  );
}
