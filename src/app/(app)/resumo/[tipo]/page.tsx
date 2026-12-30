import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CreditCard, Repeat } from 'lucide-react';
import { CategoryIcon } from '@/components/categories/category-icon';
import { dayLabel } from '@/components/dates/day-label';
import { entryMarks } from '@/components/entries/entry-marks';
import { DueTag } from '@/components/entries/pending-list';
import { monthSuffix } from '@/components/layout/month-link';
import { PageHeader } from '@/components/layout/page-header';
import { Amount, directionOf } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { ListGroup, ListRow } from '@/components/ui/list-row';
import { Tag } from '@/components/ui/tag';
import type { People } from '@/domain/people';
import type { EntryRow } from '@/db/queries/entries';
import { SUMMARY_KINDS, summaryDetail, type SummaryKind } from '@/db/queries/summary-detail';
import {
  formatDateBR,
  formatMonthLabel,
  monthStart,
  parseISODate,
  toMonthParam,
  type ISODate,
} from '@/domain/dates';
import { KIND_LABEL, PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { resolveMonth } from '@/lib/month';
import { ensureOccurrences } from '@/server/ensure-occurrences';
import { getPeople, getServiceCtx } from '@/server/session';

export const metadata: Metadata = { title: 'Detalhe do mês' };

const TITLE: Record<SummaryKind, string> = {
  entrou: 'Entrou',
  saiu: 'Saiu',
  'a-receber': 'A receber',
  'a-pagar': 'A pagar',
};

const EMPTY: Record<SummaryKind, string> = {
  entrou: 'Nenhuma receita recebida neste mês.',
  saiu: 'Nenhuma saída paga neste mês.',
  'a-receber': 'Nada a receber neste mês.',
  'a-pagar': 'Nada a pagar neste mês.',
};

const isKind = (v: string): v is SummaryKind => (SUMMARY_KINDS as readonly string[]).includes(v);

/** Título de seção (19px). */
function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">{children}</h2>;
}

/** Lançamentos do detalhe, por dia (D-UI-7: "Sexta, 4 de dezembro"), em `ListRow`; pendente em tinta 2 e tracejado. */
function EntriesByDay({
  entries,
  people,
  month,
  today,
  returnTo,
}: {
  entries: EntryRow[];
  people: People;
  month: ISODate;
  today: ISODate;
  returnTo: string;
}) {
  const groups = new Map<ISODate, EntryRow[]>();
  for (const e of entries) groups.set(e.date, [...(groups.get(e.date) ?? []), e]);
  const year = parseISODate(month).year;
  const qs = `?voltar=${encodeURIComponent(returnTo)}`;
  return (
    <div className="flex flex-col gap-4">
      {[...groups].map(([date, items]) => {
        const label = dayLabel(date, { withYear: parseISODate(date).year !== year });
        return (
          <section key={date} aria-label={label} className="flex flex-col gap-2">
            <h3 className="px-1 text-sm font-medium text-muted-foreground">{label}</h3>
            <ListGroup>
              {items.map((e) => {
                const pending = e.status === 'PENDING';
                return (
                  <ListRow
                    key={e.id}
                    href={`/lancamentos/${e.id}${qs}`}
                    icon={<CategoryIcon name={e.categoryIcon} />}
                    title={e.description}
                    detail={[
                      e.categoryName ?? KIND_LABEL[e.kind],
                      PAYMENT_METHOD_LABEL[e.paymentMethod],
                      // os fatos em texto antes das Tags: sem vírgula logo depois de uma Tag ("[Vence hoje], fixo")
                      ...entryMarks(e, today, people),
                      pending && e.dueDate && (
                        <DueTag
                          key="due"
                          dueDate={e.dueDate}
                          today={today}
                          income={directionOf(e.kind) === 'in'}
                        />
                      ),
                    ]}
                    value={<Amount cents={e.amountCents} direction={directionOf(e.kind)} pending={pending} />}
                  />
                );
              })}
            </ListGroup>
          </section>
        );
      })}
    </div>
  );
}

