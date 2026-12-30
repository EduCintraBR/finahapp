import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarRange, SlidersHorizontal } from 'lucide-react';
import { CategoryDonut } from '@/components/dashboard/charts';
import { buildSlices, sliceColor } from '@/components/dashboard/slices';
import { NativeSelect } from '@/components/forms/fields';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { CsvDownload } from '@/components/reports/csv-download';
import { EvolutionChart, type EvolutionPoint } from '@/components/reports/evolution-chart';
import {
  AverageHint,
  CategoryDot,
  CategoryListHint,
  CategoryShare,
  Delta,
  FitFigure,
  PreviousMonthHint,
} from '@/components/reports/report-comparison';
import { Button } from '@/components/ui/button';
import { chipVariants } from '@/components/ui/chip';
import { Figure, FigureGrid } from '@/components/ui/figure';
import { SheetAction } from '@/components/ui/sheet-action';
import { EmptyState } from '@/components/ui/states';
import { getPeople, getServiceCtx } from '@/server/session';
import { listActiveCards } from '@/db/queries/cards';
import { listCategories } from '@/db/queries/lookups';
import {
  anticipationSavings,
  grossSpend,
  monthlySpend,
  total,
  type ReportFilters,
} from '@/db/queries/reports';
import { categoryLabel } from '@/domain/categories';
import { addMonths, formatMonthLabel, monthEnd, parseISODate, toMonthParam } from '@/domain/dates';
import { ACCOUNT_PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { filterPeople, hasCouple, personName } from '@/domain/people';
import { resolveMonth } from '@/lib/month';
import { filterParams, parseReportFilters } from '@/lib/report-filters';
import {
  categoryNamer,
  categoryRows,
  evolutionSeries,
  parseReportView,
  shareOf,
  VIEW_NAME,
} from '@/lib/report-view';

export const metadata: Metadata = { title: 'Relatórios' };

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const shortMonth = (m: string) => {
  const { year, month } = parseISODate(m);
  return `${MONTHS[month - 1]}/${String(year).slice(2)}`;
};
const monthName = (m: string) => formatMonthLabel(m).split(' de ')[0]!;

export default async function ReportsPage({ searchParams }: PageProps<'/relatorios'>) {
  const sp = await searchParams;
  const month = await resolveMonth(searchParams);
  const view = parseReportView(sp);
  const ctx = await getServiceCtx();
  const people = await getPeople(ctx);
  const filters: ReportFilters = parseReportFilters(sp, people);
  const activeFilters = Object.values(filters).filter(Boolean).length;
  const { db } = ctx;
  const end = monthEnd(month);
  const prev = addMonths(month, -1);
  const first = addMonths(month, -11);
  const spend = view === 'bruto' ? grossSpend : monthlySpend;

  const [byCategory, prevByCategory, savings, grossByMonth, monthlyByMonth, categories, cards] =
    await Promise.all([
      spend(db, month, end, 'category', filters),
      spend(db, prev, monthEnd(prev), 'category', filters),
      anticipationSavings(db, month, end, filters),
      grossSpend(db, first, end, 'month', filters),
      monthlySpend(db, first, end, 'month', filters),
      listCategories(db, { includeArchived: true }),
      listActiveCards(db),
    ]);

  // filtro de categoria: mãe e subcategorias ("Mercado", "Mercado › Hortifruti"); só despesas, que são o que se gasta
  const categoryChoices = categories
    .filter((c) => c.kind === 'EXPENSE')
    .map((c) => ({
      id: c.id,
      label: categoryLabel(c.name, categories.find((p) => p.id === c.parentId)?.name ?? null),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
  const rows = categoryRows(byCategory, categoryNamer(categories)).map((r) => ({
    ...r,
    prevCents: prevByCategory.get(r.key) ?? 0,
  }));
  const sum = total(byCategory);
  const prevSum = total(prevByCategory);
  const max = Math.max(1, ...rows.map((r) => r.cents));
  // D75: tocar na fatia ou na categoria abre o detalhe, no mesmo mês, modo e filtros
  const detailHref = (key: string) =>
    `/relatorios/categoria/${key}?${new URLSearchParams({ mes: toMonthParam(month), visao: view, ...filterParams(sp) })}`;
  const slices = buildSlices(rows).map((s) => ({ ...s, href: detailHref(s.key) }));

  const { months, firstWithData, points } = evolutionSeries(month, monthlyByMonth, grossByMonth);
  const evolution: EvolutionPoint[] = points.map((p) => ({ ...p, label: shortMonth(p.month) }));
  // média dos meses anteriores com histórico, na visão escolhida
  const series = view === 'bruto' ? grossByMonth : monthlyByMonth;
  const history = months.slice(firstWithData === -1 ? 12 : firstWithData, 11).map((m) => series.get(m) ?? 0);
  const average = history.length > 0 ? Math.round(history.reduce((s, v) => s + v, 0) / history.length) : null;

  const params = (over: Record<string, string>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (typeof v === 'string' && v) q.set(k, v);
    for (const [k, v] of Object.entries(over)) q.set(k, v);
    return `/relatorios?${q}`;
  };
  const mesParam = toMonthParam(month);
  const viewName = VIEW_NAME[view];
  const csvHref = (file: 'gasto-por-categoria' | 'evolucao') =>
    `/api/exportar/${file}?${new URLSearchParams({ mes: mesParam, visao: view, ...filterParams(sp) })}`;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Relatórios"
        actions={
          <Button asChild variant="outline">
            <Link href="/relatorios/projecao">
              <CalendarRange aria-hidden /> Projeção
            </Link>
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <nav
          aria-label="Visão"
          className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:overflow-visible sm:px-0"
        >
          {(
            [
              ['mensal', 'Mensal (caixa)'],
              ['bruto', 'Bruto (compras)'],
            ] as const
          ).map(([v, label]) => (
            <Link
              key={v}
              href={params({ visao: v })}
              aria-current={view === v ? 'page' : undefined}
              className={chipVariants({ active: view === v })}
            >
              {label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <SheetAction
            label="Filtros"
            title="Filtrar relatórios"
            icon={<SlidersHorizontal aria-hidden />}
            className="w-auto"
            triggerContent={
              <>
                Filtros
                {activeFilters > 0 && <span>({activeFilters})</span>}
              </>
            }
          >
            <form method="get" className="grid gap-3">
              <input type="hidden" name="mes" value={mesParam} />
              <input type="hidden" name="visao" value={view} />
              {/* EDU-107: com 1 pessoa os filtros de pessoa somem; com quem saiu, só ele (com o sufixo) */}
              {filterPeople(people).length > 0 && (
                <>
                  <NativeSelect name="dequem" defaultValue={filters.beneficiary ?? ''} aria-label="De quem é">
                    <option value="">De qualquer um</option>
                    {hasCouple(people) && <option value="casal">Do casal</option>}
                    {filterPeople(people).map((u) => (
                      <option key={u.id} value={u.id}>
                        De {personName(people, u.id)}
                      </option>
                    ))}
                  </NativeSelect>
                  <NativeSelect name="lancou" defaultValue={filters.createdBy ?? ''} aria-label="Quem lançou">
                    <option value="">Lançado por qualquer um</option>
                    {filterPeople(people).map((u) => (
                      <option key={u.id} value={u.id}>
                        Lançado por {personName(people, u.id)}
                      </option>
                    ))}
                  </NativeSelect>
                </>
              )}
              <NativeSelect name="cartao" defaultValue={filters.cardId ?? ''} aria-label="Cartão">
                <option value="">Conta e cartões</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    Só {c.name}
                  </option>
                ))}
              </NativeSelect>
              <NativeSelect name="categoria" defaultValue={filters.categoryId ?? ''} aria-label="Categoria">
                <option value="">Todas as categorias</option>
                {categoryChoices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </NativeSelect>
              <NativeSelect
                name="meio"
                defaultValue={filters.paymentMethod ?? ''}
                aria-label="Meio de pagamento"
              >
                <option value="">Todos os meios</option>
                <option value="CREDIT_CARD">{PAYMENT_METHOD_LABEL.CREDIT_CARD}</option>
                <option value="BENEFIT_CARD">{PAYMENT_METHOD_LABEL.BENEFIT_CARD}</option>
                {ACCOUNT_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABEL[m]}
                  </option>
                ))}
              </NativeSelect>
              <Button type="submit">Filtrar</Button>
            </form>
          </SheetAction>
          {activeFilters > 0 && (
            <Button asChild variant="ghost">
              <Link href={`/relatorios?mes=${mesParam}&visao=${view}`}>Limpar</Link>
            </Button>
          )}
        </div>
      </div>

      {/* resumo do mês: o total, a comparação com o mês anterior e a média */}
      <section aria-label="Resumo do mês" className="space-y-3">
        <FigureGrid className="@[40rem]:grid-cols-3">
          <Figure
            label={`${viewName}, ${formatMonthLabel(month)}`}
            hint={
              savings > 0 ? (
                <>
                  Economia com antecipação: <Amount cents={savings} direction="in" className="font-medium" />
                </>
              ) : undefined
            }
            className="@container col-span-2 @[40rem]:col-span-1"
          >
            <FitFigure cents={sum}>
              <Amount cents={sum} data-testid="report-total" />
            </FitFigure>
          </Figure>
          <Figure
            label={`vs ${monthName(prev)}`}
            hint={<PreviousMonthHint cents={sum} prevCents={prevSum} />}
            className="@container"
          >
            {prevSum !== 0 || sum !== 0 ? (
              <FitFigure cents={sum - prevSum} icon>
                <Delta cents={sum - prevSum} />
              </FitFigure>
            ) : (
              <span className="text-sm font-normal text-muted-foreground [font-stretch:100%]">&mdash;</span>
            )}
          </Figure>
          <Figure
            label={`Média${history.length > 0 ? ` de ${history.length} ${history.length > 1 ? 'meses' : 'mês'}` : ''}`}
            hint={average !== null ? <AverageHint cents={sum} averageCents={average} /> : undefined}
            className="@container"
          >
            {average !== null ? (
              <FitFigure cents={average}>
                <Amount cents={average} />
              </FitFigure>
            ) : (
              <span className="text-sm font-normal text-muted-foreground [font-stretch:100%]">
                sem histórico
              </span>
            )}
          </Figure>
        </FigureGrid>
        <p className="px-1 text-meta text-muted-foreground">
          {view === 'mensal'
            ? 'Mensal: o que sai da conta no mês (despesas da conta, faturas que vencem no mês e antecipações).'
            : 'Bruto: o que foi comprado no mês (cartão pela data da compra), menos estornos.'}
        </p>
      </section>

      <div className="space-y-5">
        <section aria-label="Por categoria" className="min-w-0 overflow-clip rounded-lg border bg-card">
          <header className="flex items-start justify-between gap-3 border-b px-4 py-3">
            <div className="min-w-0 space-y-1">
              <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Por categoria</h2>
              <p className="text-meta text-muted-foreground">
                <CategoryListHint previousMonth={prevSum > 0 ? monthName(prev) : null} />
              </p>
            </div>
            {rows.length > 0 && (
              <CsvDownload
                key={csvHref('gasto-por-categoria')}
                href={csvHref('gasto-por-categoria')}
                of="do gasto por categoria"
                className="shrink-0"
              />
            )}
          </header>
          {rows.length === 0 ? (
            <EmptyState>Nenhum gasto neste mês.</EmptyState>
          ) : (
            <div className="flex flex-col gap-6 p-4 sm:p-5 md:grid md:grid-cols-[13rem_minmax(0,40rem)] md:items-start md:justify-center md:gap-10">
              {slices.length > 0 && (
                <div className="md:sticky md:top-20">
                  <CategoryDonut
                    slices={slices}
                    totalCents={slices.reduce((s, x) => s + x.cents, 0)}
                    centerLabel={view === 'mensal' ? 'Saiu no mês' : 'Comprado no mês'}
                    legend={false}
                  />
                </div>
              )}
              <ul className="space-y-4" aria-label="Gasto por categoria">
                {rows.map((r, i) => (
                  <li key={r.key} className="relative flex min-h-12 flex-col justify-center gap-1.5">
                    <div className="flex items-center gap-2 text-sm">
                      <CategoryDot color={sliceColor(i)} spent={r.cents > 0} />
                      <Link
                        href={detailHref(r.key)}
                        className="min-w-0 flex-1 font-medium underline-offset-4 after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-offset-[-2px]"
                      >
                        <span className="block truncate">{r.name}</span>
                      </Link>
                      <Amount cents={r.cents} className="text-right font-semibold" />
                    </div>
                    <div className="flex items-center gap-3 pl-[18px]">
                      <div className="h-1.5 flex-1 rounded-sm bg-muted" aria-hidden>
                        <div
                          className="h-1.5 rounded-sm"
                          style={{
                            width: `${Math.max(0, (r.cents / max) * 100)}%`,
                            background: sliceColor(i),
                          }}
                        />
                      </div>
                      <span className="w-9 text-right text-meta text-muted-foreground tabular-nums">
                        {sum > 0 && <CategoryShare percent={shareOf(r.cents, sum) ?? 0} />}
                      </span>
                      {prevSum > 0 && (
                        <span className="w-28 text-right text-meta">
                          {r.prevCents === 0 ? (
                            <span className="text-muted-foreground">novo</span>
                          ) : (
                            <Delta cents={r.cents - r.prevCents} />
                          )}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section aria-label="Evolução" className="min-w-0 overflow-hidden rounded-lg border bg-card">
          <header className="flex items-start justify-between gap-3 border-b px-4 py-3">
            <div className="min-w-0 space-y-1">
              <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Evolução, 12 meses</h2>
              <p className="text-meta text-muted-foreground">
                Mensal e Bruto com os mesmos filtros, até {formatMonthLabel(month)}.
              </p>
            </div>
            {firstWithData !== -1 && (
              <CsvDownload
                key={csvHref('evolucao')}
                href={csvHref('evolucao')}
                of="da evolução"
                className="shrink-0"
              />
            )}
          </header>
          {firstWithData === -1 ? (
            <EmptyState>Nenhum gasto nesses 12 meses.</EmptyState>
          ) : (
            <div className="p-4 sm:p-5">
              <EvolutionChart data={evolution} active={view === 'mensal' ? 'monthlyCents' : 'grossCents'} />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
