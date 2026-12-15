import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { Search } from 'lucide-react';
import { auth } from '@/auth';
import { EntriesSummary } from '@/components/entries/entries-summary';
import { EntryDetailPane } from '@/components/entries/entry-detail';
import { EntryList } from '@/components/entries/entry-list';
import { DetailErrorBoundary, EntryDetailSkeleton, EntrySplitList } from '@/components/entries/entry-split';
import { DETAIL_PARAM, withDetail } from '@/components/entries/split-url';
import { MoreFilters } from '@/components/entries/more-filters';
import { monthSuffix } from '@/components/layout/month-link';
import { PageHeader } from '@/components/layout/page-header';
import { FilterChip } from '@/components/ui/filter-chip';
import { Input } from '@/components/ui/input';
import { listEntries, type EntryFilters } from '@/db/queries/entries';
import { listCategories } from '@/db/queries/lookups';
import { cashSummary } from '@/db/queries/reports';
import { categoryLabel } from '@/domain/categories';
import { monthStart, toMonthParam } from '@/domain/dates';
import { beneficiaryFilter, filterPeople, hasCouple, personFilter, personName } from '@/domain/people';
import { ACCOUNT_PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { resolveMonth } from '@/lib/month';
import { cn } from '@/lib/utils';
import { ensureOccurrences } from '@/server/ensure-occurrences';
import { getPeople, getServiceCtx } from '@/server/session';

export const metadata: Metadata = { title: 'Lançamentos' };

const str = (v: string | string[] | undefined) => (typeof v === 'string' && v !== '' ? v : undefined);
const oneOf = <T extends string>(v: string | undefined, allowed: readonly T[]) =>
  allowed.includes(v as T) ? (v as T) : undefined;
const uuidOrUndefined = (v: string | undefined) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);

