import Link from 'next/link';
import { CheckCircle2, TriangleAlert } from 'lucide-react';
import { AccountBatchActions, AccountLineActions } from '@/components/imports/account-import-forms';
import { BulkIgnoreBar, LineCheckbox, RefreshSuggestionsButton } from '@/components/imports/batch-tools';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { Tag } from '@/components/ui/tag';
import type { getAccountImportReview } from '@/db/queries/imports';
import type { LineCandidate } from '@/db/queries/imports';
import type { CategoryOption } from '@/db/queries/lookups';
import type { People } from '@/domain/people';
import { hasCouple } from '@/domain/people';
import { formatDateBR } from '@/domain/dates';

type Review = NonNullable<Awaited<ReturnType<typeof getAccountImportReview>>>;
type Line = Review['lines'][number];

const KIND: Record<Line['payload']['suggestedKind'], string> = {
  EXPENSE: 'Despesa',
  INCOME: 'Receita',
  TRANSFER: 'Transferência',
  INVOICE_PAYMENT: 'Pagamento de fatura',
};
const STATUS: Record<string, string> = { MATCHED: 'Conciliada', CREATED: 'Criada', IGNORED: 'Ignorada' };
const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';

/** Revisão do extrato da conta (D45–D47). */
export function AccountReview({
  r,
  categories,
  people,
  candidates,
}: {
  r: Review;
  categories: CategoryOption[];
  people: People;
  candidates: Record<string, LineCandidate[]>;
}) {
  const pending = r.lines.filter((l) => l.status === 'PENDING_REVIEW');
  const done = r.lines.filter((l) => l.status !== 'PENDING_REVIEW');
  const suggested = pending.filter((l) => l.suggestion).length;
  const fresh = pending.filter((l) => !l.suggestion && l.payload.suggestedKind !== 'INVOICE_PAYMENT').length;
  const diff =
    r.fileBalanceCents === null || r.appBalanceCents === null ? null : r.appBalanceCents - r.fileBalanceCents;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader
        title="Extrato da conta"
        description={`Conta principal, ${r.batch.fileName}`}
        back={{ href: '/lancamentos/importar', label: 'Importações' }}
      />

      <section aria-label="Resumo da importação" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
        <p className="text-sm text-muted-foreground">
          {r.batch.periodStart && r.batch.periodEnd && (
            <>
              Período {formatDateBR(r.batch.periodStart)} a {formatDateBR(r.batch.periodEnd)},{' '}
            </>
          )}
          {r.lines.length} linhas, {pending.length} a revisar
        </p>
        {diff !== null && (
          <div className="flex items-start gap-2 rounded-md border p-3 text-sm">
            {diff === 0 ? (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-income" aria-hidden />
            ) : (
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-expense" aria-hidden />
            )}
            <span>
              Saldo em {formatDateBR(r.batch.periodEnd!)} no app:{' '}
              <Amount cents={r.appBalanceCents!} className="font-medium" />, no arquivo:{' '}
              <Amount cents={r.fileBalanceCents!} className="font-medium" />
              {diff === 0 ? (
                '. Bate centavo a centavo.'
              ) : (
                <>
                  . Diferença de <Amount cents={diff} />
                  {pending.length ? ' (revise as linhas pendentes)' : ' (confira o saldo inicial em Ajustes)'}
                  .
                </>
              )}
            </span>
          </div>
        )}
        {pending.length > 0 && (
          <AccountBatchActions batchId={r.batch.id} suggested={suggested} fresh={fresh} />
        )}
        {pending.length > 0 && (
          <BulkIgnoreBar
            batchId={r.batch.id}
            pending={pending.length}
            additionalCard={false}
            solo={!hasCouple(people)}
          />
        )}
        {pending.length > 0 && <RefreshSuggestionsButton batchId={r.batch.id} kind="BANK_STATEMENT" />}
        <Link
          href="/lancamentos"
          className="inline-flex min-h-11 items-center text-sm font-medium text-foreground underline decoration-rule-strong underline-offset-4 hover:decoration-foreground"
        >
          Ver os lançamentos
        </Link>
      </section>

      {pending.length > 0 && (
        <section aria-label="A revisar" className="space-y-3">
          <h2 className={H2}>A revisar</h2>
          <div className="space-y-3">
            {pending.map((l) => (
              <article
                key={l.id}
                className="space-y-3 rounded-lg border bg-card p-4"
                data-testid="account-line"
              >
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
                <AccountLineActions
                  line={{
                    id: l.id,
                    direction: l.payload.direction,
                    description: l.payload.description,
                    suggestedKind: l.payload.suggestedKind,
                    suggestedCategoryId: l.payload.suggestedCategoryId,
                    suggestion: l.suggestion
                      ? { label: l.suggestion.label, pending: l.suggestion.pending }
                      : null,
                    candidates: (candidates[l.id] ?? []).filter((c) => c.id !== l.suggestionId),
                  }}
                  categories={categories}
                  people={people}
                  invoices={r.invoiceOptions}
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

function LineHeader({ l }: { l: Line }) {
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h3 className="line-clamp-2 text-base font-[550] break-words">{l.memo}</h3>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
          <span>{formatDateBR(l.date)}</span>
          <Tag tone="neutral">{KIND[l.payload.suggestedKind]}</Tag>
        </div>
      </div>
      <Amount
        cents={l.payload.amountCents}
        direction={l.payload.direction === 'IN' ? 'in' : 'out'}
        className="shrink-0 text-base font-medium"
      />
    </div>
  );
}
