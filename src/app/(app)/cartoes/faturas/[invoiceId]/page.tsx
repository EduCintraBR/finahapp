import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Plus, Undo2 } from 'lucide-react';
import { auth } from '@/auth';
import { InvoiceStateBadge, LimitBar } from '@/components/cards/card-summary';
import { buildCycle } from '@/components/cards/cycle';
import { CycleRuler } from '@/components/cards/cycle-ruler';
import { InvoiceDatesForm, PayInvoiceDialog } from '@/components/cards/invoice-forms';
import { CategoryIcon } from '@/components/categories/category-icon';
import { dayLabel } from '@/components/dates/day-label';
import { ActionButton } from '@/components/forms/action-button';
import { DetailColumns } from '@/components/layout/detail-columns';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { SheetAction } from '@/components/ui/sheet-action';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import { getPeople, getServiceCtx } from '@/server/session';
import { getPrimaryAccount } from '@/db/queries/accounts';
import { getInvoiceDetail, listCardSummaries } from '@/db/queries/cards';
import { compareDates, formatDateBR, formatMonthLabel, parseISODate, today } from '@/domain/dates';
import { personName } from '@/domain/people';
import { PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { cn } from '@/lib/utils';
import { removePaymentAction } from '../../actions';

export const metadata: Metadata = { title: 'Fatura' };

const ITEM_KIND_LABEL: Record<string, string> = {
  ANTICIPATION: 'Antecipação',
  REFUND_CREDIT: 'Estorno',
  ADJUSTMENT: 'Ajuste',
};
const ITEM_STATUS_LABEL: Record<string, string> = { ANTICIPATED: 'Antecipada', CANCELLED: 'Cancelada' };

export default async function InvoicePage({ params }: PageProps<'/cartoes/faturas/[invoiceId]'>) {
  const { invoiceId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) notFound();
  const hoje = today();
  const ctx = await getServiceCtx();
  const { db } = ctx;
  const [d, session, account, people] = await Promise.all([
    getInvoiceDetail(db, invoiceId, hoje),
    auth(),
    getPrimaryAccount(db),
    getPeople(ctx),
  ]);
  if (!d) notFound();
  const { card, summary: inv, items, payments } = d;
  // D98: na fatura atual em aberto o pagamento é um adiantamento; na fechada, "Pagar fatura"; nas futuras, nada
  const current = d.isCurrentOpenInvoice;
  const canAdvance = current && inv.remainingCents > 0;
  const canPay = inv.state !== 'OPEN' && inv.remainingCents > 0;
  const anyAdvance = payments.some((p) => p.isAdvance);
  const viewerId = session?.user?.id;
  const label = `${card.name}, ${formatMonthLabel(inv.referenceMonth)}`;
  // do dia mais novo para o mais antigo, como a tela de lançamentos
  const byDay = new Map<string, typeof items>();
  for (const i of items) byDay.set(i.postingDate, [...(byDay.get(i.postingDate) ?? []), i]);
  const groups = [...byDay].sort(([a], [b]) => compareDates(b, a));
  const closingEditable = compareDates(hoje, inv.closingDate) < 0;
  // crediário (D73): o vencimento pode valer também para as faturas seguintes (fatura paga não entra)
  const storeCredit =
    card.kind === 'STORE_CREDIT' && card.closeBeforeDays !== null && inv.state !== 'PAID'
      ? { closeBeforeDays: card.closeBeforeDays }
      : undefined;

  const cycle = buildCycle({
    state: inv.state,
    previousClosingDate: d.previousClosingDate,
    closingDate: inv.closingDate,
    dueDate: inv.dueDate,
    today: hoje,
  });
  const overpaid = inv.paidCents > inv.totalCents && inv.totalCents >= 0;
  const withYear = (date: string) => parseISODate(date).year !== parseISODate(hoje).year;
  const payAction = canAdvance || canPay;
  // EDU-41: o limite de hoje (a mesma conta de /cartoes), só onde há o que decidir; cartão arquivado vem vazio
  const [limit] = payAction || current ? await listCardSummaries(db, hoje, { cardId: card.id }) : [];
  const showLimit = limit && limit.limitTotalCents !== null && limit.availableCents !== null;

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader
        title={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>Fatura de {formatMonthLabel(inv.referenceMonth)}</span>
            <InvoiceStateBadge state={inv.state} />
          </span>
        }
        back={{ href: `/cartoes/${card.id}`, label: card.name }}
      />

      <DetailColumns
        aside={
          <>
            <section aria-label="Resumo da fatura" className="space-y-5">
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">{current ? 'Total até agora' : 'Total'}</p>
                <Amount
                  cents={inv.totalCents}
                  className="block text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%] sm:text-figure-xl"
                />
                {inv.totalCents < 0 && (
                  <p className="text-sm text-muted-foreground">Fatura credora: nada a pagar.</p>
                )}
              </div>

              <CycleRuler cycle={cycle} />

              {/* pago (ou adiantado) e quanto falta lado a lado, separados por fio */}
              <div className="grid grid-cols-2 divide-x border-y">
                <div className="space-y-1 py-3 pr-4">
                  <p className="text-sm text-muted-foreground">{current ? 'Adiantado' : 'Pago'}</p>
                  <Amount
                    cents={inv.paidCents}
                    className="text-lg font-semibold"
                    data-testid="invoice-paid"
                  />
                </div>
                <div className="space-y-1 py-3 pl-4">
                  <p className="text-sm text-muted-foreground">
                    {overpaid ? 'Pago a mais' : current ? 'Falta pagar (até agora)' : 'Falta pagar'}
                  </p>
                  <Amount
                    cents={overpaid ? inv.paidCents - inv.totalCents : inv.remainingCents}
                    className={cn(
                      'text-lg font-semibold',
                      inv.remainingCents > 0 && inv.state === 'OVERDUE' && 'text-destructive',
                    )}
                    data-testid="invoice-remaining"
                  />
                </div>
              </div>

              {(payAction || current) && (
                // UX-4: lado a lado em 375px (cabem sem cortar, com 44px); no aside do desktop empilha
                <div className={cn('grid gap-3', payAction && current && 'grid-cols-2 lg:grid-cols-1')}>
                  {payAction && (
                    <PayInvoiceDialog
                      invoiceId={invoiceId}
                      label={label}
                      amountCents={inv.remainingCents}
                      today={hoje}
                      additionalHolder={card.isAdditional ? card.holderName : null}
                      triggerClassName="h-auto min-h-11 w-full py-2 text-center leading-snug whitespace-normal"
                      advance={
                        canAdvance && account
                          ? {
                              remainingCents: inv.remainingCents,
                              closingDate: inv.closingDate,
                              openingBalanceDate: account.openingBalanceDate,
                            }
                          : undefined
                      }
                    />
                  )}
                  {/* D99: só na fatura atual em aberto (nunca em fechada, atrasada, paga ou futura) */}
                  {current && (
                    <Button
                      asChild
                      variant="outline"
                      className="h-auto min-h-11 w-full py-2 text-center leading-snug whitespace-normal"
                    >
                      <Link href={`/lancamentos/novo?tipo=cartao&cartao=${card.id}&fatura=${invoiceId}`}>
                        <Plus aria-hidden /> Lançar compra
                      </Link>
                    </Button>
                  )}
                </div>
              )}

              {/* EDU-42: depois dos botões, que não mudam de lugar; sem limite cadastrado, nada no lugar */}
              {showLimit && (
                <div className="space-y-2 border-t pt-4" data-testid="invoice-limit">
                  <p className="text-sm text-muted-foreground">
                    {card.kind === 'STORE_CREDIT' ? 'Limite do crediário hoje' : 'Limite do cartão hoje'}
                  </p>
                  <LimitBar s={limit} />
                </div>
              )}
            </section>

            {payments.length > 0 && (
              <section aria-labelledby="pagamentos" className="space-y-3">
                <h2 id="pagamentos" className="text-[1.1875rem] font-semibold tracking-[-0.01em]">
                  {anyAdvance ? 'Pagamentos e adiantamentos' : 'Pagamentos'}
                </h2>
                <ul className="divide-y overflow-hidden rounded-lg border bg-card">
                  {payments.map((p) => (
                    <li key={p.id} className="flex min-h-16 items-center gap-3 py-2 pr-2 pl-4">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-baseline gap-x-4 font-medium tabular-nums">
                          <span>{formatDateBR(p.date!).slice(0, 5)}</span>
                          <Amount cents={p.amountCents} />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
                          <Tag tone="paid">{p.isAdvance ? 'Adiantado' : 'Pago'}</Tag>
                          <span>
                            {PAYMENT_METHOD_LABEL[p.paymentMethod]}, por{' '}
                            {personName(people, p.createdById, p.createdByName)}
                          </span>
                        </div>
                      </div>
                      {/* UX-12: "Desfazer" com rótulo visível e alvo de 44px */}
                      <ActionButton
                        action={removePaymentAction}
                        fields={{ id: p.id }}
                        label="Desfazer"
                        icon={<Undo2 aria-hidden />}
                        showLabel
                        confirm={
                          p.isAdvance
                            ? {
                                title: 'Desfazer este adiantamento?',
                                description:
                                  'O valor volta para o saldo da conta e para o que falta pagar desta fatura. Se houve aporte para cobri-lo, ele é desfeito junto.',
                                confirmLabel: 'Desfazer adiantamento',
                              }
                            : {
                                title: 'Desfazer este pagamento?',
                                description:
                                  'O valor volta para o saldo da conta e para o que falta pagar desta fatura. Se houve aporte para cobri-lo, ele é desfeito junto.',
                                confirmLabel: 'Desfazer pagamento',
                              }
                        }
                      />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <SheetAction
              label={
                storeCredit ? 'Corrigir o vencimento desta fatura' : 'O banco mudou as datas desta fatura?'
              }
              title={storeCredit ? 'Vencimento da fatura' : 'Datas da fatura'}
              description={
                storeCredit
                  ? 'O cálculo automático pode errar por um dia. Mudar o fechamento realoca as compras afetadas.'
                  : 'Mudar o fechamento realoca as compras afetadas.'
              }
              variant="ghost"
              className="-ml-2 w-auto text-muted-foreground underline decoration-rule-strong underline-offset-4"
            >
              <InvoiceDatesForm
                invoiceId={invoiceId}
                closingDate={inv.closingDate}
                dueDate={inv.dueDate}
                closingEditable={closingEditable}
                storeCredit={storeCredit}
              />
            </SheetAction>
          </>
        }
      >
        <section aria-labelledby="itens" className="space-y-3">
          <div className="flex min-h-11 items-baseline justify-between gap-3">
            <h2 id="itens" className="text-[1.1875rem] font-semibold tracking-[-0.01em]">
              Itens
            </h2>
            {items.length > 0 && (
              <span className="text-meta text-muted-foreground">
                {items.length} {items.length === 1 ? 'item' : 'itens'}
              </span>
            )}
          </div>
          {items.length === 0 ? (
            <div className="rounded-lg border bg-card">
              <EmptyState>Nenhum item nesta fatura.</EmptyState>
            </div>
          ) : (
            <div className="space-y-4">
              {groups.map(([date, dayItems]) => {
                const active = dayItems.filter((i) => i.status === 'ACTIVE');
                const heading = dayLabel(date, { withYear: withYear(date) });
                return (
                  <section key={date} aria-label={heading}>
                    {/* o total do dia só com mais de um item (com um só, repetiria o valor da linha) */}
                    <div className="flex items-baseline justify-between gap-3 py-2">
                      <h3 className="text-sm font-semibold text-muted-foreground">{heading}</h3>
                      {dayItems.length > 1 && (
                        <Amount
                          cents={active.reduce((sum, i) => sum + i.amountCents, 0)}
                          className="shrink-0 text-meta font-medium text-muted-foreground"
                        />
                      )}
                    </div>
                    <ul className="divide-y overflow-hidden rounded-lg border bg-card">
                      {dayItems.map((i) => {
                        const inactive = i.status !== 'ACTIVE';
                        const parcel =
                          i.installmentNumber && i.installmentCount && i.installmentCount > 1
                            ? `${i.installmentNumber}/${i.installmentCount}`
                            : null;
                        const facts = [
                          i.categoryName,
                          viewerId &&
                            i.createdById &&
                            i.createdById !== viewerId &&
                            `lançado por ${personName(people, i.createdById, i.createdByName)}`,
                        ].filter(Boolean);
                        const row = (
                          <>
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
                              <CategoryIcon name={i.categoryIcon} />
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span
                                className={cn(
                                  'line-clamp-2 text-base font-[550] break-words',
                                  inactive && 'text-muted-foreground line-through',
                                )}
                              >
                                {i.description}
                              </span>
                              {(parcel || facts.length > 0 || ITEM_KIND_LABEL[i.kind] || inactive) && (
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
                                  {/* fora do título, que corta em 2 linhas: a parcela fica sempre à vista */}
                                  {parcel && (
                                    <span className="rounded-sm border border-rule-strong px-1 font-medium text-foreground tabular-nums">
                                      {parcel}
                                    </span>
                                  )}
                                  {facts.length > 0 && <span>{facts.join(', ')}</span>}
                                  {ITEM_KIND_LABEL[i.kind] && (
                                    <Tag tone="neutral">{ITEM_KIND_LABEL[i.kind]}</Tag>
                                  )}
                                  {inactive && <Tag tone="neutral">{ITEM_STATUS_LABEL[i.status]}</Tag>}
                                </span>
                              )}
                            </span>
                            <Amount
                              cents={Math.abs(i.amountCents)}
                              direction={i.amountCents < 0 ? 'in' : undefined}
                              className={cn(
                                'shrink-0 text-base font-medium whitespace-nowrap',
                                inactive && 'text-muted-foreground line-through',
                              )}
                            />
                          </>
                        );
                        const rowClass = 'flex min-h-16 items-center gap-3 px-4 py-2.5';
                        return (
                          <li key={i.id}>
                            {i.planId ? (
                              <Link
                                href={`/cartoes/compras/${i.planId}`}
                                className={cn(
                                  rowClass,
                                  'transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60 pointer-fine:min-h-13',
                                )}
                              >
                                {row}
                              </Link>
                            ) : (
                              <div className={rowClass}>{row}</div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </section>
      </DetailColumns>
    </div>
  );
}