export default async function EntriesPage({ searchParams }: PageProps<'/lancamentos'>) {
  const ctx = await getServiceCtx();
  await ensureOccurrences(ctx);
  const sp = await searchParams;
  const month = await resolveMonth(searchParams);
  const { db, today: hoje } = ctx;
  const people = await getPeople(ctx);

  const filters: EntryFilters = {
    month,
    kind: oneOf(str(sp.tipo), ['INCOME', 'EXPENSE'] as const),
    status: oneOf(str(sp.status), ['POSTED', 'PENDING'] as const),
    categoryId: uuidOrUndefined(str(sp.categoria)),
    paymentMethod: oneOf(str(sp.meio), ACCOUNT_PAYMENT_METHODS),
    createdBy: personFilter(people, str(sp.lancou)),
    beneficiary: beneficiaryFilter(people, str(sp.dequem)),
    q: str(sp.q)?.slice(0, 100),
  };
  const [session, entries, categories, summary] = await Promise.all([
    auth(),
    // D72: os atrasados de antes que ainda pedem baixa entram no mês (a lista bate com o A pagar / A receber)
    listEntries(db, { ...filters, overdueAsOf: filters.status === 'POSTED' ? undefined : hoje }),
    listCategories(db, { includeArchived: true }),
    cashSummary(db, month, hoje),
  ]);

  const current = monthStart(hoje);
  const suffix = monthSuffix(month, current);
  // D-UI-8: `?detalhe=<id>` abre o lançamento ao lado da lista (a partir de 1024px; abaixo, no lugar dela)
  const detailId = str(sp[DETAIL_PARAM]);
  // os filtros vivem na URL: cada opção é um link que troca só o seu parâmetro (e fecha o painel: o item aberto
  // pode não estar mais na lista filtrada)
  const params = Object.fromEntries(
    Object.entries(sp).flatMap(([k, v]) =>
      typeof v === 'string' && v !== '' && k !== DETAIL_PARAM ? [[k, v]] : [],
    ),
  );
  const hrefWith = (key: string, value?: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    const qs = next.toString();
    return qs ? `/lancamentos?${qs}` : '/lancamentos';
  };
  const chip = (key: string, current: string | undefined, all: string, choices: [string, string][]) => ({
    value: choices.find(([v]) => v === current)?.[1],
    options: [
      { label: all, href: hrefWith(key), active: current === undefined },
      ...choices.map(([v, label]) => ({ label, href: hrefWith(key, v), active: v === current })),
    ],
  });

  // UX-5: os 3 filtros mais usados à vista; Meio, De quem é e Quem lançou reunidos em "Mais filtros"
  const primaryChips = [
    {
      label: 'Tipo',
      ...chip('tipo', filters.kind, 'Receitas e despesas', [
        ['EXPENSE', 'Despesas'],
        ['INCOME', 'Receitas'],
      ]),
    },
    {
      label: 'Situação',
      ...chip('status', filters.status, 'Todas', [
        ['POSTED', 'Pagos'],
        ['PENDING', 'A pagar ou receber'],
      ]),
    },
    {
      label: 'Categoria',
      ...chip(
        'categoria',
        filters.categoryId,
        'Todas as categorias',
        categories
          .map((c) => ({
            c,
            label: categoryLabel(c.name, categories.find((p) => p.id === c.parentId)?.name ?? null),
          }))
          .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'))
          .map(({ c, label }): [string, string] => [
            c.id,
            c.kind === 'INCOME' && categories.some((o) => o.kind === 'EXPENSE' && o.name === c.name)
              ? `${label} (receita)`
              : label,
          ]),
      ),
    },
  ];
  const secondaryGroups = [
    {
      label: 'Meio',
      ...chip(
        'meio',
        filters.paymentMethod,
        'Todos os meios',
        ACCOUNT_PAYMENT_METHODS.map((m): [string, string] => [m, PAYMENT_METHOD_LABEL[m] ?? m]),
      ),
    },
    // EDU-107: com 1 pessoa os filtros de pessoa somem; com quem saiu, só ele aparece (com o sufixo)
    ...(filterPeople(people).length > 0
      ? [
          {
            label: 'De quem é',
            ...chip('dequem', filters.beneficiary, 'De qualquer um', [
              ...(hasCouple(people) ? ([['casal', 'Do casal']] as [string, string][]) : []),
              ...filterPeople(people).map((u): [string, string] => [u.id, `De ${personName(people, u.id)}`]),
            ]),
          },
          {
            label: 'Quem lançou',
            ...chip('lancou', filters.createdBy, 'Qualquer um', [
              ...filterPeople(people).map((u): [string, string] => [
                u.id,
                `Lançado por ${personName(people, u.id)}`,
              ]),
            ]),
          },
        ]
      : []),
  ];

  const activeFilters = Object.entries(filters).filter(([k, v]) => k !== 'month' && v !== undefined).length;
  const mesParam = toMonthParam(month);
  const clearHref = `/lancamentos?mes=${mesParam}`;
  const returnTo = `/lancamentos?${new URLSearchParams(params)}`;
  const listHref = `/lancamentos${withDetail(params, null)}`;
  const paneHref = detailId ? `/lancamentos${withDetail(params, detailId)}` : listHref;
  // abaixo de 1024px, com o painel aberto (link direto, iPad girado), o detalhe ocupa a tela no lugar da lista
  const listOnlyWide = detailId ? 'hidden lg:block' : undefined;

  return (
    <div className="space-y-5">
      <PageHeader title="Lançamentos" />

      {summary && (
        <div className={listOnlyWide}>
          <EntriesSummary summary={summary} suffix={suffix} />
        </div>
      )}

      <div className={cn('space-y-2.5', listOnlyWide)}>
        <form method="get" role="search" className="relative">
          {Object.entries(params)
            .filter(([k]) => k !== 'q')
            .map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            name="q"
            aria-label="Buscar descrição"
            placeholder="Buscar descrição"
            defaultValue={filters.q}
            className="pl-9"
          />
        </form>
        <div className="flex flex-wrap items-center gap-2" aria-label="Filtros">
          {primaryChips.map((c) => (
            <FilterChip key={c.label} label={c.label} value={c.value} options={c.options} />
          ))}
          <MoreFilters groups={secondaryGroups} />
          {activeFilters > 0 && (
            <Link
              href={clearHref}
              className="inline-flex min-h-11 shrink-0 items-center rounded-md px-2 text-sm font-semibold underline decoration-rule-strong underline-offset-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-2"
            >
              Limpar filtros
            </Link>
          )}
        </div>
        {activeFilters > 0 && (
          <p className="text-meta text-muted-foreground">
            O resumo acima é do mês inteiro; a lista segue os filtros.
          </p>
        )}
      </div>

      <div
        className={cn(
          detailId &&
            'lg:grid lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start lg:gap-5 xl:grid-cols-[minmax(0,1fr)_24rem] xl:gap-6 2xl:grid-cols-[minmax(0,1fr)_26rem]',
        )}
      >
        <div className={cn('min-w-0', listOnlyWide)}>
          <EntrySplitList activeId={detailId}>
            <EntryList
              entries={entries}
              people={people}
              today={hoje}
              returnTo={returnTo}
              month={month}
              viewerId={session?.user?.id}
              table
              hasFilters={activeFilters > 0}
              clearHref={clearHref}
              activeId={detailId}
            />
          </EntrySplitList>
        </div>
        {detailId && (
          // não é diálogo: os atalhos N, /, [ e ] seguem valendo com o painel aberto; rolagem própria abaixo do topo;
          // a folga de 4px (-m-1 p-1) é para o `overflow` não cortar o anel de foco
          <aside
            aria-label="Detalhe do lançamento"
            data-testid="entry-detail-pane"
            className="min-w-0 lg:sticky lg:top-[calc(3.5rem+1rem+env(safe-area-inset-top))] lg:-m-1 lg:max-h-[calc(100dvh-5.5rem-env(safe-area-inset-top))] lg:overflow-y-auto lg:overscroll-contain lg:p-1"
          >
            <DetailErrorBoundary key={detailId} closeHref={listHref}>
              <Suspense key={detailId} fallback={<EntryDetailSkeleton />}>
                <EntryDetailPane
                  db={db}
                  id={detailId}
                  listHref={listHref}
                  paneHref={paneHref}
                  people={people}
                />
              </Suspense>
            </DetailErrorBoundary>
          </aside>
        )}
      </div>
    </div>
  );
}
