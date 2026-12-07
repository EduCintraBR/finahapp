import Link from 'next/link';
import { CreditCard, ShoppingBag } from 'lucide-react';
import { Amount } from '@/components/money/amount';
import { Meter } from '@/components/ui/meter';
import { Tag, type TagTone } from '@/components/ui/tag';
import type { CardMonthView, CardSummary, InvoiceSummary } from '@/db/queries/cards';
import { INVOICE_STATE_LABEL } from '@/domain/card/invoices';
import { formatDateBR, formatMonthLabel, formatMonthShort, type ISODate } from '@/domain/dates';
import { formatBRL } from '@/domain/money';
import { cn } from '@/lib/utils';

const STATE_TONE: Record<InvoiceSummary['state'], TagTone> = {
  OPEN: 'open',
  CLOSED: 'neutral',
  OVERDUE: 'late',
  PAID: 'paid',
};

/** Situação da fatura em `Tag` (DESIGN.md §8): aberta tracejada, fechada com fio, atrasada em vermelho, paga com o
 * quadrado cheio. O texto diz a situação; a cor só reforça. */
export function InvoiceStateBadge({ state }: { state: InvoiceSummary['state'] }) {
  return <Tag tone={STATE_TONE[state]}>{INVOICE_STATE_LABEL[state]}</Tag>;
}

/** Barra de limite (DESIGN.md §8): `Meter` quadrado em tinta (vermelho só se estourar o limite). No adicional sem
 * limite próprio, mostra só o comprometido. */
export function LimitBar({ s }: { s: CardSummary }) {
  if (s.limitTotalCents === null || s.availableCents === null) {
    return (
      <div className="space-y-0.5 text-sm">
        <div>
          <span className="text-muted-foreground">Comprometido </span>
          <Amount cents={s.committedCents} className="font-semibold" />
        </div>
        <span className="block text-meta text-muted-foreground">
          Limite compartilhado com {s.card.holderName ?? 'o titular'}
        </span>
      </div>
    );
  }
  const used = Math.max(0, s.committedCents);
  const pct =
    s.limitTotalCents > 0 ? Math.round((Math.min(used, s.limitTotalCents) * 100) / s.limitTotalCents) : 0;
  const over = s.availableCents < 0;
  const credit = s.availableCents > s.limitTotalCents;
  return (
    <div className="space-y-2">
      <Meter
        value={used}
        max={s.limitTotalCents}
        over={over}
        label={`Limite usado: ${pct}%, disponível ${formatBRL(s.availableCents)} de ${formatBRL(s.limitTotalCents)}`}
      />
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-meta text-muted-foreground">
        <span>
          Disponível{' '}
          <Amount
            cents={s.availableCents}
            className={cn('font-semibold text-foreground', over && 'text-destructive')}
          />
          {credit && <span className="ml-1 text-income">(crédito na fatura)</span>}
        </span>
        <span className="tabular-nums">de {formatBRL(s.limitTotalCents)}</span>
      </div>
    </div>
  );
}

/**
 * Cartão no mês escolhido no seletor (DESIGN.md §8, R3). No mês atual mostra a fatura aberta (a que acumula compras)
 * e, abaixo, a do próprio mês e todas as fechadas/atrasadas por pagar; em outro mês mostra a fatura daquele mês ou
 * "Sem fatura". O limite é sempre o de agora.
 */
