import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { Figure } from '@/components/ui/figure';
import { projection } from '@/db/queries/reports';
import {
  addMonths,
  compareDates,
  formatMonthLabel,
  monthStart,
  parseMonthParam,
  toMonthParam,
} from '@/domain/dates';
import { ensureOccurrences } from '@/server/ensure-occurrences';
import { getServiceCtx } from '@/server/session';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Projeção' };

const MAX_MONTHS = 36;

export default async function ProjectionPage({ searchParams }: PageProps<'/relatorios/projecao'>) {
  const ctx = await getServiceCtx();
  await ensureOccurrences(ctx);
  const sp = await searchParams;
  const { db, today: hoje } = ctx;
  const current = monthStart(hoje);
  const raw = typeof sp.ate === 'string' ? parseMonthParam(sp.ate) : null;
  const min = addMonths(current, 1);
  const maxMonth = addMonths(current, MAX_MONTHS);
  let until = raw ?? addMonths(current, 6);
  if (compareDates(until, min) < 0) until = min;
  if (compareDates(until, maxMonth) > 0) until = maxMonth;

  const rows = await projection(db, hoje, until);
  const last = rows.at(-1);
  const canMore = compareDates(until, maxMonth) < 0;
  const canLess = compareDates(until, addMonths(current, 3)) > 0;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader title="Projeção" back={{ href: '/relatorios', label: 'Relatórios' }} />

      <section aria-label="Resumo da projeção" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
        <Figure
          label={`Saldo estimado no fim de ${formatMonthLabel(until)}`}
          hint="Estimativa: parte do saldo previsto para o fim deste mês e soma o resultado de cada mês. Entram receitas e contas fixas cadastradas, a estimativa dos recorrentes, contas e receitas avulsas já lançadas, o que falta pagar das faturas já agendadas e as assinaturas no cartão. Compras futuras no cartão ainda não feitas não entram."
          className="p-0"
        >
          {last && (
            <Amount
              cents={last.estimatedBalanceCents}
              className={last.estimatedBalanceCents < 0 ? 'text-expense' : undefined}
            />
          )}
        </Figure>
        <div className="flex gap-2">
          {canLess && (
            <Button asChild variant="outline">
              <Link href={`/relatorios/projecao?ate=${toMonthParam(addMonths(until, -3))}`}>− 3 meses</Link>
            </Button>
          )}
          {canMore && (
            <Button asChild variant="outline">
              <Link href={`/relatorios/projecao?ate=${toMonthParam(addMonths(until, 3))}`}>+ 3 meses</Link>
            </Button>
          )}
        </div>
      </section>

      <ul className="space-y-3" aria-label="Projeção por mês">
        {rows.map((r) => {
          const out =
            r.fixedCents +
            r.variableCents +
            r.invoicesCents +
            r.subscriptionsCents +
            r.loansCents +
            r.pendingOutCents +
            r.scheduledOutCents;
          return (
            <li key={r.month} className="rounded-lg border bg-card" data-testid="projection-month">
              <div className="space-y-3 p-4 text-sm sm:p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em] first-letter:uppercase">
                    {formatMonthLabel(r.month)}
                  </h2>
                  <Amount
                    cents={Math.abs(r.resultCents)}
                    direction={r.resultCents >= 0 ? 'in' : 'out'}
                    className="font-semibold"
                  />
                </div>
                {/* uma coluna só: receitas, saídas e, recuadas, as partes das saídas (antes as duas colunas se misturavam) */}
                <dl className="grid gap-y-1 text-meta text-muted-foreground">
                  <Row label="Receitas" cents={r.incomeCents} strong />
                  <Row label="Saídas" cents={out} strong />
                  {r.fixedCents > 0 && <Row label="Fixos" cents={r.fixedCents} sub />}
                  {r.variableCents > 0 && <Row label="Recorrentes (estimado)" cents={r.variableCents} sub />}
                  {r.invoicesCents > 0 && <Row label="Faturas" cents={r.invoicesCents} sub />}
                  {r.loansCents > 0 && <Row label="Empréstimos" cents={r.loansCents} sub />}
                  {r.pendingOutCents > 0 && (
                    <Row label="Contas a pagar avulsas" cents={r.pendingOutCents} sub />
                  )}
                  {r.scheduledOutCents > 0 && <Row label="Agendados" cents={r.scheduledOutCents} sub />}
                  {r.subscriptionsCents > 0 && <Row label="Assinaturas" cents={r.subscriptionsCents} sub />}
                </dl>
                <Link
                  href={`/resumo/previsto?mes=${toMonthParam(r.month)}`}
                  className="flex min-h-11 items-center justify-between gap-2 border-t pt-2 text-meta hover:underline focus-visible:outline-offset-2"
                >
                  <span className="text-muted-foreground">Saldo estimado no fim do mês, dia a dia</span>
                  <Amount
                    cents={r.estimatedBalanceCents}
                    className={r.estimatedBalanceCents < 0 ? 'font-medium text-expense' : 'font-medium'}
                  />
                </Link>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Row({
  label,
  cents,
  strong,
  sub,
}: {
  label: string;
  cents: number;
  strong?: boolean;
  sub?: boolean;
}) {
  return (
    <div className={cn('flex justify-between gap-2', strong && 'text-foreground', sub && 'pl-3')}>
      <dt>{label}</dt>
      <dd className="tabular-nums">
        <Amount cents={cents} />
      </dd>
    </div>
  );
}
