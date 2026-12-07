import Link from 'next/link';
import { ChevronRight, CreditCard, Landmark, ShoppingBag, Utensils } from 'lucide-react';
import { LEVEL_LABEL } from '@/components/budgets/budget-bar';
import { CategoryIcon } from '@/components/categories/category-icon';
import { entryMarks } from '@/components/entries/entry-marks';
import { Amount, directionOf } from '@/components/money/amount';
import { ListRow } from '@/components/ui/list-row';
import { Meter } from '@/components/ui/meter';
import { Tag } from '@/components/ui/tag';
import type { BenefitCardView } from '@/db/queries/benefits';
import type { BudgetLine } from '@/db/queries/budgets';
import type { CardMonthView } from '@/db/queries/cards';
import type { EntryRow } from '@/db/queries/entries';
import type { LoanView } from '@/db/queries/loans';
import { INVOICE_STATE_LABEL } from '@/domain/card/invoices';
import { formatDateBR, formatMonthShort, type ISODate } from '@/domain/dates';
import { formatBRL } from '@/domain/money';
import { cn } from '@/lib/utils';

/**
 * Seção da Início (DESIGN.md §5): título de seção (19px) com, à direita, um total ou o atalho "Ver todos", e o
 * conteúdo logo abaixo, numa folha. É uma região nomeada pelo título (leitor de tela e testes acham pelo nome).
 */