export function CardSummaryCard({ s, href, today }: { s: CardMonthView; href: string; today: ISODate }) {
  const open = s.currentInvoice;
  const store = s.card.kind === 'STORE_CREDIT';
  // crediário sem ciclo ativo (D73): a "fatura atual" é só a que uma compra de hoje abriria
  const idle = store && s.isCurrentMonth && !open.id;
  const shown = idle ? null : s.isCurrentMonth ? open : s.monthInvoice;
  const Icon = store ? ShoppingBag : CreditCard;
  const unpaidIds = new Set(s.isCurrentMonth ? s.unpaidClosed.map((u) => u.id) : []);
  // a fatura do próprio mês quando diferente da aberta e já paga (as por pagar aparecem abaixo, sem duplicar)
  const alsoThisMonth =
    s.isCurrentMonth &&
    s.monthInvoice &&
    s.monthInvoice.referenceMonth !== open.referenceMonth &&
    !unpaidIds.has(s.monthInvoice.id)
      ? s.monthInvoice
      : null;
  const unpaidList = s.isCurrentMonth ? s.unpaidClosed : [];

  return (
    <Link
      href={href}
      className="flex min-w-0 flex-col gap-4 rounded-lg border bg-card p-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
            <Icon aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="truncate text-base font-semibold">{s.card.name}</div>
            {s.card.isAdditional && (
              <div className="text-meta text-muted-foreground">Adicional, titular {s.card.holderName}</div>
            )}
          </div>
        </div>
        {shown ? <InvoiceStateBadge state={shown.state} /> : <Tag tone="neutral">Sem fatura</Tag>}
      </div>

      {shown ? (
        <div className="space-y-1">
          <div className="text-meta text-muted-foreground">
            Fatura de {formatMonthLabel(shown.referenceMonth)}, fecha{' '}
            {formatDateBR(shown.closingDate).slice(0, 5)}, vence {formatDateBR(shown.dueDate).slice(0, 5)}
          </div>
          <Amount
            cents={shown.totalCents}
            className="block text-figure-m font-[650] tracking-[-0.02em] [font-stretch:108%]"
          />
          {shown.paidCents > 0 && shown.state !== 'PAID' && (
            <div className="text-meta text-muted-foreground">
              {shown.state === 'OPEN' ? 'Adiantado' : 'Pago'} {formatBRL(shown.paidCents)}, falta pagar{' '}
              {formatBRL(shown.remainingCents)}
            </div>
          )}
        </div>
      ) : idle ? (
        <div className="space-y-1">
          <div className="text-meta text-muted-foreground">Nenhuma fatura em aberto</div>
          <Amount
            cents={0}
            className="block text-figure-m font-[650] tracking-[-0.02em] text-muted-foreground [font-stretch:108%]"
          />
          <div className="text-meta text-muted-foreground">
            Comprando hoje, a fatura vence em {formatDateBR(open.dueDate)}.
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          <div className="text-meta text-muted-foreground">Fatura de {formatMonthLabel(s.viewMonth)}</div>
          <Amount
            cents={0}
            className="block text-figure-m font-[650] tracking-[-0.02em] text-muted-foreground [font-stretch:108%]"
          />
          <div className="text-meta text-muted-foreground">
            Nenhuma fatura lançada para {formatMonthLabel(s.viewMonth)} neste {store ? 'crediário' : 'cartão'}
            .
          </div>
        </div>
      )}

      {alsoThisMonth && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-meta">
          <span className="text-muted-foreground">
            Fatura de {formatMonthLabel(alsoThisMonth.referenceMonth)}
          </span>
          <span className="flex items-center gap-2">
            <Amount cents={alsoThisMonth.totalCents} className="font-semibold" />
            <InvoiceStateBadge state={alsoThisMonth.state} />
          </span>
        </div>
      )}

      {unpaidList.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          {unpaidList.map((u) => (
            <div
              key={u.id ?? u.referenceMonth}
              className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-muted-foreground"
            >
              <Tag tone={u.state === 'OVERDUE' ? 'late' : 'neutral'}>
                {formatMonthShort(u.referenceMonth)} {u.state === 'OVERDUE' ? 'atrasada' : 'fechada'}
              </Tag>
              <span className="whitespace-nowrap">
                falta pagar{' '}
                <strong className="font-semibold text-foreground">{formatBRL(u.remainingCents)}</strong>,
              </span>
              {u.dueDate === today ? (
                <Tag tone="today">Vence hoje</Tag>
              ) : (
                <span className="whitespace-nowrap">
                  {u.state === 'OVERDUE' ? 'venceu' : 'vence'} {formatDateBR(u.dueDate).slice(0, 5)}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="border-t pt-3">
        <LimitBar s={s} />
      </div>

      {s.activeInstallmentPlans > 0 && (
        <div className="text-meta text-muted-foreground">
          {s.activeInstallmentPlans} parcelamento{s.activeInstallmentPlans > 1 ? 's' : ''} ativo
          {s.activeInstallmentPlans > 1 ? 's' : ''}
          {s.lastInstallmentMonth && <>, última parcela em {formatMonthLabel(s.lastInstallmentMonth)}</>}
        </div>
      )}
    </Link>
  );
}
