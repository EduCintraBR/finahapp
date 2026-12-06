import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronRight, Plus } from 'lucide-react';
import { CardForm } from '@/components/cards/card-form';
import { InvoiceStateBadge, LimitBar } from '@/components/cards/card-summary';
import { PayInvoiceDialog } from '@/components/cards/invoice-forms';
import { ActionButton } from '@/components/forms/action-button';
import { DetailColumns } from '@/components/layout/detail-columns';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { ListRow } from '@/components/ui/list-row';
import { ScrollStrip } from '@/components/ui/scroll-strip';
import { SheetAction } from '@/components/ui/sheet-action';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import { getDb } from '@/db/client';
import { getPrimaryAccount } from '@/db/queries/accounts';
import { listCardInvoices, listCardPlans, listCardSummaries } from '@/db/queries/cards';
import {
  compareDates,
  formatDateBR,
  formatMonthLabel,
  formatMonthShort,
  monthStart,
  today,
} from '@/domain/dates';
import { formatBRL, formatDecimalBR } from '@/domain/money';
import { resolveMonth } from '@/lib/month';
import { cn } from '@/lib/utils';
import { archiveCardAction } from '../actions';

export const metadata: Metadata = { title: 'Cartão' };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default async function CardPage({ params, searchParams }: PageProps<'/cartoes/[id]'>) {
  const { id } = await params;
  const month = await resolveMonth(searchParams);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = getDb();
  const hoje = today();
  // UX-11 (exceção autorizada pelo CTO): getPrimaryAccount permite "Adiantar fatura" direto do bloco da fatura atual
  const [[s], invoices, plans, account] = await Promise.all([
    listCardSummaries(db, hoje, { cardId: id }),
    listCardInvoices(db, id, hoje),
    listCardPlans(db, id, hoje),
    getPrimaryAccount(db),
  ]);
  if (!s) notFound();
  const c = s.card;
  const store = c.kind === 'STORE_CREDIT';
  const viewing = month !== monthStart(hoje); // o mês do seletor, quando não é o atual
  const monthInvoice = invoices.find((i) => i.referenceMonth === month);
  const activePlans = plans.filter((p) => p.status === 'ACTIVE' && p.remainingCount > 0 && p.count > 1);
  // faixa de faturas: passadas à esquerda, a atual no meio (em destaque), futuras à direita
  // crediário sem ciclo ativo (D73): a fatura "atual" ainda não existe, não entra na faixa
  const timeline = [...invoices]
    .filter((i) => !store || i.id)
    .sort((a, b) => compareDates(a.referenceMonth, b.referenceMonth));
  // D73: juros embutidos nas compras do crediário (total − valor original), sem as canceladas
  const interestCents = plans
    .filter((p) => p.status !== 'CANCELLED' && p.original !== null)
    .reduce((sum, p) => sum + (p.total - p.original!), 0);
  const cur = s.currentInvoice;
  const currentRef = cur.referenceMonth;
  const focusRef = viewing && monthInvoice ? month : currentRef;
  const idle = store && !cur.id;
  // D98 + UX-11: adiantar só na fatura atual em aberto, com saldo a pagar > 0 e fatura materializada
  const canAdvance = Boolean(cur.id) && cur.state === 'OPEN' && cur.remainingCents > 0 && Boolean(account);
  const overpaid = cur.paidCents > cur.totalCents && cur.totalCents >= 0;
  const unpaidClosed = s.unpaidClosed.filter((u) => Boolean(u.id));
  const subtitle = store
    ? `Crediário, 1ª fatura vence ${c.firstDueDays} dias após a compra, fecha ${c.closeBeforeDays} dias antes do vencimento`
    : [
        c.issuer ?? 'Cartão',
        c.last4 && `final ${c.last4}`,
        `fecha dia ${c.closingDay}`,
        `vence dia ${c.dueDay}`,
        c.isAdditional && `adicional de ${c.holderName}`,
      ]
        .filter(Boolean)
        .join(', ');

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader title={c.name} description={subtitle} back={{ href: '/cartoes', label: 'Cartões' }} />

      <DetailColumns
        aside={
          <>
            {/* UX §5 / UX-11 / UX-12: fatura atual no topo com Adiantado, Falta pagar (até agora), Adiantar e Lançar compra */}
            <section
              aria-label="Fatura atual"
              data-testid="card-current-invoice"
              className="space-y-4 rounded-lg border bg-card p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold">
                  {idle ? 'Nenhuma fatura em aberto' : `Fatura de ${formatMonthLabel(cur.referenceMonth)}`}
                </h2>
                {idle ? <Tag tone="neutral">Sem fatura</Tag> : <InvoiceStateBadge state={cur.state} />}
              </div>

              <div className="space-y-1">
                {!idle && <p className="text-meta text-muted-foreground">Total até agora</p>}
                <Amount
                  cents={idle ? 0 : cur.totalCents}
                  className={cn(
                    'block text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%] sm:text-figure-xl',
                    idle && 'text-muted-foreground',
                  )}
                />
                <p className="text-meta text-muted-foreground">
                  {idle
                    ? `Comprando hoje, a fatura vence em ${formatDateBR(cur.dueDate)}.`
                    : `Fecha ${formatDateBR(cur.closingDate).slice(0, 5)}, vence ${formatDateBR(cur.dueDate).slice(0, 5)}`}
                </p>
              </div>

              {!idle && (cur.totalCents > 0 || cur.paidCents > 0) && (
                <div className="grid grid-cols-2 divide-x border-y">
                  <div className="space-y-0.5 py-2.5 pr-3">
                    <p className="text-meta text-muted-foreground">Adiantado</p>
                    <Amount
                      cents={cur.paidCents}
                      className="text-base font-semibold"
                      data-testid="card-invoice-paid"
                    />
                  </div>
                  <div className="space-y-0.5 py-2.5 pl-3">
                    <p className="text-meta text-muted-foreground">
                      {overpaid ? 'Pago a mais' : 'Falta pagar (até agora)'}
                    </p>
                    <Amount
                      cents={overpaid ? cur.paidCents - cur.totalCents : cur.remainingCents}
                      className="text-base font-semibold"
                      data-testid="card-invoice-remaining"
                    />
                  </div>
                </div>
              )}

              <div className={cn('grid gap-3', canAdvance && 'grid-cols-2 lg:grid-cols-1')}>
                {canAdvance && (
                  <PayInvoiceDialog
                    invoiceId={cur.id!}
                    label={`${c.name}, ${formatMonthLabel(cur.referenceMonth)}`}
                    amountText={formatDecimalBR(cur.remainingCents)}
                    today={hoje}
                    additionalHolder={c.isAdditional ? c.holderName : null}
                    triggerClassName="h-auto min-h-11 w-full py-2 text-center leading-snug whitespace-normal"
                    advance={{
                      remainingCents: cur.remainingCents,
                      closingDate: cur.closingDate,
                      openingBalanceDate: account!.openingBalanceDate,
                    }}
                  />
                )}
                {/* UX-12: "Lançar compra" também na tela do cartão, com &fatura quando a atual já existe */}
                <Button
                  asChild
                  variant={canAdvance ? 'outline' : 'default'}
                  className="h-auto min-h-11 w-full py-2 text-center leading-snug whitespace-normal"
                >
                  <Link
                    href={`/lancamentos/novo?tipo=cartao&cartao=${c.id}${cur.id && cur.state === 'OPEN' ? `&fatura=${cur.id}` : ''}`}
                  >
                    <Plus aria-hidden /> Lançar compra
                  </Link>
                </Button>
              </div>

              {cur.id && (
                <Link
                  href={`/cartoes/faturas/${cur.id}`}
                  className="-mx-4 -mb-4 flex min-h-11 items-center justify-between border-t px-4 py-2.5 text-sm font-medium transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] sm:-mx-5 sm:-mb-5 sm:px-5"
                >
                  <span>Ver detalhes da fatura</span>
                  <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                </Link>
              )}
            </section>

            {unpaidClosed.length > 0 && (
              <section aria-label="Faturas por pagar" className="overflow-hidden rounded-lg border bg-card">
                <ul className="divide-y">
                  {unpaidClosed.map((u) => (
                    <li key={u.id}>
                      <Link
                        href={`/cartoes/faturas/${u.id}`}
                        className="flex min-h-13 items-center gap-2 px-4 py-2.5 text-sm transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
                      >
                        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground">
                          <Tag tone={u.state === 'OVERDUE' ? 'late' : 'neutral'}>
                            {formatMonthShort(u.referenceMonth)}{' '}
                            {u.state === 'OVERDUE' ? 'atrasada' : 'fechada'}
                          </Tag>
                          <span className="whitespace-nowrap">
                            falta pagar{' '}
                            <strong className="font-semibold text-foreground">
                              {formatBRL(u.remainingCents)}
                            </strong>
                            ,
                          </span>
                          {u.dueDate === hoje ? (
                            <Tag tone="today">Vence hoje</Tag>
                          ) : (
                            <span className="whitespace-nowrap">
                              {u.state === 'OVERDUE' ? 'venceu' : 'vence'}{' '}
                              {formatDateBR(u.dueDate).slice(0, 5)}
                            </span>
                          )}
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section aria-label="Limite" className="space-y-3 rounded-lg border bg-card p-4">
              <LimitBar s={s} />
              {store && interestCents > 0 && (
                <div className="border-t pt-2.5 text-meta text-muted-foreground">
                  Juros nas compras <Amount cents={interestCents} className="font-medium text-foreground" />
                </div>
              )}
            </section>

            <div className={cn('grid gap-2', !store && 'grid-cols-2 lg:grid-cols-1')}>
              {/* UX-12: "Registrar parcelamento antigo" (termo definido pelo PM; antes "Parcelamento em andamento") */}
              <Button
                asChild
                variant="outline"
                className="h-auto min-h-11 py-2 text-center text-sm leading-snug whitespace-normal"
              >
                <Link href={`/cartoes/${c.id}/em-andamento`}>Registrar parcelamento antigo</Link>
              </Button>
              {!store && (
                <Button
                  asChild
                  variant="outline"
                  className="h-auto min-h-11 py-2 text-center text-sm leading-snug whitespace-normal"
                >
                  <Link href={`/cartoes/${c.id}/importar`}>Importar fatura (OFX)</Link>
                </Button>
              )}
            </div>

            <SheetAction
              label={store ? 'Editar crediário' : 'Editar cartão'}
              variant="ghost"
              className="-ml-2 w-auto text-muted-foreground underline decoration-rule-strong underline-offset-4"
            >
              <div className="space-y-6">
                <CardForm
                  defaults={{
                    id: c.id,
                    kind: c.kind,
                    name: c.name,
                    issuer: c.issuer,
                    last4: c.last4,
                    isAdditional: c.isAdditional,
                    holderName: c.holderName,
                    limitText: c.limitTotalCents !== null ? formatDecimalBR(c.limitTotalCents) : '',
                    closingDay: c.closingDay,
                    dueDay: c.dueDay,
                    firstDueDays: c.firstDueDays,
                    closeBeforeDays: c.closeBeforeDays,
                  }}
                />
                <ActionButton
                  action={archiveCardAction}
                  fields={{ id: c.id }}
                  variant="destructive"
                  label={store ? 'Arquivar crediário' : 'Arquivar cartão'}
                  confirm={{
                    title: store ? 'Arquivar este crediário?' : 'Arquivar este cartão?',
                    description:
                      'Ele some das listas. Só é possível sem parcelas em faturas abertas ou futuras.',
                    confirmLabel: 'Arquivar',
                  }}
                />
              </div>
            </SheetAction>
          </>
        }
      >
        {viewing && !monthInvoice?.id && (
          <p className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
            Nenhuma fatura lançada para {formatMonthLabel(month)} neste {store ? 'crediário' : 'cartão'}.
          </p>
        )}

        <section aria-label="Faturas" className="space-y-3">
          <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Faturas</h2>
          {timeline.length === 0 ? (
            <div className="rounded-lg border bg-card">
              <EmptyState>Nenhuma fatura gerada ainda.</EmptyState>
            </div>
          ) : (
            <ScrollStrip className="-mx-4 scroll-px-4 px-4 pb-1 lg:mx-0 lg:px-0">
              {timeline.map((inv) => {
                const isCurrent = inv.referenceMonth === currentRef;
                const isChosen = viewing && inv.referenceMonth === month;
                const body = (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">
                        {cap(formatMonthShort(inv.referenceMonth))}
                      </span>
                      <InvoiceStateBadge state={inv.state} />
                    </div>
                    <Amount cents={inv.totalCents} className="block text-lg font-semibold" />
                    <div className="space-y-0.5 text-meta text-muted-foreground">
                      <div>
                        {inv.state === 'OVERDUE' ? 'Venceu' : 'Vence'} {formatDateBR(inv.dueDate).slice(0, 5)}
                      </div>
                      {/* UX-12: "Falta pagar R$ X" na faixa (antes "· falta R$ X") */}
                      {inv.paidCents > 0 && inv.remainingCents > 0 && (
                        <div>Falta pagar {formatBRL(inv.remainingCents)}</div>
                      )}
                    </div>
                    {isCurrent && <div className="text-meta font-semibold text-foreground">Fatura atual</div>}
                    {isChosen && !isCurrent && (
                      <div className="text-meta font-semibold text-foreground">Mês escolhido</div>
                    )}
                  </>
                );
                const tile = cn(
                  'flex w-44 shrink-0 snap-center flex-col gap-1.5 rounded-lg border bg-card p-3.5 transition-[background-color] duration-120 ease-concreto',
                  (isCurrent || isChosen) && 'border-foreground',
                );
                const focus = inv.referenceMonth === focusRef ? { 'data-current': true } : {};
                return inv.id ? (
                  <Link
                    key={inv.referenceMonth}
                    href={`/cartoes/faturas/${inv.id}`}
                    aria-label={`Fatura de ${formatMonthLabel(inv.referenceMonth)}`}
                    className={cn(
                      tile,
                      'hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60',
                    )}
                    {...focus}
                  >
                    {body}
                  </Link>
                ) : (
                  <div key={inv.referenceMonth} className={tile} {...focus}>
                    {body}
                  </div>
                );
              })}
            </ScrollStrip>
          )}
        </section>

        <section aria-label="Parcelamentos ativos" className="space-y-3">
          <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Parcelamentos ativos</h2>
          <div className="overflow-hidden rounded-lg border bg-card">
            {activePlans.length === 0 ? (
              <EmptyState>Nenhum parcelamento em andamento.</EmptyState>
            ) : (
              <ul className="divide-y">
                {activePlans.map((p) => (
                  <ListRow
                    key={p.planId}
                    href={`/cartoes/compras/${p.planId}`}
                    title={p.description}
                    detail={[
                      `${formatBRL(p.total)} em ${p.count}x`,
                      `faltam ${p.remainingCount}`,
                      p.lastMonth && `até ${formatMonthShort(p.lastMonth)}`,
                      p.source === 'ONBOARDING' && (
                        <Tag key="onb" tone="neutral">
                          parcelamento antigo
                        </Tag>
                      ),
                    ]}
                    value={<Amount cents={p.remainingCents} className="font-medium" />}
                  />
                ))}
              </ul>
            )}
          </div>
        </section>
      </DetailColumns>
    </div>
  );
}
