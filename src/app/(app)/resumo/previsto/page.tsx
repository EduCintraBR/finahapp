import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronRight, CreditCard } from 'lucide-react';
import { CategoryIcon } from '@/components/categories/category-icon';
import { CashForecastExplorer } from '@/components/dashboard/cash-forecast';
import { DueTag } from '@/components/entries/pending-list';
import { monthSuffix } from '@/components/layout/month-link';
import { PageHeader } from '@/components/layout/page-header';
import { Amount, directionOf } from '@/components/money/amount';
import { ListGroup, ListRow } from '@/components/ui/list-row';
import { getDb } from '@/db/client';
import { cashForecast, forecastRange } from '@/db/queries/cash-forecast';
import { listPending } from '@/db/queries/entries';
import { listInvoicesDue } from '@/db/queries/reports';
import {
  addDays,
  addMonths,
  compareDates,
  formatDateBR,
  formatMonthLabel,
  formatMonthShort,
  monthStart,
  today,
  toMonthParam,
} from '@/domain/dates';
import type { Cents } from '@/domain/money';
import {
  breakdown,
  groupByMonth,
  toPoints,
  type BreakdownKey,
  type MonthForecast,
} from '@/domain/reports/cash-forecast';
import { resolveMonth } from '@/lib/month';
import { cn } from '@/lib/utils';
import { ensureOccurrences } from '@/server/ensure-occurrences';

export const metadata: Metadata = { title: 'Previsto do mês' };

/** Meses depois do atual que a tela sempre calcula (folga do cartão e a faixa dos próximos meses). */
const AHEAD = 12;

const LABEL: Record<BreakdownKey, string> = {
  realizedIn: 'Entrou na conta',
  realizedOut: 'Saiu da conta',
  overdueIn: 'Receitas atrasadas (contam hoje)',
  overdueOut: 'Contas atrasadas (contam hoje)',
  pendingIn: 'A receber',
  pendingOut: 'Contas a pagar',
  scheduledIn: 'Entradas agendadas',
  scheduledOut: 'Saídas agendadas',
  invoices: 'Faturas do cartão',
  loans: 'Parcelas de empréstimo',
  fixedIn: 'Receitas previstas (fixos)',
  fixedOut: 'Contas fixas',
  variableOut: 'Recorrentes (estimativa)',
  subscriptions: 'Assinaturas no cartão',
  simulation: 'Simulação',
};

/** Ordem das linhas: entradas antes das saídas, e o que é mais certo antes do que é estimado. */
const ORDER: BreakdownKey[] = [
  'overdueIn',
  'pendingIn',
  'scheduledIn',
  'fixedIn',
  'overdueOut',
  'pendingOut',
  'scheduledOut',
  'invoices',
  'loans',
  'fixedOut',
  'variableOut',
  'subscriptions',
];

function Line({
  label,
  cents,
  total,
  hint,
  pending = false,
}: {
  label: string;
  cents: Cents;
  total?: boolean;
  hint?: string;
  /** ainda não aconteceu (D-UI-5): tinta 2, tracejado */
  pending?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between gap-3 py-1.5 text-sm',
        total && 'border-t font-semibold',
      )}
    >
      <span className={cn(!total && 'text-muted-foreground')}>
        {label}
        {hint && <span className="block text-meta font-normal text-muted-foreground">{hint}</span>}
      </span>
      {total ? (
        <Amount cents={cents} balance pending={pending} />
      ) : (
        <Amount cents={Math.abs(cents)} direction={cents >= 0 ? 'in' : 'out'} pending={pending} />
      )}
    </div>
  );
}

function Parts({ parts }: { parts: Partial<Record<BreakdownKey, Cents>> }) {
  return (
    <>
      {ORDER.filter((k) => (parts[k] ?? 0) !== 0).map((k) => (
        <Line key={k} label={LABEL[k]} cents={parts[k]!} pending />
      ))}
    </>
  );
}