export function HomeSection({
  title,
  aside,
  action,
  className,
  children,
}: {
  title: string;
  /** destaque à direita do título (ex.: o total dos Pendentes) */
  aside?: React.ReactNode;
  action?: { href: string; label: string };
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className={cn('flex min-w-0 flex-col gap-3', className)}>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">{title}</h2>
        {aside}
        {action && (
          <Link
            href={action.href}
            className="-mr-2 inline-flex min-h-11 shrink-0 items-center rounded-md px-2 text-sm font-semibold underline decoration-rule-strong underline-offset-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent"
          >
            {action.label}
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

/** Folha de grupo (borda de 1px, raio de 8px, sem sombra). */
export function Sheet({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('overflow-hidden rounded-lg border bg-card', className)} {...props} />;
}

/**
 * Um cartão de crédito na Início (UX-2): a linha abre direto a fatura que importa (a atual no mês atual, a do mês
 * escolhido em outro mês; sem fatura, a tela do cartão). Mostra o total dessa fatura, o vencimento e o limite livre.
 * Cada fatura fechada ainda por pagar ganha uma linha própria logo abaixo, que abre essa fatura: Tag curta com a
 * situação ("dez/26 fechada", "dez/26 atrasada") e, fora dela, "falta pagar R$ X, vence dd/mm".
 */
export function CardRow({
  s,
  fallbackHref,
  today,
}: {
  s: CardMonthView;
  fallbackHref: string;
  today: ISODate;
}) {
  const store = s.card.kind === 'STORE_CREDIT';
  // crediário sem ciclo ativo (D73): ainda não há fatura
  const idle = store && s.isCurrentMonth && !s.currentInvoice.id;
  const shown = idle ? null : s.isCurrentMonth ? s.currentInvoice : s.monthInvoice;
  const unpaidList = s.isCurrentMonth ? s.unpaidClosed.filter((u) => Boolean(u.id)) : [];
  const Icon = store ? ShoppingBag : CreditCard;
  return (
    <>
      <ListRow
        href={shown?.id ? `/cartoes/faturas/${shown.id}` : fallbackHref}
        icon={<Icon />}
        title={s.card.name}
        // as linhas das faturas fechadas continuam este cartão: sem fio entre o cartão e a primeira
        className={cn(unpaidList.length > 0 && 'border-b-0')}
        detail={[
          s.card.isAdditional && 'adicional',
          store && 'crediário',
          ...(shown
            ? shown.state === 'OVERDUE'
              ? [
                  <Tag key="late" tone="late">
                    {formatMonthShort(shown.referenceMonth)} atrasada
                  </Tag>,
                  `venceu ${formatDateBR(shown.dueDate).slice(0, 5)}`,
                ]
              : [
                  `fatura de ${formatMonthShort(shown.referenceMonth)} ${INVOICE_STATE_LABEL[shown.state].toLowerCase()}`,
                  shown.dueDate === today && shown.remainingCents > 0 ? (
                    <Tag key="today" tone="today">
                      Vence hoje
                    </Tag>
                  ) : (
                    `vence ${formatDateBR(shown.dueDate).slice(0, 5)}`
                  ),
                ]
            : [idle ? 'nenhuma fatura em aberto' : `sem fatura em ${formatMonthShort(s.viewMonth)}`]),
          s.availableCents !== null && (
            <span key="limit" className={cn('whitespace-nowrap', s.availableCents < 0 && 'text-destructive')}>
              disponível {formatBRL(s.availableCents)}
            </span>
          ),
        ]}
        value={
          <Amount
            cents={shown?.totalCents ?? 0}
            className={cn('font-semibold', !shown && 'text-muted-foreground')}
          />
        }
      />
      {unpaidList.map((unpaid, idx) => (
        <li key={unpaid.id} className={cn('flex', idx < unpaidList.length - 1 && 'border-b-0')}>
          <Link
            href={`/cartoes/faturas/${unpaid.id}`}
            data-testid="card-unpaid-invoice"
            className="ml-8 flex min-h-11 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 border-l border-rule-strong py-2 pr-4 pl-6 text-meta text-muted-foreground transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
          >
            {/* fora de ordem (lista de links do leitor de tela), o link diz de qual cartão é a fatura */}
            <span className="sr-only">{s.card.name}, fatura </span>
            <Tag tone={unpaid.state === 'OVERDUE' ? 'late' : 'neutral'}>
              {formatMonthShort(unpaid.referenceMonth)} {unpaid.state === 'OVERDUE' ? 'atrasada' : 'fechada'}
            </Tag>
            <span className="whitespace-nowrap">falta pagar {formatBRL(unpaid.remainingCents)},</span>
            {unpaid.dueDate === today ? (
              <Tag tone="today">Vence hoje</Tag>
            ) : (
              <span className="whitespace-nowrap">
                {unpaid.state === 'OVERDUE' ? 'venceu' : 'vence'} {formatDateBR(unpaid.dueDate).slice(0, 5)}
              </span>
            )}
            <ChevronRight className="ml-auto size-4 shrink-0" aria-hidden />
          </Link>
        </li>
      ))}
    </>
  );
}

/**
 * Um orçamento na Início (D79): nome, a situação em `Tag` quando foge do normal ("Perto do limite" sem amarelo; o
 * "Passou" em vermelho, como a barra), o gasto e o limite com centavos, quanto falta ou passou e o `Meter` quadrado.
 */
export function BudgetRow({ line, href }: { line: BudgetLine; href: string }) {
  const over = line.level === 'over';
  return (
    <li>
      <Link
        href={href}
        className="flex flex-col gap-2 px-4 py-3 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
      >
        <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-[550]">{line.name}</span>
            {line.level !== 'ok' && <Tag tone={over ? 'late' : 'neutral'}>{LEVEL_LABEL[line.level]}</Tag>}
          </span>
          <span className="text-meta text-muted-foreground">
            <Amount cents={line.spentCents} className="text-foreground" /> de{' '}
            <Amount cents={line.limitCents} />,{' '}
            {over ? (
              <span className="font-medium text-destructive">
                passou <Amount cents={-line.remainingCents} />
              </span>
            ) : (
              <>
                falta <Amount cents={line.remainingCents} className="text-foreground" />
              </>
            )}
          </span>
        </span>
        <Meter
          value={line.spentCents}
          max={line.limitCents}
          over={over}
          label={`${formatBRL(line.spentCents)} de ${formatBRL(line.limitCents)}, ${line.percent}%`}
        />
      </Link>
    </li>
  );
}

/** Cartão de benefícios numa linha: saldo total e o de cada carteira. */
export function BenefitRow({ c, href }: { c: BenefitCardView; href: string }) {
  return (
    <ListRow
      href={href}
      icon={<Utensils />}
      title={c.name}
      detail={[
        c.wallets.map((w) => `${w.name} ${formatBRL(w.balanceCents)}`).join(', ') || c.issuer,
        c.ended
          ? 'encerrado'
          : c.endMonth
            ? `encerra em ${formatMonthShort(c.endMonth)}`
            : c.nextCreditDate
              ? `crédito ${formatDateBR(c.nextCreditDate).slice(0, 5)}`
              : null,
      ]}
      value={
        <Amount
          cents={c.totalBalanceCents}
          className={cn('font-semibold', c.ended && 'text-muted-foreground')}
        />
      }
    />
  );
}

/** Empréstimo numa linha: o que falta pagar, as parcelas pagas e a próxima. */
export function LoanRow({ l, href }: { l: LoanView; href: string }) {
  const s = l.summary;
  return (
    <ListRow
      href={href}
      icon={<Landmark />}
      title={l.name}
      detail={[
        `${s.paidCount} de ${l.installmentCount} parcelas pagas`,
        s.nextDueDate && `próxima ${formatDateBR(s.nextDueDate).slice(0, 5)}`,
        s.overdueCount > 0 && (
          <Tag key="late" tone="late">
            {s.overdueCount} atrasada{s.overdueCount > 1 ? 's' : ''}
          </Tag>
        ),
      ]}
      value={<Amount cents={s.remainingCents} className="font-semibold" />}
    />
  );
}

/** Últimos lançamentos (já pagos): a descrição, o dia e a categoria; o valor com sinal à direita. */
export function RecentRow({
  e,
  href,
  today,
  viewerId,
}: {
  e: EntryRow;
  href: string;
  today: ISODate;
  viewerId?: string;
}) {
  const by =
    viewerId && e.createdById !== viewerId && e.createdByName
      ? { initial: e.createdByName.slice(0, 1).toUpperCase(), name: e.createdByName }
      : undefined;
  return (
    <ListRow
      href={href}
      icon={<CategoryIcon name={e.categoryIcon} />}
      by={by}
      title={e.description}
      detail={[formatDateBR(e.date).slice(0, 5), e.categoryName, ...entryMarks(e, today)]}
      value={<Amount cents={e.amountCents} direction={directionOf(e.kind)} />}
    />
  );
}
