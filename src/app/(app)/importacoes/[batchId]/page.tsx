import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CheckCircle2, TriangleAlert } from 'lucide-react';
import { AccountReview } from '@/components/imports/account-review';
import { BatchActions, PendingLineActions, type LineView } from '@/components/imports/import-forms';
import { BulkIgnoreBar, LineCheckbox, RefreshSuggestionsButton } from '@/components/imports/batch-tools';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { Tag } from '@/components/ui/tag';
import { getPeople, getServiceCtx } from '@/server/session';
import { getPrimaryAccount } from '@/db/queries/accounts';
import { batchKind, getAccountImportReview, getBatchCandidates, getImportReview } from '@/db/queries/imports';
import { listCategories } from '@/db/queries/lookups';
import { addMonths, formatDateBR, formatMonthLabel } from '@/domain/dates';
import { hasCouple } from '@/domain/people';

export const metadata: Metadata = { title: 'Revisar importação' };

const KIND: Record<LineView['kind'], string> = {
  PURCHASE: 'Compra',
  INSTALLMENT: 'Parcela',
  PAYMENT: 'Pagamento',
  CREDIT: 'Crédito',
};
const STATUS: Record<string, string> = { MATCHED: 'Conciliada', CREATED: 'Criada', IGNORED: 'Ignorada' };
const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';