export default async function SummaryDetailPage({ params, searchParams }: PageProps<'/resumo/[tipo]'>) {
  const ctx = await getServiceCtx();
  await ensureOccurrences(ctx);
  const { tipo } = await params;
  if (!isKind(tipo)) notFound();
  const { db, today: hoje } = ctx;
  const month = await resolveMonth(searchParams);
  const suffix = monthSuffix(month, monthStart(hoje));
  const future = month > monthStart(hoje);
  const [d, people] = await Promise.all([summaryDetail(db, tipo, month, hoje), getPeople(ctx)]);
  const empty = d.entries.length + d.invoices.length + d.projected.length === 0;
  const direction = tipo === 'entrou' || tipo === 'a-receber' ? 'in' : 'out';
  const ahead = tipo === 'a-receber' || tipo === 'a-pagar';
  const label = formatMonthLabel(month);

  const about: Record<SummaryKind, string> = {
    entrou:
      'Receitas já recebidas no mês, até hoje. O dinheiro de empréstimo e as receitas agendadas não entram aqui.',
    saiu: 'Despesas, pagamentos de fatura e antecipações já pagos no mês, até hoje.',
    'a-receber': `Receitas pendentes e agendadas do mês${future ? ', mais as receitas previstas dos seus fixos' : ''}.`,
    'a-pagar': `Contas pendentes e agendadas, e o que falta pagar de cada fatura que vence no mês${future ? ', mais o que os fixos vão gerar' : ''}.`,
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <PageHeader
          back={{ href: `/${suffix}`, label: 'Início' }}
          title={TITLE[tipo]}
          description={<span className="inline-block first-letter:uppercase">{label}</span>}
        />
        <Amount
          cents={d.totalCents}
          direction={d.totalCents > 0 ? direction : undefined}
          pending={ahead && 'positive'}
          className="text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%]"
          data-testid="detail-total"
        />
        <p className="max-w-[65ch] text-sm text-muted-foreground">{about[tipo]}</p>
      </div>

      {empty && (
        <p className="rounded-lg border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          {EMPTY[tipo]}
        </p>
      )}

      {d.entries.length > 0 && (
        <section aria-label="Lançamentos" className="flex flex-col gap-3">
          <SectionTitle>Lançamentos</SectionTitle>
          <EntriesByDay
            entries={d.entries}
            people={people}
            month={month}
            today={hoje}
            returnTo={`/resumo/${tipo}${suffix}`}
          />
        </section>
      )}

      {d.invoices.length > 0 && (
        <section aria-label="Faturas" className="flex flex-col gap-3">
          <SectionTitle>Faturas</SectionTitle>
          <ListGroup>
            {d.invoices.map((i) => (
              <ListRow
                key={i.invoiceId}
                data-testid="invoice-line"
                href={`/cartoes/faturas/${i.invoiceId}`}
                icon={<CreditCard />}
                title={`Fatura ${i.cardName}`}
                detail={[`vence ${formatDateBR(i.dueDate)}`, i.closed ? 'fechada' : 'aberta', 'falta pagar']}
                value={<Amount cents={i.remainingCents} direction="out" pending />}
              />
            ))}
          </ListGroup>
        </section>
      )}

      {d.projected.length > 0 && (
        <section aria-label="Previstos pelos fixos" className="flex flex-col gap-3">
          <SectionTitle>Previstos pelos seus fixos</SectionTitle>
          <ListGroup>
            {d.projected.map((p) => (
              <ListRow
                key={`${p.templateId}-${p.dueDate}`}
                data-testid="projected-line"
                href={`/fixos/${p.templateId}`}
                icon={<Repeat />}
                title={p.description}
                detail={[
                  `${p.subscription ? 'cobrança' : 'vence'} ${formatDateBR(p.dueDate)}`,
                  <Tag key="prev" tone="open">
                    Previsto
                  </Tag>,
                  p.subscription && 'no cartão',
                ]}
                value={<Amount cents={p.amountCents} direction={direction} pending />}
              />
            ))}
          </ListGroup>
        </section>
      )}

      {(tipo === 'entrou' || tipo === 'saiu') && (
        <Button asChild variant="outline" className="w-fit">
          <Link
            href={`/lancamentos?mes=${toMonthParam(month)}&tipo=${tipo === 'entrou' ? 'INCOME' : 'EXPENSE'}`}
          >
            Ver em Lançamentos
          </Link>
        </Button>
      )}
    </div>
  );
}
