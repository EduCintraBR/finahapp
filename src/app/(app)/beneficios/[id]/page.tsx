import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { DetailColumns } from '@/components/layout/detail-columns';
import { MONTH_PARAM } from '@/components/layout/month-link';
import { PageHeader } from '@/components/layout/page-header';
import { BenefitEditForm, EndBenefitForm } from '@/components/benefits/benefit-forms';
import { ActionButton } from '@/components/forms/action-button';
import { Amount } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { chipVariants } from '@/components/ui/chip';
import { SheetAction } from '@/components/ui/sheet-action';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import { getBenefitCard, listBenefitMovements } from '@/db/queries/benefits';
import { creditDateFor } from '@/domain/benefits/credits';
import {
  addMonths,
  compareDates,
  formatDateBR,
  formatMonthLabel,
  formatMonthShort,
  monthStart,
  toMonthParam,
} from '@/domain/dates';
import { personName } from '@/domain/people';
import { resolveMonth } from '@/lib/month';
import { cn } from '@/lib/utils';
import { ensureOccurrences } from '@/server/ensure-occurrences';
import { getPeople, getServiceCtx } from '@/server/session';
import { deleteBenefitSpendAction } from '../actions';

export const metadata: Metadata = { title: 'Cartão de benefícios' };

const RULE_LABEL = { LAST_BUSINESS_DAY: 'no último dia útil do mês', DAY_OF_MONTH: 'em dia fixo' } as const;

