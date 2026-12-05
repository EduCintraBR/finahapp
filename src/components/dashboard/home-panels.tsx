import Link from 'next/link';
import { CreditCard, Landmark, ShoppingBag, Utensils } from 'lucide-react';
import { LEVEL_LABEL } from '@/components/budgets/budget-bar';
import { CategoryIcon } from '@/components/categories/category-icon';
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
import { formatDateBR, formatMonthShort } from '@/domain/dates';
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
 */
export function CardRow({ s, fallbackHref }: { s: CardMonthView; fallbackHref: string }) {
  const store = s.card.kind === 'STORE_CREDIT';
  // crediário sem ciclo ativo (D73): ainda não há fatura
  const idle = store && s.isCurrentMonth && !s.currentInvoice.id;
  const shown = idle ? null : s.isCurrentMonth ? s.currentInvoice : s.monthInvoice;
  const unpaid = s.isCurrentMonth ? s.unpaidClosed[0] : undefined;
  const Icon = store ? ShoppingBag : CreditCard;
  return (
    <ListRow
      href={shown?.id ? `/cartoes/faturas/${shown.id}` : fallbackHref}
      icon={<Icon />}
      title={s.card.name}
      detail={[
        s.card.isAdditional && 'adicional',
        store && 'crediário',
        shown
          ? `fatura de ${formatMonthShort(shown.referenceMonth)} ${INVOICE_STATE_LABEL[shown.state].toLowerCase()}, vence ${formatDateBR(shown.dueDate).slice(0, 5)}`
          : idle
            ? 'nenhuma fatura em aberto'
            : `sem fatura em ${formatMonthShort(s.viewMonth)}`,
        unpaid && (
          <Tag key="unpaid" tone={unpaid.state === 'OVERDUE' ? 'late' : 'neutral'}>
            Fatura {formatMonthShort(unpaid.referenceMonth)}{' '}
            {unpaid.state === 'OVERDUE' ? 'atrasada' : 'fechada'}: falta {formatBRL(unpaid.remainingCents)}
          </Tag>
        ),
        s.availableCents !== null && (
          <span key="limit" className="whitespace-nowrap">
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
  );
}

/**
 * Um orçamento na Início (D79): nome, a situação em `Tag` quando foge do normal ("Perto do limite" sem amarelo; o
 * "Passou" fica no fio, e a barra é que vai para o perigo), o gasto e o limite com centavos e o `Meter` quadrado.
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
            {line.level !== 'ok' && <Tag tone="neutral">{LEVEL_LABEL[line.level]}</Tag>}
          </span>
          <span className="text-meta text-muted-foreground">
            <Amount cents={line.spentCents} className="text-foreground" /> de{' '}
            <Amount cents={line.limitCents} />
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
      className={cn(c.ended && 'opacity-70')}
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
      value={<Amount cents={c.totalBalanceCents} className="font-semibold" />}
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
export function RecentRow({ e, href, viewerId }: { e: EntryRow; href: string; viewerId?: string }) {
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
      detail={[formatDateBR(e.date).slice(0, 5), e.categoryName]}
      value={<Amount cents={e.amountCents} direction={directionOf(e.kind)} />}
    />
  );
}
