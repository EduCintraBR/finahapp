import Link from 'next/link';
import { Repeat } from 'lucide-react';
import { CategoryIcon } from '@/components/categories/category-icon';
import { dayLabel } from '@/components/dates/day-label';
import { DueTag } from '@/components/entries/pending-list';
import { Amount, directionOf } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import type { EntryRow } from '@/db/queries/entries';
import { isScheduled } from '@/domain/account/rules';
import { compareDates, formatDateBR, parseISODate, type ISODate } from '@/domain/dates';
import { KIND_LABEL, PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { cn } from '@/lib/utils';

/** Situação só quando foge do normal: pago na data é o caso comum e não ganha selo (UX §6.2, UX-8). */
function StatusTags({ e, today }: { e: EntryRow; today: ISODate }) {
  const scheduled = isScheduled(e, today);
  const income = e.kind === 'INCOME';
  if (e.status === 'PENDING') {
    const due = e.dueDate ? <DueTag dueDate={e.dueDate} today={today} /> : null;
    const isOverdueOrToday = e.dueDate !== null && compareDates(e.dueDate, today) <= 0;
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
        {!isOverdueOrToday && <Tag tone="open">{income ? 'A receber' : 'A pagar'}</Tag>}
        {due}
      </span>
    );
  }
  if (scheduled) {
    return <Tag tone="open">Agendado para {formatDateBR(e.postedDate!).slice(0, 5)}</Tag>;
  }
  if (e.status === 'CANCELLED') return <Tag tone="neutral">Cancelado</Tag>;
  if (e.status === 'ANTICIPATED') return <Tag tone="neutral">Substituída por pagamento anterior</Tag>;
  if (e.anticipatesId) return <Tag tone="paid">Paga antes do vencimento</Tag>;
  return null;
}

/**
 * Colunas da tabela de lançamentos guiadas por container query (@container, DESIGN.md §6 e D-UI-8):
 * - < 42rem (celular ou lista estreita ao lado do detalhe): linhas planas Concreto;
 * - 42rem–58rem (iPad retrato 820px): ícone · Descrição (+ categoria) · Meio · Situação · Valor;
 * - ≥ 58rem (iPad paisagem 1180px e desktop 1440px): ícone · Descrição · Categoria · Meio · De quem · Situação · Valor.
 */
const TABLE_COLS =
  '@[42rem]:grid @[42rem]:grid-cols-[2rem_minmax(0,1fr)_6.5rem_11.5rem_7.5rem] @[42rem]:items-center @[42rem]:gap-x-3 @[58rem]:grid-cols-[2rem_minmax(0,1fr)_8.5rem_8.5rem_5.5rem_11.5rem_7.5rem] @[58rem]:gap-x-4';

/** Cabeçalho da tabela de lançamentos (minúsculas, sem caixa alta espaçada — Hallmark Gate 67). */
function TableHeader() {
  return (
    <div
      aria-hidden
      className={cn('hidden px-4 pb-1 text-meta font-medium text-muted-foreground', TABLE_COLS)}
    >
      <span />
      <span>Descrição</span>
      <span className="hidden @[58rem]:block">Categoria</span>
      <span>Meio</span>
      <span className="hidden @[58rem]:block">De quem</span>
      <span>Situação</span>
      <span className="text-right">Valor</span>
    </div>
  );
}

/**
 * Linha de lançamento Concreto (DESIGN.md §8): quadrado vazado de 32px com o ícone da categoria (e inicial de quem
 * lançou num quadrado de 18px quando foi outra pessoa), título em até 2 linhas, metadados em 13px separados por
 * vírgula (nunca " · ") e valor em `<Amount>` (pendente em `ink-2` tracejado, sem `opacity-60`).
 */
