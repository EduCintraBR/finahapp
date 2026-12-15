import Link from 'next/link';
import { Repeat } from 'lucide-react';
import { CategoryIcon } from '@/components/categories/category-icon';
import { dayLabel } from '@/components/dates/day-label';
import { DueTag } from '@/components/entries/pending-list';
import { dayTotal } from './day-total';
import { Amount, directionOf } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import type { EntryRow } from '@/db/queries/entries';
import { isScheduled } from '@/domain/account/rules';
import { compareDates, formatDateBR, parseISODate, type ISODate } from '@/domain/dates';
import { beneficiaryLabel, hasCouple, type People, personName } from '@/domain/people';
import { KIND_LABEL, PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { cn } from '@/lib/utils';

/** Situação só quando foge do normal: pago na data é o caso comum e não ganha selo (UX §6.2, UX-8). */
function StatusTags({ e, today }: { e: EntryRow; today: ISODate }) {
  const scheduled = isScheduled(e, today);
  const income = directionOf(e.kind) === 'in';
  if (e.status === 'PENDING') {
    const due = e.dueDate ? <DueTag dueDate={e.dueDate} today={today} income={income} /> : null;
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
  // a data do pagamento só vem no detalhe ("Substituída pelo pagamento de dd/mm"); a lista não consulta a outra linha
  if (e.status === 'ANTICIPATED') return <Tag tone="neutral">Substituída pelo pagamento</Tag>;
  if (e.anticipatesId) return <Tag tone="paid">Paga antes do vencimento</Tag>;
  return null;
}

/**
 * Colunas da tabela de lançamentos guiadas por container query (@container, DESIGN.md §6 e D-UI-8):
 * - < 42rem (celular ou lista estreita ao lado do detalhe): linhas planas Concreto;
 * - 42rem–58rem (iPad retrato 820px): ícone · Descrição (+ categoria, meio e de quem embaixo) · Situação · Valor;
 * - ≥ 58rem (iPad paisagem 1180px e desktop 1440px): ícone · Descrição · Categoria · Meio · De quem · Situação · Valor.
 * Com 1 pessoa (EDU-107) não há coluna "De quem": o nome de quem saiu vai numa linha sob a descrição.
 */
const TABLE_BASE =
  '@[42rem]:grid @[42rem]:grid-cols-[2rem_minmax(0,1fr)_11.5rem_7.5rem] @[42rem]:items-center @[42rem]:gap-x-3 @[58rem]:gap-x-4';
const TABLE_COLS = `${TABLE_BASE} @[58rem]:grid-cols-[2rem_minmax(0,1fr)_8.5rem_8.5rem_5.5rem_11.5rem_7.5rem]`;
/** com alguém que saiu, "De quem" alarga para `Nome (saiu da Família)` caber em 3 linhas */
const TABLE_COLS_LEFT = `${TABLE_BASE} @[58rem]:grid-cols-[2rem_minmax(0,1fr)_8.5rem_8.5rem_7.5rem_11.5rem_7.5rem]`;
const TABLE_COLS_SOLO = `${TABLE_BASE} @[58rem]:grid-cols-[2rem_minmax(0,1fr)_8.5rem_8.5rem_11.5rem_7.5rem]`;

const tableCols = (p: People) =>
  !hasCouple(p) ? TABLE_COLS_SOLO : p.left.length > 0 ? TABLE_COLS_LEFT : TABLE_COLS;

/** Cabeçalho da tabela de lançamentos (minúsculas, sem caixa alta espaçada — Hallmark Gate 67). */
function TableHeader({ people }: { people: People }) {
  const column = hasCouple(people);
  return (
    <div
      aria-hidden
      className={cn('hidden px-4 pb-1 text-meta font-medium text-muted-foreground', tableCols(people))}
    >
      <span />
      <span>Descrição</span>
      <span className="hidden @[58rem]:block">Categoria</span>
      <span className="hidden @[58rem]:block">Meio</span>
      {column && <span className="hidden @[58rem]:block">De quem</span>}
      <span>Situação</span>
      <span className="text-right">Valor</span>
    </div>
  );
}

/** Título com o ícone de fixo preso à última palavra: quando o título quebra, o ícone não cai sozinho na linha. */
function Title({ text, recurring }: { text: string; recurring: boolean }) {
  if (!recurring) return text;
  const cut = text.trimEnd().lastIndexOf(' ');
  return (
    <>
      {text.slice(0, cut + 1)}
      <span className="whitespace-nowrap">
        {text.slice(cut + 1).trimEnd()}
        <Repeat className="ml-1.5 inline size-3.5 align-[-0.125em] text-muted-foreground" aria-label="Fixo" />
      </span>
    </>
  );
}

/**
 * Linha de lançamento Concreto (DESIGN.md §8): quadrado vazado de 32px com o ícone da categoria (e inicial de quem
 * lançou num quadrado de 18px quando foi outra pessoa), título em até 2 linhas, metadados em 13px separados por
 * vírgula (nunca " · ") e valor em `<Amount>` (pendente em `ink-2` tracejado, sem `opacity-60`).
 */
export function EntryRowItem({
  e,
  people,
  today,
  href,
  viewerId,
  showDate = false,
  table = false,
  hideRecurring = false,
  active = false,
}: {
  e: EntryRow;
  /** pessoas da Família da sessão (EDU-107): "Casal" e a coluna "De quem" só com 2 ativas */
  people: People;
  today: ISODate;
  href: string;
  viewerId?: string;
  /** fora da lista agrupada por dia (ex.: histórico do fixo), a data vai na linha */
  showDate?: boolean;
  /** quando o contêiner atinge 42rem, vira linha de tabela */
  table?: boolean;
  /** histórico de um fixo: todas as linhas são do fixo, então o ícone não diz nada */
  hideRecurring?: boolean;
  /** aberto no painel ao lado (D-UI-8): fio de 3px à esquerda e fundo, nunca só cor */
  active?: boolean;
}) {
  const pending = e.status === 'PENDING';
  const inactive = e.status === 'CANCELLED' || e.status === 'ANTICIPATED';
  const by =
    viewerId && e.createdById !== viewerId && e.createdByName
      ? {
          initial: e.createdByName.slice(0, 1).toUpperCase(),
          name: personName(people, e.createdById, e.createdByName),
        }
      : undefined;
  const column = hasCouple(people);
  // sem pessoa não escreve "de …" na linha; com 1 pessoa, só o nome de quem saiu
  const of = e.beneficiaryId ? beneficiaryLabel(people, e.beneficiaryId, e.beneficiaryName) : null;
  const category = e.categoryName ?? KIND_LABEL[e.kind];
  const method = PAYMENT_METHOD_LABEL[e.paymentMethod];
  const mobileFacts = [showDate && formatDateBR(e.date), category, method, of && `de ${of}`].filter(Boolean);
  const status = <StatusTags e={e} today={today} />;

  return (
    <Link
      href={href}
      data-entry-id={e.id}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'flex min-h-16 min-w-0 items-center gap-3 px-4 py-2.5 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60 pointer-fine:min-h-13',
        table && tableCols(people),
        active && 'border-l-[3px] border-l-nav-indicator bg-muted/50 pl-[13px]',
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
            <Title text={e.description} recurring={e.recurringTemplateId !== null && !hideRecurring} />
          </span>
          {/* no iPad retrato (42–58rem) a categoria fica logo sob a descrição, liberando largura para ela */}
          {table && (
            <span className="hidden text-meta break-words text-muted-foreground @[42rem]:block @[58rem]:hidden">
              {category}, {method}
              {of ? `, de ${of}` : ''}
            </span>
          )}
          {table && !column && of && (
            <span className="hidden text-meta break-words text-muted-foreground @[58rem]:block">de {of}</span>
          )}
        </span>

        <span className={cn('text-meta text-muted-foreground', table && '@[42rem]:hidden')}>
          {mobileFacts.join(', ')}
        </span>

        {table && (
          <>
            <span className="hidden truncate text-sm @[58rem]:col-start-3 @[58rem]:block">{category}</span>
            <span className="hidden truncate text-sm text-muted-foreground @[58rem]:col-start-4 @[58rem]:block">
              {method}
            </span>
            {column && (
              <span className="hidden text-sm break-words text-muted-foreground @[58rem]:col-start-5 @[58rem]:block">
                {of ?? 'Casal'}
                {/* lançado por quem é o "de quem": a célula já diz "(saiu da Família)", o "por" não repete */}
                {by && (
                  <span className="block text-meta">
                    por {e.createdById === e.beneficiaryId ? e.createdByName : by.name}
                  </span>
                )}
              </span>
            )}
          </>
        )}

        <span
          className={cn(
            'empty:hidden',
            table && '@[42rem]:col-start-3 @[42rem]:empty:block',
            table && (column ? '@[58rem]:col-start-6' : '@[58rem]:col-start-5'),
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
          table && '@[42rem]:col-start-4 @[42rem]:text-right',
          table && (column ? '@[58rem]:col-start-7' : '@[58rem]:col-start-6'),
          inactive && 'text-muted-foreground line-through',
        )}
      />
    </Link>
  );
}

const CARRIED = 'carried';

function DayAmount({ cents, pending = false }: { cents: number; pending?: boolean }) {
  return (
    <Amount
      cents={Math.abs(cents)}
      direction={cents > 0 ? 'in' : cents < 0 ? 'out' : undefined}
      pending={pending}
    />
  );
}

/**
 * Extrato agrupado por dia (D-UI-7, UX §7.2). Com `month`, os pendentes com data antes dele (atrasados que
 * acompanham o mês, D72) vêm primeiro, num grupo só. Cabeçalho de dia preso, opaco (sem backdrop-blur) e sem " · ".
 */
export function EntryList({
  entries,
  people,
  today,
  returnTo,
  month,
  viewerId,
  table = false,
  hasFilters = false,
  clearHref,
  activeId,
}: {
  entries: EntryRow[];
  people: People;
  today: ISODate;
  returnTo: string;
  month?: ISODate;
  viewerId?: string;
  /** a partir de 42rem do contêiner, mostra como tabela */
  table?: boolean;
  /** lista filtrada: ajusta o texto do estado vazio */
  hasFilters?: boolean;
  clearHref?: string;
  /** lançamento aberto no painel ao lado (D-UI-8) */
  activeId?: string;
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
      {table && <TableHeader people={people} />}
      {[...groups].map(([key, items]) => {
        const heading = label(key);
        const total = key === CARRIED ? null : dayTotal(items, today);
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
              {total && (
                <span className="flex shrink-0 flex-wrap items-baseline justify-end gap-x-2 text-meta font-medium text-muted-foreground">
                  {total.realized !== null && (
                    <span title="Líquido do dia">
                      <span className="sr-only">Líquido do dia: </span>
                      <DayAmount cents={total.realized} />
                    </span>
                  )}
                  {total.planned !== null && (
                    <span
                      title="Previsto do dia, com o que ainda vai pagar ou receber"
                      className="font-normal"
                    >
                      previsto <DayAmount cents={total.planned} pending />
                    </span>
                  )}
                </span>
              )}
            </div>
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">
              {items.map((e) => (
                <li key={e.id}>
                  <EntryRowItem
                    e={e}
                    people={people}
                    today={today}
                    href={`/lancamentos/${e.id}${qs}`}
                    viewerId={viewerId}
                    table={table}
                    active={e.id === activeId}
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
