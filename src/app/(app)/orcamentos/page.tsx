import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, ChevronRight, Plus } from 'lucide-react';
import { BudgetBar, LevelBadge } from '@/components/budgets/budget-bar';
import { BudgetChart } from '@/components/budgets/budget-chart';
import { BudgetForm } from '@/components/budgets/budget-forms';
import { CategoryIcon } from '@/components/categories/category-icon';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { SheetAction } from '@/components/ui/sheet-action';
import { EmptyState } from '@/components/ui/states';
import {
  budgetHistory,
  budgetMonthView,
  CAP_NAME,
  listBudgetRecords,
  type BudgetLine,
} from '@/db/queries/budgets';
import { listCategories } from '@/db/queries/lookups';
import { formatMonthLabel, toMonthParam } from '@/domain/dates';
import { resolveMonth } from '@/lib/month';
import { cn } from '@/lib/utils';
import { ensureOccurrences } from '@/server/ensure-occurrences';
import { getServiceCtx } from '@/server/session';

export const metadata: Metadata = { title: 'Orçamentos' };

/** Frase do alerta: o que passou e quanto, ou o quanto já foi. */
function alertText(l: BudgetLine): string {
  return l.level === 'over' ? `passou do orçamento (${l.percent}%)` : `está em ${l.percent}% do orçamento`;
}

/**
 * Orçamentos do mês (D79): teto do mês e limite por categoria, medidos pelo Gasto Mensal (o que sai no mês),
 * com alertas a partir de 80% e acima do limite e o histórico dos últimos 6 meses do teto.
 */
export default async function BudgetsPage({ searchParams }: PageProps<'/orcamentos'>) {
  const ctx = await getServiceCtx();
  await ensureOccurrences(ctx);
  const { db } = ctx;
  const month = await resolveMonth(searchParams);
  const mes = toMonthParam(month);
  const [view, records, categories] = await Promise.all([
    budgetMonthView(db, month),
    listBudgetRecords(db),
    listCategories(db),
  ]);
  const capRecord = records.find((r) => r.categoryId === null);
  const history = capRecord ? await budgetHistory(db, capRecord, month) : [];
  const monthLabel = formatMonthLabel(month);

  // o que ainda dá para acompanhar neste mês: o teto (se não tem) e as categorias-mãe de despesa sem orçamento
  const tracked = new Set(view.lines.map((l) => l.categoryId));
  const options = [
    ...(view.cap ? [] : [{ id: '', name: `${CAP_NAME} (todos os gastos)` }]),
    ...categories
      .filter((c) => c.kind === 'EXPENSE' && c.parentId === null && !tracked.has(c.id))
      .map((c) => ({ id: c.id, name: c.name })),
  ];
  const detail = (id: string) => `/orcamentos/${id}?mes=${mes}`;
  const empty = !view.cap && view.lines.length === 0;
  const hasOver = view.alerts.some((a) => a.level === 'over');

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader
        title="Orçamentos"
        description={<span className="block first-letter:uppercase">{monthLabel}</span>}
        actions={
          options.length > 0 && (
            <SheetAction
              label="Novo orçamento"
              description="Um limite por mês para uma categoria, ou o teto de todos os gastos do mês."
              icon={<Plus aria-hidden />}
              variant="default"
              money
            >
              <BudgetForm month={mes} options={options} />
            </SheetAction>
          )
        }
      />

      {view.alerts.length > 0 && (
        <section
          aria-label="Alertas"
          className={cn(
            'space-y-2 rounded-lg border border-l-[3px] bg-card px-4 py-3.5',
            hasOver ? 'border-l-destructive' : 'border-l-foreground',
          )}
          data-testid="budget-alerts"
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <AlertTriangle
              className={cn('size-4', hasOver ? 'text-destructive' : 'text-foreground')}
              aria-hidden
            />
            {view.alerts.length === 1 ? '1 alerta' : `${view.alerts.length} alertas`} em {monthLabel}
          </h2>
          <ul className="space-y-1 text-sm">
            {view.alerts.map((a) => (
              <li key={a.id}>
                <Link
                  href={detail(a.id)}
                  className="inline-flex min-h-11 items-center hover:underline hover:underline-offset-4"
                >
                  <span>
                    <span className="font-medium">{a.name}</span> {alertText(a)}
                    {a.level === 'over' ? (
                      <>
                        : passou <Amount cents={-a.remainingCents} className="font-medium text-destructive" />
                      </>
                    ) : (
                      <>
                        : falta <Amount cents={a.remainingCents} className="font-medium" />
                      </>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {empty ? (
        <section className="rounded-lg border bg-card">
          <EmptyState>
            <span className="block font-semibold text-foreground">Nenhum orçamento em {monthLabel}</span>
            <span className="mt-1 block max-w-[65ch] text-sm">
              Defina um teto para todos os gastos do mês e limites por categoria (Mercado, Lazer…). O app
              compara com o Gasto Mensal (o que sai no mês: contas, gastos no benefício e as faturas que
              vencem no mês) e avisa quando passar de 80% e do limite.
            </span>
          </EmptyState>
        </section>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
          <section aria-label={CAP_NAME} className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">{CAP_NAME}</h2>
                <p className="text-meta text-muted-foreground">Todos os gastos do mês (Gasto Mensal)</p>
              </div>
              {view.cap && <LevelBadge level={view.cap.level} />}
            </div>

            {view.cap ? (
              <Link
                href={detail(view.cap.id)}
                className="-m-2 block rounded-md p-2 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
                data-testid="budget-cap"
              >
                <BudgetBar {...view.cap} />
              </Link>
            ) : (
              <p className="text-sm text-muted-foreground">
                Sem teto em {monthLabel}. Gasto Mensal até agora:{' '}
                <Amount cents={view.totalSpentCents} className="font-medium text-foreground" />.
              </p>
            )}

            {history.some((p) => p.limitCents !== null) && (
              <div className="border-t pt-4">
                <h3 className="mb-3 text-sm font-semibold">Últimos 6 meses</h3>
                <BudgetChart
                  title="Gasto Mensal × teto do mês nos últimos 6 meses"
                  data={history.map((p) => ({ ...p, selected: p.month === month }))}
                />
              </div>
            )}
          </section>

          <section aria-label="Por categoria" className="overflow-hidden rounded-lg border bg-card">
            <header className="border-b px-4 py-3.5 sm:px-5">
              <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Por categoria</h2>
              <p className="text-meta text-muted-foreground">
                Do mais apertado para o mais folgado. Toque para ver o histórico.
              </p>
            </header>
            {view.lines.length === 0 ? (
              <EmptyState>Nenhuma categoria com orçamento neste mês.</EmptyState>
            ) : (
              <ul className="divide-y">
                {view.lines.map((l) => (
                  <li key={l.id}>
                    <Link
                      href={detail(l.id)}
                      className="flex min-h-16 items-center gap-3 px-4 py-3 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] sm:px-5"
                    >
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
                        <CategoryIcon name={l.icon} />
                      </span>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-base font-[550]">{l.name}</span>
                          <LevelBadge level={l.level} />
                        </div>
                        <BudgetBar {...l} />
                      </div>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <p className="border-t px-4 py-3 text-meta text-muted-foreground sm:px-5">
              Gastos sem orçamento de categoria em {monthLabel}:{' '}
              <Amount cents={view.unbudgetedCents} className="font-medium text-foreground" />
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