export function EntryRowItem({
  e,
  today,
  href,
  viewerId,
  showDate = false,
  table = false,
}: {
  e: EntryRow;
  today: ISODate;
  href: string;
  viewerId?: string;
  /** fora da lista agrupada por dia (ex.: histórico do fixo), a data vai na linha */
  showDate?: boolean;
  /** quando o contêiner atinge 42rem, vira linha de tabela */
  table?: boolean;
}) {
  const pending = e.status === 'PENDING';
  const inactive = e.status === 'CANCELLED' || e.status === 'ANTICIPATED';
  const by =
    viewerId && e.createdById !== viewerId && e.createdByName
      ? { initial: e.createdByName.slice(0, 1).toUpperCase(), name: e.createdByName }
      : undefined;
  const category = e.categoryName ?? KIND_LABEL[e.kind];
  const method = PAYMENT_METHOD_LABEL[e.paymentMethod];
  const mobileFacts = [
    showDate && formatDateBR(e.date),
    category,
    method,
    e.beneficiaryName && `de ${e.beneficiaryName}`,
  ].filter(Boolean);
  const status = <StatusTags e={e} today={today} />;

  return (
    <Link
      href={href}
      data-entry-id={e.id}
      className={cn(
        'flex min-h-16 min-w-0 items-center gap-3 px-4 py-2.5 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60 pointer-fine:min-h-13',
        table && TABLE_COLS,
      )}
    >
      <span className="relative flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
        <CategoryIcon name={e.categoryIcon} />
        {by && (
          <span
            role="img"
            aria-label={`Lançado por ${by.name}`}
            className="absolute -right-1.5 -bottom-1.5 flex size-[18px] items-center justify-center rounded-[2px] bg-foreground text-[0.625rem] leading-none font-semibold text-background"
          >
            {by.initial}
          </span>
        )}
      </span>

      <span className={cn('flex min-w-0 flex-1 flex-col gap-0.5', table && '@[42rem]:contents')}>
        <span className={cn('min-w-0', table && '@[42rem]:col-start-2')}>
          <span className="line-clamp-2 text-base font-[550] break-words">
            {e.description}
            {e.recurringTemplateId && (
              <Repeat
                className="ml-1.5 inline size-3.5 align-[-0.125em] text-muted-foreground"
                aria-label="Fixo"
              />
            )}
          </span>
          {/* no iPad retrato (42–58rem) a categoria fica logo sob a descrição, liberando largura para ela */}
          {table && (
            <span className="hidden truncate text-meta text-muted-foreground @[42rem]:block @[58rem]:hidden">
              {category}
              {e.beneficiaryName ? `, de ${e.beneficiaryName}` : ''}
            </span>
          )}
        </span>

        <span className={cn('text-meta text-muted-foreground', table && '@[42rem]:hidden')}>
          {mobileFacts.join(', ')}
        </span>

        {table && (
          <>
            <span className="hidden truncate text-sm @[58rem]:col-start-3 @[58rem]:block">{category}</span>
            <span className="hidden truncate text-sm text-muted-foreground @[42rem]:col-start-3 @[42rem]:block @[58rem]:col-start-4">
              {method}
            </span>
            <span className="hidden truncate text-sm text-muted-foreground @[58rem]:col-start-5 @[58rem]:block">
              {e.beneficiaryName ?? 'Casal'}
              {by && <span className="block text-meta">por {by.name}</span>}
            </span>
          </>
        )}

        <span
          className={cn(
            'empty:hidden',
            table && '@[42rem]:col-start-4 @[42rem]:empty:block @[58rem]:col-start-6',
          )}
        >
          {status}
        </span>
      </span>

      <Amount
        cents={e.amountCents}
        direction={directionOf(e.kind)}
        pending={pending}
        className={cn(
          'shrink-0 text-base font-medium whitespace-nowrap',
          table && '@[42rem]:col-start-5 @[42rem]:text-right @[58rem]:col-start-7',
          inactive && 'text-muted-foreground line-through',
        )}
      />
    </Link>
  );
}

const CARRIED = 'carried';

/** Soma líquida do dia (só lançamentos ativos: exclui cancelados e substituídos), exibida com ≥ 2 itens (UX §7.2). */
function dayNetCents(items: EntryRow[]): number | null {
  const active = items.filter((e) => e.status !== 'CANCELLED' && e.status !== 'ANTICIPATED');
  if (active.length < 2) return null;
  return active.reduce((sum, e) => sum + (e.kind === 'INCOME' ? e.amountCents : -e.amountCents), 0);
}

/**
 * Extrato agrupado por dia (D-UI-7, UX §7.2). Com `month`, os pendentes com data antes dele (atrasados que
 * acompanham o mês, D72) vêm primeiro, num grupo só. Cabeçalho de dia preso, opaco (sem backdrop-blur) e sem " · ".
 */
export function EntryList({
  entries,
  today,
  returnTo,
  month,
  viewerId,
  table = false,
  hasFilters = false,
  clearHref,
}: {
  entries: EntryRow[];
  today: ISODate;
  returnTo: string;
  month?: ISODate;
  viewerId?: string;
  /** a partir de 42rem do contêiner, mostra como tabela */
  table?: boolean;
  /** lista filtrada: ajusta o texto do estado vazio */
  hasFilters?: boolean;
  clearHref?: string;
}) {
  if (entries.length === 0) {
    return (
      <div className="rounded-lg border bg-card">
        <EmptyState
          action={
            hasFilters && clearHref ? (
              <Button asChild variant="outline">
                <Link href={clearHref}>Limpar filtros</Link>
              </Button>
            ) : (
              <Button asChild variant="outline">
                <Link href="/lancamentos/novo">Lançar despesa</Link>
              </Button>
            )
          }
        >
          {hasFilters ? 'Nenhum lançamento com esses filtros.' : 'Nenhum lançamento neste mês.'}
        </EmptyState>
      </div>
    );
  }

  const groups = new Map<string, EntryRow[]>();
  const carried = month ? entries.filter((e) => compareDates(e.date, month) < 0) : [];
  if (carried.length > 0) {
    groups.set(
      CARRIED,
      [...carried].sort((a, b) => compareDates(a.date, b.date)),
    );
  }
  for (const e of entries) {
    if (month && compareDates(e.date, month) < 0) continue;
    groups.set(e.date, [...(groups.get(e.date) ?? []), e]);
  }

  const currentYear = parseISODate(today).year;
  const label = (key: string) =>
    key === CARRIED
      ? 'De meses anteriores, sem baixa'
      : dayLabel(key, { withYear: parseISODate(key).year !== currentYear });
  const qs = `?voltar=${encodeURIComponent(returnTo)}`;

  return (
    <div className="@container space-y-4">
      {table && <TableHeader />}
      {[...groups].map(([key, items]) => {
        const heading = label(key);
        const dayNet = key === CARRIED ? null : dayNetCents(items);
        return (
          <section key={key} aria-label={heading}>
            <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-10 flex items-baseline justify-between gap-3 bg-background py-2">
              <h2
                className={cn(
                  'text-sm font-semibold',
                  key === CARRIED ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {heading}
              </h2>
              {dayNet !== null && (
                <Amount
                  cents={Math.abs(dayNet)}
                  direction={dayNet > 0 ? 'in' : dayNet < 0 ? 'out' : undefined}
                  className="shrink-0 text-meta font-medium text-muted-foreground"
                />
              )}
            </div>
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">
              {items.map((e) => (
                <li key={e.id}>
                  <EntryRowItem
                    e={e}
                    today={today}
                    href={`/lancamentos/${e.id}${qs}`}
                    viewerId={viewerId}
                    table={table}
                  />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