export default async function ForecastPage({ searchParams }: PageProps<'/resumo/previsto'>) {
  await ensureOccurrences();
  const hoje = today();
  const current = monthStart(hoje);
  const month = await resolveMonth(searchParams);
  const suffix = monthSuffix(month, current);
  const range = forecastRange(month, hoje, AHEAD);
  const isPast = compareDates(month, current) < 0;
  const db = getDb();
  const [data, pastPending, pastInvoices] = await Promise.all([
    cashForecast(db, hoje, range.from, range.to),
    isPast ? listPending(db, month, hoje) : Promise.resolve([]),
    isPast ? listInvoicesDue(db, month, hoje) : Promise.resolve([]),
  ]);

  const back = { href: `/${suffix}`, label: 'Início' };
  if (!data) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <PageHeader back={back} title="Previsto" />
        <p className="text-sm text-muted-foreground">A conta principal ainda não foi configurada.</p>
      </div>
    );
  }

  const months = groupByMonth(data.days);
  const view = months.find((m) => m.month === month)!;
  const isCurrent = month === current;
  const label = formatMonthLabel(month);
  const endDate = view.days.at(-1)!.date;
  const title = isPast
    ? 'Saldo no fim do mês'
    : isCurrent
      ? 'Previsto no fim do mês'
      : 'Estimado no fim do mês';

  // composição: no mês atual, o que já aconteceu fecha no saldo de hoje; o resto é o que ainda vai acontecer
  const realized = breakdown(view.days.filter((d) => compareDates(d.date, hoje) <= 0));
  const realizedIn = realized.realizedIn ?? 0;
  const realizedOut = realized.realizedOut ?? 0;
  const todayBalance = view.openingCents + realizedIn + realizedOut;
  const ahead = breakdown(isCurrent ? view.days.filter((d) => compareDates(d.date, hoje) >= 0) : view.days);
  delete ahead.realizedIn;
  delete ahead.realizedOut;

  // horizonte para a folga do cartão e a simulação: de hoje até o fim do que foi calculado
  const points = isPast ? [] : toPoints(data.days.filter((d) => compareDates(d.date, hoje) >= 0));
  const nextMonths: MonthForecast[] = isPast
    ? []
    : months.filter((m) => compareDates(m.month, current) >= 0).slice(0, 7);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <PageHeader
          back={back}
          title={title}
          description={<span className="inline-block first-letter:uppercase">{label}</span>}
        />
        <Amount
          cents={view.closingCents}
          pending={!isPast}
          balance
          className="text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%]"
          data-testid="forecast-total"
        />
        <p className="max-w-[65ch] text-sm text-muted-foreground">
          {isPast
            ? `O saldo real da ${data.accountName} em ${formatDateBR(endDate)}, dia a dia.`
            : isCurrent
              ? `Saldo de hoje mais tudo o que ainda vai entrar e sair da ${data.accountName} até ${formatDateBR(endDate)}. Atrasados contam hoje, como se fossem pagos agora.`
              : `Parte do saldo previsto para o fim de ${formatMonthLabel(addMonths(month, -1))} e soma o que deve entrar e sair no mês. É uma estimativa.`}
        </p>
      </div>

      <section
        aria-label="Como chegamos nesse número"
        className="rounded-lg border bg-card px-4 py-3"
        data-testid="forecast-equation"
      >
        <h2 className="pb-1 text-base font-semibold">Como chegamos nesse número</h2>
        {isPast || isCurrent ? (
          <>
            <Line
              label={`Saldo em ${formatDateBR(addDays(view.days[0]!.date, -1))}`}
              cents={view.openingCents}
              total
            />
            {realizedIn !== 0 && (
              <Line label={LABEL.realizedIn} cents={realizedIn} hint="o que já foi recebido" />
            )}
            {realizedOut !== 0 && (
              <Line label={LABEL.realizedOut} cents={realizedOut} hint="o que já foi pago" />
            )}
            {isCurrent && (
              <Line label={`Saldo hoje (${formatDateBR(hoje).slice(0, 5)})`} cents={todayBalance} total />
            )}
          </>
        ) : (
          <Line
            label={`Estimado no fim de ${formatMonthLabel(addMonths(month, -1))}`}
            cents={view.openingCents}
            total
            pending
          />
        )}
        {!isPast && <Parts parts={ahead} />}
        <Line
          label={`${title.replace(' no fim do mês', '')} em ${formatDateBR(endDate)}`}
          cents={view.closingCents}
          total
          pending={!isPast}
        />
      </section>

      {isPast && (pastPending.length > 0 || pastInvoices.length > 0) && (
        <section
          aria-label="Ainda em aberto deste mês"
          data-testid="forecast-past-open"
          className="flex flex-col gap-2"
        >
          <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Ainda em aberto deste mês</h2>
          <p className="max-w-[65ch] text-meta text-muted-foreground">
            Contas, receitas e faturas vencidas até {label} ainda sem baixa. Elas contam no saldo previsto de
            hoje, não no saldo do fim de {label}.
          </p>
          <ListGroup>
            {pastPending.map((e) => (
              <ListRow
                key={e.id}
                href={`/lancamentos/${e.id}?voltar=${encodeURIComponent(`/resumo/previsto${suffix}`)}`}
                icon={<CategoryIcon name={e.categoryIcon} />}
                title={e.description}
                detail={[
                  e.dueDate && (
                    <DueTag
                      key="due"
                      dueDate={e.dueDate}
                      today={hoje}
                      income={directionOf(e.kind) === 'in'}
                    />
                  ),
                ]}
                value={<Amount cents={e.amountCents} direction={directionOf(e.kind)} pending />}
              />
            ))}
            {pastInvoices.map((i) => (
              <ListRow
                key={i.id}
                href={`/cartoes/faturas/${i.id}`}
                icon={<CreditCard />}
                title={`Fatura ${i.cardName}`}
                detail={[<DueTag key="due" dueDate={i.dueDate} today={hoje} />, 'falta pagar']}
                value={<Amount cents={i.remainingCents} direction="out" pending />}
              />
            ))}
          </ListGroup>
        </section>
      )}

      <CashForecastExplorer
        month={month}
        today={hoje}
        viewDays={view.days}
        points={points}
        cards={data.cards}
      />

      {nextMonths.length > 1 && (
        <section className="flex flex-col gap-2" aria-label="Próximos meses">
          <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Mês a mês</h2>
          <p className="text-meta text-muted-foreground">
            Cada mês começa no saldo previsto do fim do anterior.
          </p>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {nextMonths.map((m) => {
              const low = m.days.reduce(
                (lo, d) =>
                  compareDates(d.date, hoje) >= 0 && d.closingCents < lo.cents
                    ? { cents: d.closingCents, date: d.date }
                    : lo,
                { cents: Number.POSITIVE_INFINITY, date: '' },
              );
              return (
                <li key={m.month}>
                  <Link
                    href={`/resumo/previsto${monthSuffix(m.month, current)}`}
                    aria-current={m.month === month ? 'page' : undefined}
                    data-testid="forecast-month"
                    className={cn(
                      'block min-h-12 rounded-lg border bg-card px-3 py-2 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]',
                      m.month === month && 'border-foreground',
                    )}
                  >
                    <span
                      className={cn(
                        'flex items-center justify-between text-sm text-muted-foreground',
                        m.month === month && 'font-semibold text-foreground',
                      )}
                    >
                      {formatMonthShort(m.month)}
                      <ChevronRight className="size-4" aria-hidden />
                    </span>
                    <Amount cents={m.closingCents} balance className="block text-sm font-semibold" />
                    {low.date && (
                      <span
                        className={cn(
                          'block text-xs text-muted-foreground',
                          low.cents < 0 && 'text-destructive',
                        )}
                      >
                        menor em {formatDateBR(low.date).slice(0, 5)}: {formatBRLShort(low.cents)}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
          <Link
            href={`/relatorios/projecao?ate=${toMonthParam(addMonths(current, 12))}`}
            className="inline-flex min-h-11 w-fit items-center text-sm font-semibold underline decoration-rule-strong underline-offset-4"
          >
            Ver a projeção completa
          </Link>
        </section>
      )}
    </div>
  );
}

const short = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  notation: 'compact',
  maximumFractionDigits: 1,
});
/** Valor curto só para a faixa dos meses (o exato está no card do mês). */
function formatBRLShort(cents: Cents) {
  return short.format(Math.trunc(cents / 100));
}
