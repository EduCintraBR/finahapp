import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AnticipationForm, PurchaseEditForm, RefundForm } from '@/components/cards/plan-forms';
import { ActionButton } from '@/components/forms/action-button';
import { DetailColumns } from '@/components/layout/detail-columns';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { SheetAction } from '@/components/ui/sheet-action';
import { Tag, type TagTone } from '@/components/ui/tag';
import { getPeople, getServiceCtx } from '@/server/session';
import { getPlanDetail } from '@/db/queries/cards';
import { listCategories } from '@/db/queries/lookups';
import { INVOICE_STATE_LABEL } from '@/domain/card/invoices';
import { formatPercent } from '@/domain/card/store-credit';
import { compareDates, formatDateBR, formatMonthLabel, today } from '@/domain/dates';
import { personName } from '@/domain/people';
import { cn } from '@/lib/utils';
import { deletePurchaseAction } from '../../actions';

export const metadata: Metadata = { title: 'Compra' };

const PLAN_STATUS: Record<string, { label: string; tone: TagTone }> = {
  ACTIVE: { label: 'Ativa', tone: 'open' },
  FINISHED: { label: 'Quitada', tone: 'paid' },
  CANCELLED: { label: 'Cancelada', tone: 'neutral' },
  FULLY_ANTICIPATED: { label: 'Antecipada', tone: 'paid' },
};
const ITEM_STATUS: Record<string, string> = { ANTICIPATED: 'antecipada', CANCELLED: 'cancelada' };

