import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Pencil } from 'lucide-react';
import { BudgetBar, LevelBadge } from '@/components/budgets/budget-bar';
import { BudgetChart } from '@/components/budgets/budget-chart';
import { BudgetForm, StopBudgetForm } from '@/components/budgets/budget-forms';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { SheetAction } from '@/components/ui/sheet-action';
import { getDb } from '@/db/client';
import { budgetHistory, getBudgetRecord } from '@/db/queries/budgets';
import { amountForMonth, budgetStatus } from '@/domain/budgets/budgets';
import { formatMonthLabel, toMonthParam } from '@/domain/dates';
import { formatDecimalBR } from '@/domain/money';
import { resolveMonth } from '@/lib/month';
import { ensureOccurrences } from '@/server/ensure-occurrences';

export const metadata: Metadata = { title: 'Orçamento' };

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Um orçamento (D79): situação no mês, gasto × orçamento nos últimos 6 meses e os valores ao longo do tempo. */
export default async function BudgetPage({ params, searchParams }: PageProps<'/orcamentos/[id]'>) {
  await ensureOccurrences();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = getDb();
  const month = await resolveMonth(searchParams);
  const mes = toMonthParam(month);
  const record = await getBudgetRecord(db, id);
  if (!record) notFound();
  const history = await budgetHistory(db, record, month);
  const current = history.at(-1)!;
  const limit = amountForMonth(record.amounts, month);
  const status = limit === null ? null : budgetStatus(current.spentCents, limit);
  const monthLabel = formatMonthLabel(month);
  const isCap = record.categoryId === null;
  const spendHref = isCap
    ? `/relatorios?mes=${mes}`
    : `/relatorios/categoria/${record.categoryId}?mes=${mes}&visao=mensal`;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader
        title={record.name}
        description={
          <span className="block first-letter:uppercase">
            {monthLabel}, {isCap ? 'todos os gastos do mês' : 'categoria com as subcategorias'}
          </span>
        }
        back={{ href: `/orcamentos?mes=${mes}`, label: 'Orçamentos' }}
      />

      <section aria-label="Situação no mês" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">Gasto Mensal em {monthLabel}</p>
            <Amount
              cents={current.spentCents}
              className="block text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%] sm:text-figure-xl"
            />
          </div>
          {status && <LevelBadge level={status.level} />}
        </div>

        {status && limit !== null ? (
          <BudgetBar spentCents={current.spentCents} limitCents={limit} {...status} />
        ) : (
          <p className="text-sm text-muted-foreground">Sem orçamento em {monthLabel}.</p>
        )}

        <Link
          href={spendHref}
          className="-ml-2 inline-flex min-h-11 items-center rounded-md px-2 text-sm font-semibold underline decoration-rule-strong underline-offset-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent"
        >
          Ver os gastos do mês
        </Link>
      </section>

      <div className="grid gap-2 sm:flex">
        <SheetAction
          label={limit === null ? 'Voltar a acompanhar' : 'Mudar o valor'}
          title={record.name}
          description="O novo valor vale a partir do mês escolhido; os meses anteriores não mudam."
          icon={<Pencil aria-hidden />}
        >
          <BudgetForm
            month={mes}
            categoryId={record.categoryId ?? ''}
            defaultAmountText={limit === null ? undefined : formatDecimalBR(limit)}
          />
        </SheetAction>
        {limit !== null && (
          <SheetAction
            label="Parar de acompanhar"
            title={`Parar de acompanhar ${record.name}`}
            description="Os meses anteriores continuam com o orçamento que tinham."
          >
            <StopBudgetForm id={record.id} month={mes} />
          </SheetAction>
        )}
      </div>

      <section aria-label="Últimos 6 meses" className="space-y-3 rounded-lg border bg-card p-4 sm:p-5">
        <div>
          <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Últimos 6 meses</h2>
          <p className="text-meta text-muted-foreground">
            Gasto Mensal de cada mês e o orçamento que valia nele.
          </p>
        </div>
        <BudgetChart
          title={`Gasto Mensal × orçamento de ${record.name} nos últimos 6 meses`}
          data={history.map((p) => ({ ...p, selected: p.month === month }))}
        />
      </section>

      <section aria-label="Valores" className="overflow-hidden rounded-lg border bg-card">
        <header className="border-b px-4 py-3.5 sm:px-5">
          <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Valores</h2>
          <p className="text-meta text-muted-foreground">
            Cada valor vale do mês indicado até a próxima mudança.
          </p>
        </header>
        <ul className="divide-y">
          {[...record.amounts].reverse().map((a) => (
            <li
              key={a.startMonth}
              className="flex min-h-12 items-center justify-between gap-3 px-4 py-3 text-sm sm:px-5"
            >
              <span>A partir de {capitalize(formatMonthLabel(a.startMonth))}</span>
              {a.amountCents === null ? (
                <span className="text-muted-foreground">parou de acompanhar</span>
              ) : (
                <Amount cents={a.amountCents} className="font-medium" />
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