export default async function ImportReviewPage({ params }: PageProps<'/importacoes/[batchId]'>) {
  const { batchId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) notFound();
  const ctx = await getServiceCtx();
  const { db } = ctx;
  if ((await batchKind(db, batchId)) === 'BANK_STATEMENT') {
    const [ar, cats, people] = await Promise.all([
      getAccountImportReview(db, batchId),
      listCategories(db),
      getPeople(ctx),
    ]);
    if (!ar) notFound();
    return (
      <AccountReview
        r={ar}
        categories={cats}
        people={people}
        candidates={await getBatchCandidates(db, batchId)}
      />
    );
  }
  const [r, categories, people, candidates, account] = await Promise.all([
    getImportReview(db, batchId),
    listCategories(db),
    getPeople(ctx),
    getBatchCandidates(db, batchId),
    getPrimaryAccount(db),
  ]);
  if (!r) notFound();
  const opening = account?.openingBalanceDate ?? null;

  const fallback = categories.find((c) => c.name === 'A classificar' && c.kind === 'EXPENSE')!;
  const pending = r.lines.filter((l) => l.status === 'PENDING_REVIEW');
  const done = r.lines.filter((l) => l.status !== 'PENDING_REVIEW');
  const suggested = pending.filter((l) => l.suggestion).length;
  const fresh = pending.filter((l) => !l.suggestion && l.payload.kind !== 'CREDIT').length;
  const monthLabel = formatMonthLabel(r.invoice.referenceMonth);
  const diff = r.fileRemainingCents === null ? null : r.appRemainingCents - r.fileRemainingCents;

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader
        title={`Fatura de ${monthLabel}`}
        description={`${r.card.name}, ${r.batch.fileName}`}
        back={{ href: `/cartoes/${r.card.id}/importar`, label: 'Importações' }}
      />

      <section aria-label="Resumo da importação" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
        <p className="text-sm text-muted-foreground">
          {/* o CSV não traz o período (e o OFX pode vir sem o início): mostra o mês da fatura escolhida */}
          {r.batch.periodStart && r.batch.periodEnd
            ? `Período ${formatDateBR(r.batch.periodStart)} a ${formatDateBR(r.batch.periodEnd)}`
            : `Mês da fatura: ${monthLabel}`}
          , {r.lines.length} linhas, {pending.length} a revisar
        </p>
        {diff !== null && (
          <div className="flex items-start gap-2 rounded-md border p-3 text-sm">
            {diff === 0 ? (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-income" aria-hidden />
            ) : (
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-expense" aria-hidden />
            )}
            <span>
              A pagar no app: <Amount cents={r.appRemainingCents} className="font-medium" />, no arquivo:{' '}
              <Amount cents={r.fileRemainingCents!} className="font-medium" />
              {diff === 0 ? (
                '. Bate centavo a centavo.'
              ) : (
                <>
                  . Diferença de <Amount cents={diff} />
                  {pending.length ? ' (revise as linhas pendentes)' : ''}.
                </>
              )}
            </span>
          </div>
        )}
        {pending.length > 0 && <BatchActions batchId={batchId} suggested={suggested} fresh={fresh} />}
        {pending.length > 0 && (
          <BulkIgnoreBar
            batchId={batchId}
            pending={pending.length}
            additionalCard={r.card.isAdditional}
            solo={!hasCouple(people)}
          />
        )}
        {pending.length > 0 && <RefreshSuggestionsButton batchId={batchId} kind="CARD_STATEMENT" />}
        <Link
          href={`/cartoes/faturas/${r.invoice.id}`}
          className="inline-flex min-h-11 items-center text-sm font-medium text-foreground underline decoration-rule-strong underline-offset-4 hover:decoration-foreground"
        >
          Ver a fatura no app
        </Link>
      </section>

      {pending.length > 0 && (
        <section aria-label="A revisar" className="space-y-3">
          <h2 className={H2}>A revisar</h2>
          <div className="space-y-3">
            {pending.map((l) => (
              <article key={l.id} className="space-y-3 rounded-lg border bg-card p-4">
                <div className="flex items-start gap-2">
                  {pending.length >= 2 && (
                    <div className="-mt-1.5 -ml-2 shrink-0">
                      <LineCheckbox lineId={l.id} />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <LineHeader l={l} />
                  </div>
                </div>
                <PendingLineActions
                  line={{
                    id: l.id,
                    kind: l.payload.kind,
                    description: l.payload.description,
                    amountCents: l.payload.amountCents,
                    installment: l.payload.installment,
                    suggestedCategoryId: l.payload.suggestedCategoryId,
                    paysThisInvoice: l.payload.paysThisInvoice,
                    suggestion: l.suggestion ? { label: l.suggestion.label, date: l.suggestion.date } : null,
                    candidates: (candidates[l.id] ?? []).filter((c) => c.id !== l.suggestionId),
                    blockedBefore:
                      opening &&
                      l.date < opening &&
                      (l.payload.kind === 'PURCHASE' ||
                        (l.payload.kind === 'INSTALLMENT' && l.payload.installment?.k === 1))
                        ? opening
                        : null,
                  }}
                  categories={categories}
                  people={people}
                  fallbackCategoryId={fallback.id}
                  invoiceLabels={{
                    this: `Fatura de ${monthLabel}`,
                    previous: `Fatura de ${formatMonthLabel(addMonths(r.invoice.referenceMonth, -1))}`,
                  }}
                />
              </article>
            ))}
          </div>
        </section>
      )}

      {done.length > 0 && (
        <section aria-label="Revisadas" className="overflow-hidden rounded-lg border bg-card">
          <header className="border-b px-4 py-3">
            <h2 className={H2}>Revisadas</h2>
          </header>
          <div className="divide-y">
            {done.map((l) => (
              <div key={l.id} className="space-y-2 px-4 py-3">
                <LineHeader l={l} />
                <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
                  <Tag tone={l.status === 'IGNORED' ? 'neutral' : 'paid'}>{STATUS[l.status]}</Tag>
                  {l.result && (
                    <Link
                      href={l.result.href}
                      className="-my-2.5 inline-flex min-h-11 max-w-full items-center text-foreground underline decoration-rule-strong underline-offset-4 hover:decoration-foreground"
                    >
                      <span className="truncate">{l.result.label}</span>
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function LineHeader({ l }: { l: NonNullable<Awaited<ReturnType<typeof getImportReview>>>['lines'][number] }) {
  const p = l.payload;
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h3 className="line-clamp-2 text-base font-[550] break-words">{l.memo}</h3>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
          <span>{formatDateBR(l.date)}</span>
          <Tag tone="neutral">
            {KIND[p.kind]}
            {p.installment && ` ${p.installment.k}/${p.installment.n}`}
          </Tag>
        </div>
      </div>
      <Amount
        cents={p.amountCents}
        direction={p.kind === 'PAYMENT' || p.kind === 'CREDIT' ? 'in' : undefined}
        className="shrink-0 text-base font-medium"
      />
    </div>
  );
}