export default async function PlanPage({ params }: PageProps<'/cartoes/compras/[planId]'>) {
  const { planId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(planId)) notFound();
  const ctx = await getServiceCtx();
  const { db } = ctx;
  const hoje = today();
  const [d, people] = await Promise.all([getPlanDetail(db, planId, hoje), getPeople(ctx)]);
  if (!d) notFound();
  const { plan, purchase, card } = d;
  const categories = await listCategories(db, { alsoIds: [purchase.categoryId] });
  const installments = d.items.filter((i) => i.kind === 'INSTALLMENT');
  const others = d.items.filter((i) => i.kind !== 'INSTALLMENT');
  const active = plan.status === 'ACTIVE';
  const invoiceOptions = d.invoices
    .filter((i) => i.id)
    .map((i) => ({
      id: i.id!,
      label: `${formatMonthLabel(i.referenceMonth)} (${INVOICE_STATE_LABEL[i.state].toLowerCase()})`,
      open: compareDates(hoje, i.closingDate) < 0,
    })); // em ordem: a 1ª aberta é a fatura atual (padrão do crédito/antecipação)
  const anticipatable = installments
    .filter((i) => i.status === 'ACTIVE' && !i.invoiceClosed)
    .map((i) => ({
      id: i.id,
      number: i.installmentNumber!,
      amountCents: i.amountCents,
      monthLabel: formatMonthLabel(i.referenceMonth),
    }));
  const deletable =
    d.anticipations.length === 0 &&
    d.refunds.length === 0 &&
    d.items.every((i) => i.kind === 'INSTALLMENT' && i.status === 'ACTIVE' && !i.invoiceClosed);

  // linha do tempo: cada parcela com marca Concreto (cheio = aconteceu, amarelo = atual, contorno = futura, vermelho = atrasada)
  const stateOf = new Map(d.invoices.filter((i) => i.id).map((i) => [i.id!, i.state]));
  const currentInvoiceId = invoiceOptions.find((i) => i.open)?.id;
  const step = (i: (typeof d.items)[number]) => {
    if (i.status !== 'ACTIVE') return { tone: 'muted', label: ITEM_STATUS[i.status] ?? '' } as const;
    const st = stateOf.get(i.invoiceId);
    if (st === 'PAID') return { tone: 'done', label: 'paga' } as const;
    if (st === 'OVERDUE') return { tone: 'late', label: 'fatura atrasada' } as const;
    if (st === 'CLOSED') return { tone: 'due', label: 'fatura fechada, a pagar' } as const;
    if (i.invoiceId === currentInvoiceId) return { tone: 'now', label: 'fatura atual' } as const;
    return { tone: 'next', label: 'futura' } as const;
  };
  const MARK = {
    done: 'bg-foreground border-foreground',
    late: 'bg-destructive border-destructive',
    due: 'bg-card border-foreground',
    now: 'bg-accent-fill border-foreground',
    next: 'bg-card border-input',
    muted: 'bg-muted border-rule-strong',
  } as const;
  const statusInfo = PLAN_STATUS[plan.status] ?? { label: plan.status, tone: 'neutral' as TagTone };
  const actionClass = 'h-auto min-h-11 px-3 py-2 text-sm leading-snug whitespace-normal';

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader title={purchase.description} back={{ href: `/cartoes/${card.id}`, label: card.name }} />

      <DetailColumns
        aside={
          <>
            <section aria-label="Resumo da compra" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone={statusInfo.tone}>{statusInfo.label}</Tag>
                {purchase.source === 'ONBOARDING' && <Tag tone="neutral">parcelamento antigo</Tag>}
                {purchase.source === 'RECURRING' && <Tag tone="neutral">assinatura</Tag>}
                {purchase.source === 'BOT' && <Tag tone="neutral">pelo bot (antigo)</Tag>}
              </div>
              <Amount
                cents={plan.totalAmountCents}
                className="block text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%] sm:text-figure-xl"
              />
              <p className="text-sm text-muted-foreground">
                {plan.installmentCount === 1 ? 'À vista' : `${plan.installmentCount}x`}, comprado em{' '}
                {formatDateBR(plan.purchaseDate)}, {d.categoryName}, por{' '}
                {personName(people, d.purchase.createdByUserId, d.createdByName)}
              </p>
              {d.interest && plan.originalAmountCents !== null && (
                <dl
                  data-testid="purchase-interest"
                  className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 border-t pt-3 text-sm"
                >
                  <dt className="text-muted-foreground">Valor da compra</dt>
                  <dd className="text-right">
                    <Amount cents={plan.originalAmountCents} />
                  </dd>
                  <dt className="text-muted-foreground">Acréscimo (juros)</dt>
                  <dd className="text-right tabular-nums">
                    <Amount cents={d.interest.extraCents} />, {formatPercent(d.interest.percent)}
                  </dd>
                  {d.interest.monthlyRate !== null && (
                    <>
                      <dt className="text-muted-foreground">Taxa equivalente</dt>
                      <dd className="text-right tabular-nums">
                        ~{formatPercent(d.interest.monthlyRate)} ao mês
                      </dd>
                    </>
                  )}
                </dl>
              )}
            </section>

            {/* ações em botões de ≥ 44px que abrem painel */}
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-1">
              {active && plan.installmentCount > 1 && (
                <SheetAction label="Antecipar parcelas" money className={actionClass}>
                  <AnticipationForm
                    planId={planId}
                    count={plan.installmentCount}
                    options={anticipatable}
                    invoices={invoiceOptions}
                    today={hoje}
                  />
                </SheetAction>
              )}
              {plan.status !== 'CANCELLED' && (
                <SheetAction label="Estorno / devolução" money className={actionClass}>
                  <RefundForm planId={planId} invoices={invoiceOptions} today={hoje} />
                </SheetAction>
              )}
              <SheetAction
                label="Editar"
                title="Editar compra"
                money={deletable || card.kind === 'STORE_CREDIT'}
                className={actionClass}
              >
                <div className="space-y-4">
                  <PurchaseEditForm
                    planId={planId}
                    categories={categories}
                    people={people}
                    defaults={{
                      description: purchase.description,
                      categoryId: purchase.categoryId ?? '',
                      beneficiaryUserId: purchase.beneficiaryUserId,
                      notes: purchase.notes,
                      amountCents: plan.totalAmountCents,
                      ...(card.kind === 'STORE_CREDIT' ? { originalCents: plan.originalAmountCents } : {}),
                    }}
                    amountEditable={deletable}
                  />
                  {deletable ? (
                    <ActionButton
                      action={deletePurchaseAction}
                      fields={{ id: planId, cardId: card.id }}
                      variant="destructive"
                      label="Excluir compra"
                      confirm={{
                        title: 'Excluir esta compra?',
                        description:
                          'Todas as parcelas saem das faturas e o limite é liberado. Fica registrado no histórico.',
                        confirmLabel: 'Excluir',
                      }}
                    />
                  ) : (
                    <p className="text-meta text-muted-foreground">
                      Valor e parcelas não mudam depois de cobrados: para desfazer, use Estorno.
                    </p>
                  )}
                </div>
              </SheetAction>
            </div>

            {(d.anticipations.length > 0 || d.refunds.length > 0) && (
              <section aria-label="Histórico" className="space-y-2 rounded-lg border bg-card p-4">
                <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Histórico</h2>
                <div className="space-y-2 text-sm">
                  {d.anticipations.map((a) => (
                    <p key={a.id}>
                      {formatDateBR(a.anticipationDate)}, antecipou {a.installmentsCount} parcela(s): bruto{' '}
                      <Amount cents={a.grossAmountCents} />, pago <Amount cents={a.paidAmountCents} /> (
                      {a.settlement === 'ON_INVOICE' ? 'na fatura' : 'avulso'}), economia{' '}
                      <Amount cents={a.discountCents} className="font-medium text-income" />
                    </p>
                  ))}
                  {d.refunds.map((r) => (
                    <p key={r.id}>
                      {formatDateBR(r.refundDate)},{' '}
                      {r.mode === 'CANCEL_PURCHASE' ? 'compra cancelada' : 'estorno'} de{' '}
                      <Amount cents={r.amountCents} />
                      {r.reason && `, ${r.reason}`}
                    </p>
                  ))}
                </div>
              </section>
            )}
          </>
        }
      >
        <section
          aria-label={plan.installmentCount === 1 ? 'Fatura' : 'Parcelas'}
          className="overflow-hidden rounded-lg border bg-card"
        >
          <header className="flex min-h-12 items-center border-b px-4">
            <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">
              {plan.installmentCount === 1 ? 'Fatura' : 'Parcelas'}
            </h2>
          </header>
          <ol aria-label={plan.installmentCount === 1 ? 'Fatura' : 'Parcelas'} className="divide-y">
            {[...installments, ...others].map((i, idx, all) => {
              const st = step(i);
              const inactive = i.status !== 'ACTIVE';
              return (
                <li key={i.id} className="relative">
                  {/* trilho da linha do tempo */}
                  {idx < all.length - 1 && (
                    <span aria-hidden className="absolute top-9 bottom-0 left-[1.35rem] w-px bg-border" />
                  )}
                  <Link
                    href={`/cartoes/faturas/${i.invoiceId}`}
                    className="relative flex min-h-16 items-center gap-3 px-4 py-2.5 text-sm transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60 pointer-fine:min-h-13"
                  >
                    <span
                      aria-hidden
                      className={cn('size-3 shrink-0 rounded-[2px] border-2', MARK[st.tone])}
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div
                        className={cn(
                          'text-base font-[550]',
                          inactive && 'text-muted-foreground line-through',
                        )}
                      >
                        {i.kind === 'INSTALLMENT'
                          ? `${i.installmentNumber}/${plan.installmentCount}`
                          : i.description}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-meta text-muted-foreground">
                        <span>
                          fatura de {formatMonthLabel(i.referenceMonth)}
                          {st.label && ','}
                        </span>
                        {st.label && (
                          <span
                            className={cn(
                              st.tone === 'now' && 'font-semibold text-foreground',
                              st.tone === 'late' && 'font-semibold text-destructive',
                            )}
                          >
                            {st.label}
                          </span>
                        )}
                      </div>
                    </div>
                    <Amount
                      cents={Math.abs(i.amountCents)}
                      direction={i.amountCents < 0 ? 'in' : undefined}
                      className={cn(
                        'shrink-0 text-base font-medium',
                        inactive && 'text-muted-foreground line-through',
                      )}
                    />
                  </Link>
                </li>
              );
            })}
          </ol>
        </section>
      </DetailColumns>
    </div>
  );
}