export default async function BenefitCardPage({ params, searchParams }: PageProps<'/beneficios/[id]'>) {
  const ctx = await getServiceCtx();
  await ensureOccurrences(ctx); // creditar o que já caiu
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { db, today: hoje } = ctx;
  const month = await resolveMonth(searchParams);
  const { carteira, [MONTH_PARAM]: mes } = await searchParams;
  const card = await getBenefitCard(db, id, hoje, month);
  if (!card) notFound();
  // filtro do histórico por carteira (D78): ?carteira=<id>; id que não é deste cartão vale como "Todas"
  const filtered = card.wallets.find((w) => w.id === carteira);
  const [movements, people] = await Promise.all([
    listBenefitMovements(db, id, { walletId: filtered?.id }),
    getPeople(ctx),
  ]);
  const pageHref = (walletId?: string) => {
    const qs = new URLSearchParams();
    if (typeof mes === 'string') qs.set(MONTH_PARAM, mes);
    if (walletId) qs.set('carteira', walletId);
    const s = qs.toString();
    return `/beneficios/${id}${s ? `?${s}` : ''}`;
  };
  // tocar no gasto abre o lançamento (editar, excluir) e o "Voltar" traz de volta com o mesmo filtro
  const entryHref = (entryId: string) =>
    `/lancamentos/${entryId}?voltar=${encodeURIComponent(pageHref(filtered?.id))}`;

  const current = monthStart(hoje);
  // sugestão para encerrar: o mês atual se o crédito dele já caiu, senão o mês anterior
  const creditThisMonth = compareDates(
    creditDateFor({ rule: card.creditRule, day: card.creditDay }, current),
    hoje,
  );
  const lastMonthSuggestion =
    creditThisMonth <= 0 ? toMonthParam(current) : toMonthParam(addMonths(current, -1));

  const rawSubtitle = [
    card.issuer,
    card.last4 && `final ${card.last4}`,
    `crédito ${card.creditRule === 'DAY_OF_MONTH' ? `todo dia ${card.creditDay}` : RULE_LABEL[card.creditRule]}`,
  ]
    .filter(Boolean)
    .join(', ');
  const subtitle = rawSubtitle.charAt(0).toUpperCase() + rawSubtitle.slice(1);

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader title={card.name} description={subtitle} back={{ href: '/cartoes', label: 'Cartões' }} />

      <DetailColumns
        aside={
          <>
            <section aria-label="Saldo do cartão" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
              <div className="space-y-2">
                {/* sem opacidade no encerrado: a Tag diz o estado (contraste ≥ 4,5:1) */}
                <Tag tone={card.ended || card.endMonth ? 'neutral' : 'paid'}>
                  {card.ended
                    ? 'Encerrado'
                    : card.endMonth
                      ? `Encerra em ${formatMonthShort(card.endMonth)}`
                      : 'Ativo'}
                </Tag>
                <p className="text-meta text-muted-foreground">Saldo total</p>
                <Amount
                  cents={card.totalBalanceCents}
                  className="block text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%] sm:text-figure-xl"
                />
                <p className="text-meta text-muted-foreground">
                  {card.nextCreditDate
                    ? `Próximo crédito em ${formatDateBR(card.nextCreditDate)}`
                    : card.ended
                      ? `Encerrado, último crédito em ${formatMonthLabel(card.endMonth!)}`
                      : 'Sem próximo crédito'}
                </p>
              </div>
            </section>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              {card.wallets.map((w) => (
                <section
                  key={w.id}
                  data-slot="card"
                  aria-label={w.name}
                  className="space-y-3 rounded-lg border bg-card p-4"
                >
                  <div className="space-y-0.5">
                    <h2 className="text-base font-semibold">{w.name}</h2>
                    <Amount
                      cents={w.balanceCents}
                      className="block text-figure-m font-[650] tracking-[-0.02em] [font-stretch:112%]"
                      data-testid={`saldo-${w.name}`}
                    />
                  </div>
                  <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 border-t pt-3 text-sm">
                    <dt className="text-muted-foreground">Crédito mensal</dt>
                    <dd className="text-right">
                      <Amount cents={w.monthlyCreditCents} />
                    </dd>
                    <dt className="text-muted-foreground first-letter:uppercase">
                      Creditado em {formatMonthLabel(month)}
                    </dt>
                    <dd className="text-right">
                      <Amount
                        cents={w.creditedInMonthCents}
                        direction={w.creditedInMonthCents ? 'in' : undefined}
                      />
                    </dd>
                    <dt className="text-muted-foreground first-letter:uppercase">
                      Gasto em {formatMonthLabel(month)}
                    </dt>
                    <dd className="text-right">
                      <Amount
                        cents={w.spentInMonthCents}
                        direction={w.spentInMonthCents ? 'out' : undefined}
                      />
                    </dd>
                  </dl>
                  <Button asChild variant="outline" className="h-11 w-full">
                    <Link href={`/lancamentos/novo?tipo=beneficio&carteira=${w.id}`}>
                      <Plus aria-hidden /> Novo gasto
                    </Link>
                  </Button>
                </section>
              ))}
            </div>

            {/* ações em botões que abrem painel (o vermelho cheio só dentro do "Encerrar") */}
            <div className={cn('grid gap-2', !card.endMonth && 'grid-cols-2')}>
              <SheetAction
                label="Editar"
                title="Editar cartão de benefícios"
                icon={<Pencil aria-hidden />}
                money
              >
                <BenefitEditForm
                  id={card.id}
                  defaults={{
                    name: card.name,
                    issuer: card.issuer,
                    last4: card.last4,
                    rule: card.creditRule,
                    day: card.creditDay,
                  }}
                  wallets={card.wallets.map((w) => ({
                    id: w.id,
                    name: w.name,
                    creditCents: w.monthlyCreditCents,
                  }))}
                />
              </SheetAction>
              {!card.endMonth && (
                <SheetAction
                  label="Encerrar"
                  title="Encerrar cartão"
                  description="Quando o benefício acabar: para o crédito automático. O histórico e o saldo que sobrar ficam."
                >
                  <EndBenefitForm id={card.id} defaultMonth={lastMonthSuggestion} />
                </SheetAction>
              )}
            </div>
          </>
        }
      >
        <section aria-label="Histórico" className="overflow-hidden rounded-lg border bg-card">
          <header className="space-y-2 border-b px-4 py-3">
            <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Histórico</h2>
            <p className="text-meta text-muted-foreground">
              {filtered ? `Só ${filtered.name}: c` : 'C'}réditos, saldo inicial e gastos, do mais recente para
              o mais antigo. Toque num gasto para editar.
            </p>
            {card.wallets.length > 1 && (
              <nav aria-label="Carteira" className="flex flex-wrap gap-2 py-1">
                {[{ id: undefined, name: 'Todas' }, ...card.wallets].map((w) => (
                  <Link
                    key={w.id ?? 'todas'}
                    href={pageHref(w.id)}
                    scroll={false}
                    aria-current={filtered?.id === w.id ? 'true' : undefined}
                    className={cn(
                      chipVariants({ active: filtered?.id === w.id }),
                      'focus-visible:outline-offset-2',
                    )}
                  >
                    {w.name}
                  </Link>
                ))}
              </nav>
            )}
          </header>
          {movements.length === 0 ? (
            <EmptyState>{filtered ? `Nada lançado em ${filtered.name}.` : 'Nada lançado ainda.'}</EmptyState>
          ) : (
            <ul className="divide-y">
              {movements.map((m) => {
                const spend = m.type === 'SPEND';
                // metadados separados por vírgula (nunca " · "), como nas outras listas
                const facts = [
                  formatDateBR(m.date),
                  m.walletName,
                  spend && m.categoryName,
                  spend && `por ${personName(people, m.createdById, m.createdByName)}`,
                ]
                  .filter(Boolean)
                  .join(', ');
                const body = (
                  <>
                    <span className="min-w-0 flex-1">
                      <span className="block text-base font-[550] break-words">{m.description}</span>
                      <span className="block text-meta text-muted-foreground">{facts}</span>
                    </span>
                    <Amount
                      cents={m.amountCents}
                      direction={m.kind === 'INCOME' ? 'in' : 'out'}
                      className="shrink-0 text-base font-medium whitespace-nowrap"
                    />
                  </>
                );
                return (
                  <li key={m.id}>
                    <div className="flex items-center">
                      {spend ? (
                        <Link
                          href={entryHref(m.id)}
                          className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2.5 pr-2 pl-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60 pointer-fine:min-h-13"
                        >
                          {body}
                        </Link>
                      ) : (
                        <div className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2.5 pr-4 pl-4 pointer-fine:min-h-13">
                          {body}
                        </div>
                      )}
                      {spend && (
                        <div className="shrink-0 pr-2">
                          <ActionButton
                            action={deleteBenefitSpendAction}
                            fields={{ id: m.id }}
                            label="Excluir"
                            variant="destructive"
                            icon={<Trash2 aria-hidden />}
                            confirm={{
                              title: 'Excluir este gasto?',
                              description: `${m.description} volta para o saldo de ${m.walletName} e sai dos relatórios. Fica registrado no histórico de alterações.`,
                              confirmLabel: 'Excluir',
                            }}
                          />
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </DetailColumns>
    </div>
  );
}
