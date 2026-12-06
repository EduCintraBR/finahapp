import type { Metadata } from 'next';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { auth } from '@/auth';
import { EntriesSummary } from '@/components/entries/entries-summary';
import { EntryList } from '@/components/entries/entry-list';
import { MoreFilters } from '@/components/entries/more-filters';
import { monthSuffix } from '@/components/layout/month-link';
import { PageHeader } from '@/components/layout/page-header';
import { FilterChip } from '@/components/ui/filter-chip';
import { Input } from '@/components/ui/input';
import { getDb } from '@/db/client';
import { listEntries, type EntryFilters } from '@/db/queries/entries';
import { listCategories, listUsers } from '@/db/queries/lookups';
import { cashSummary } from '@/db/queries/reports';
import { categoryLabel } from '@/domain/categories';
import { monthStart, today, toMonthParam } from '@/domain/dates';
import { ACCOUNT_PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { resolveMonth } from '@/lib/month';
import { ensureOccurrences } from '@/server/ensure-occurrences';

export const metadata: Metadata = { title: 'Lançamentos' };

const str = (v: string | string[] | undefined) => (typeof v === 'string' && v !== '' ? v : undefined);
const oneOf = <T extends string>(v: string | undefined, allowed: readonly T[]) =>
  allowed.includes(v as T) ? (v as T) : undefined;
const uuidOrUndefined = (v: string | undefined) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);

export default async function EntriesPage({ searchParams }: PageProps<'/lancamentos'>) {
  await ensureOccurrences();
  const sp = await searchParams;
  const month = await resolveMonth(searchParams);
  const db = getDb();
  const hoje = today();

  const filters: EntryFilters = {
    month,
    kind: oneOf(str(sp.tipo), ['INCOME', 'EXPENSE'] as const),
    status: oneOf(str(sp.status), ['POSTED', 'PENDING'] as const),
    categoryId: uuidOrUndefined(str(sp.categoria)),
    paymentMethod: oneOf(str(sp.meio), ACCOUNT_PAYMENT_METHODS),
    createdBy: uuidOrUndefined(str(sp.lancou)),
    beneficiary: str(sp.dequem) === 'casal' ? 'casal' : uuidOrUndefined(str(sp.dequem)),
    q: str(sp.q)?.slice(0, 100),
  };
  const [session, entries, categories, users, summary] = await Promise.all([
    auth(),
    // D72: os atrasados de antes que ainda pedem baixa entram no mês (a lista bate com o A pagar / A receber)
    listEntries(db, { ...filters, overdueAsOf: filters.status === 'POSTED' ? undefined : hoje }),
    listCategories(db, { includeArchived: true }),
    listUsers(db),
    cashSummary(db, month, hoje),
  ]);

  const current = monthStart(hoje);
  const suffix = monthSuffix(month, current);
  // os filtros vivem na URL: cada opção é um link que troca só o seu parâmetro
  const params = Object.fromEntries(
    Object.entries(sp).flatMap(([k, v]) => (typeof v === 'string' && v !== '' ? [[k, v]] : [])),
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
      ...chip('status', filters.status, 'Pagos e a pagar', [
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
    {
      label: 'De quem é',
      ...chip('dequem', filters.beneficiary, 'De qualquer um', [
        ['casal', 'Do casal'],
        ...users.map((u): [string, string] => [u.id, `De ${u.name}`]),
      ]),
    },
    {
      label: 'Quem lançou',
      ...chip(
        'lancou',
        filters.createdBy,
        'Qualquer um',
        users.map((u) => [u.id, `Lançado por ${u.name}`]),
      ),
    },
  ];

  const activeFilters = Object.entries(filters).filter(([k, v]) => k !== 'month' && v !== undefined).length;
  const mesParam = toMonthParam(month);
  const clearHref = `/lancamentos?mes=${mesParam}`;
  const returnTo = `/lancamentos?${new URLSearchParams(params)}`;

  return (
    <div className="space-y-5">
      <PageHeader title="Lançamentos" />

      {summary && <EntriesSummary summary={summary} suffix={suffix} />}

      <div className="space-y-2.5">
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
              className="inline-flex min-h-11 shrink-0 items-center rounded-md px-2 text-sm font-semibold underline decoration-rule-strong underline-offset-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent"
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

      <EntryList
        entries={entries}
        today={hoje}
        returnTo={returnTo}
        month={month}
        viewerId={session?.user?.id}
        table
        hasFilters={activeFilters > 0}
        clearHref={clearHref}
      />
    </div>
  );
}
