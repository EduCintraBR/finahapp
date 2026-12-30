import { cookies } from 'next/headers';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { auth } from '@/auth';
import type { ColumnBar } from '@/components/charts/column-chart';
import { BudgetRow } from '@/components/dashboard/budget-row';
import {
  BenefitRow,
  CardRow,
  HomeSection,
  LoanRow,
  RecentRow,
  Sheet,
} from '@/components/dashboard/home-panels';
import { BalanceNotice, FirstSteps, Welcome } from '@/components/dashboard/first-step';
import { HOME_AREA as AREA, HOME_GRID as GRID } from '@/components/dashboard/home-grid';
import { MonthRuler } from '@/components/dashboard/month-ruler';
import { HomeSummary } from '@/components/dashboard/overview';
import { Reminders } from '@/components/dashboard/reminders';
import { buildSlices } from '@/components/dashboard/slices';
import { SpendPanel, type SpendView } from '@/components/dashboard/spend-panel';
import { PendingList } from '@/components/entries/pending-list';
import { monthSuffix } from '@/components/layout/month-link';
import { Amount, directionOf } from '@/components/money/amount';
import { Card, CardHeader, CardDescription, CardTitle } from '@/components/ui/card';
import { getPrimaryAccount } from '@/db/queries/accounts';
import { getAccountBalance } from '@/db/queries/balance';
import { benefitCreditsTotal, listBenefitCards, payableWallets } from '@/db/queries/benefits';
import { budgetMonthView } from '@/db/queries/budgets';
import { firstStepFacts } from '@/db/queries/first-step';
import { FOUNDING_HOUSEHOLD_ID } from '@/db/founding-household';
import { listLoans } from '@/db/queries/loans';
import { listReminderItems } from '@/db/queries/reminders';
import { listCardMonthViews } from '@/db/queries/cards';
import { listEntries, listPending } from '@/db/queries/entries';
import { listCategories } from '@/db/queries/lookups';
import {
  ADJUSTMENTS_KEY,
  anticipationSavings,
  cashSummary,
  grossSpend,
  listInvoicesDue,
  monthlySpend,
  NO_CATEGORY_KEY,
  total,
} from '@/db/queries/reports';
import {
  addMonths,
  compareDates,
  formatMonthLabel,
  formatMonthShort,
  monthEnd,
  monthStart,
  toMonthParam,
} from '@/domain/dates';
import { firstStepView } from '@/domain/first-step';
import { GuidedTour, HideWhileTour } from '@/components/tour/guided-tour';
import { HOME_TITLE_ID } from '@/lib/first-balance';
import { pendingPayableCents } from '@/domain/pending-total';
import { reminderGroups } from '@/domain/reminders';
import { FIRST_STEP_COOKIE, readFirstStepChoice } from '@/lib/first-step-cookie';
import { resolveMonth } from '@/lib/month';
import { cn } from '@/lib/utils';
import { ensureOccurrences } from '@/server/ensure-occurrences';
import { getPeople, getServiceCtx } from '@/server/session';
import { tourPending } from '@/server/tour';
import { markTourSeenAction } from './actions';

export default async function HomePage({ searchParams }: PageProps<'/'>) {
  const ctx = await getServiceCtx();
  await ensureOccurrences(ctx);
  const { db, today: hoje } = ctx;
  const [session, month, account, firstStep] = await Promise.all([
    auth(),
    resolveMonth(searchParams),
    getPrimaryAccount(db),
    // Família nova (EDU-106): a Família 1 já usava o app e nunca vê o primeiro passo
    ctx.householdId === FOUNDING_HOUSEHOLD_ID ? null : firstStepFacts(db),
  ]);

  if (!account) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Conta principal não configurada</CardTitle>
          <CardDescription>
            A conta principal ainda não foi criada. Quem cuida do servidor configura: em desenvolvimento, com
            o seed (pnpm db:seed); em produção, com a cópia do banco (docs/GUIA.md).
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const firstStepShown =
    firstStep &&
    firstStepView(firstStep, readFirstStepChoice((await cookies()).get(FIRST_STEP_COOKIE)?.value));
  // "Vamos começar" vem antes do tour; ali ele só abre por "Ver o tour de novo" (sem a parada do saldo)
  if (firstStepShown?.welcome)
    return (
      <>
        <Welcome today={hoje} />
        <GuidedTour personKey={ctx.userId} />
      </>
    );

  const current = monthStart(hoje);
  const isCurrentMonth = month === current;
  const end = monthEnd(month);
  const sixMonthsAgo = addMonths(month, -5);
  const [
    balance,
    summary,
    gross,
    monthlyTotals,
    monthlyByMonth,
    savings,
    pending,
    invoicesDue,
    cards,
    entries,
    categories,
    benefitCards,
    benefitCredited,
    loans,
    budgetView,
    reminderItems,
    people,
    tourShown,
  ] = await Promise.all([
    getAccountBalance(db, account.id, hoje),
    cashSummary(db, month, hoje),
    grossSpend(db, month, end, 'category'),
    monthlySpend(db, month, end, 'category'),
    monthlySpend(db, sixMonthsAgo, end, 'month'),
    anticipationSavings(db, month, end),
    listPending(db, month, hoje),
    listInvoicesDue(db, month, hoje),
    listCardMonthViews(db, hoje, month),
    listEntries(db, { month }),
    listCategories(db, { includeArchived: true }),
    listBenefitCards(db, hoje, month),
    benefitCreditsTotal(db, month, end),
    listLoans(db, hoje),
    budgetMonthView(db, month),
    // Lembretes (EDU-61) só no mês atual: atrasadas, vencem hoje e faturas em até 3 dias
    isCurrentMonth ? listReminderItems(db, hoje) : [],
    getPeople(ctx),
    // tour guiado (EDU-163): abre sozinho até a pessoa ver a parada 1 (users.tour_visto_em, EDU-162)
    tourPending(ctx),
  ]);
  if (!summary) return null;

  // gastos por categoria nas duas visões: as 5 maiores e o resto em "Outras"; cada linha abre o detalhe (D75)
  const nameOf = (key: string) =>
    key === ADJUSTMENTS_KEY
      ? 'Ajustes de fatura'
      : key === NO_CATEGORY_KEY
        ? 'Sem categoria'
        : (categories.find((c) => c.id === key)?.name ?? 'Outra');
  const mes = toMonthParam(month);
  const spendView = (byCategory: Map<string, number>, visao: 'mensal' | 'bruto'): SpendView => {
    const totalCents = total(byCategory);
    const items = buildSlices(
      [...byCategory.entries()]
        .map(([key, cents]) => ({ key, name: nameOf(key), cents }))
        .sort((a, b) => b.cents - a.cents),
    ).map((s) => ({
      key: s.key,
      label: s.name,
      cents: s.cents,
      pct: totalCents > 0 ? (s.cents * 100) / totalCents : 0,
      tone: s.key === 'outras' ? ('other' as const) : ('default' as const),
      href: `/relatorios/categoria/${s.key}?mes=${mes}&visao=${visao}&de=inicio`,
    }));
    return {
      totalCents,
      items,
      reportHref: `/relatorios?mes=${mes}${visao === 'bruto' ? '&visao=bruto' : ''}`,
    };
  };

  const columns: ColumnBar[] = Array.from({ length: 6 }, (_, i) => {
    const m = addMonths(sixMonthsAgo, i);
    const cents = monthlyByMonth.get(m) ?? 0;
    return {
      key: m,
      label: formatMonthShort(m).split('/')[0]!,
      longLabel: formatMonthLabel(m),
      cents,
      selected: m === month,
      future: compareDates(m, current) > 0,
    };
  });
  const withData = columns.filter((b) => b.cents > 0);
  const average =
    withData.length > 1 ? Math.round(withData.reduce((s, b) => s + b.cents, 0) / withData.length) : undefined;

  const recent = entries.filter((e) => e.status === 'POSTED').slice(0, 6);
  const suffix = monthSuffix(month, current);
  const monthLabel = formatMonthLabel(month);
  const activeLoans = loans.filter((l) => !l.summary.settled);
  const pendingPayable = pendingPayableCents(pending);
  const invoicesDueTotal = invoicesDue.reduce((sum, i) => sum + i.remainingCents, 0);
  const overdueCount =
    pending.filter(
      (e) => directionOf(e.kind) === 'out' && e.dueDate !== null && compareDates(e.dueDate, hoje) < 0,
    ).length + invoicesDue.filter((i) => compareDates(i.dueDate, hoje) < 0).length;
  // a régua conta a receita atrasada à parte; "A receber" repete o aviso, como "A pagar" (nota da UI no #118)
  const overdueReceiveCount = pending.filter(
    (e) => directionOf(e.kind) === 'in' && e.dueDate !== null && compareDates(e.dueDate, hoje) < 0,
  ).length;
  const budgetLines = [
    ...(budgetView.cap ? [budgetView.cap] : []),
    ...budgetView.lines.filter((l) => l.level !== 'ok').slice(0, 3),
  ];
  const returnTo = `?voltar=${encodeURIComponent(`/${suffix}`)}`;

  return (
    <div className={GRID}>
      {/* D-UI-1: sem "Olá" nem mês repetido; o título fica para leitor de tela */}
      <h1 id={HOME_TITLE_ID} tabIndex={-1} className="sr-only">
        Início
      </h1>
      <GuidedTour personKey={ctx.userId} autoStart={tourShown} onSeen={markTourSeenAction} />

      <div className={cn('flex min-w-0 flex-col gap-3 lg:gap-2', AREA.top)}>
        <HomeSummary
          month={month}
          isCurrentMonth={isCurrentMonth}
          accountName={account.name}
          balanceCents={balance}
          summary={summary}
          overdueCount={overdueCount}
          overdueReceiveCount={overdueReceiveCount}
          suffix={suffix}
          balanceNote={firstStepShown?.balanceNotice && <BalanceNotice />}
          reminders={
            <>
              <Reminders groups={reminderGroups(reminderItems, hoje)} today={hoje} />
              {firstStep && firstStepShown?.steps && (
                <HideWhileTour personKey={ctx.userId} pending={tourShown}>
                  <FirstSteps facts={firstStep} />
                </HideWhileTour>
              )}
            </>
          }
        />
        <MonthRuler
          month={month}
          today={hoje}
          href={`/resumo/previsto${suffix}`}
          pending={[
            ...pending.map((e) => ({ dueDate: e.dueDate, income: directionOf(e.kind) === 'in' })),
            ...invoicesDue.map((i) => ({ dueDate: i.dueDate, income: false })),
          ]}
        />
      </div>

      <HomeSection
        title="Pendentes"
        className={AREA.pending}
        aside={
          pendingPayable > 0 ? (
            <Amount
              cents={pendingPayable}
              direction="out"
              className="text-sm font-medium"
              data-testid="pending-total"
            />
          ) : undefined
        }
      >
        <Sheet>
          <PendingList entries={pending} today={hoje} wallets={payableWallets(benefitCards)} limit={3} />
          {invoicesDue.length > 0 && (
            <Link
              href={`/cartoes${suffix}`}
              data-testid="pending-invoices-note"
              className="flex min-h-11 items-center justify-between gap-2 border-t px-4 py-2.5 text-meta text-muted-foreground transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
            >
              <span>
                Mais {invoicesDue.length} {invoicesDue.length === 1 ? 'fatura' : 'faturas'},{' '}
                <Amount cents={invoicesDueTotal} className="font-semibold text-foreground" />, em Cartões
              </span>
              <ChevronRight className="size-4 shrink-0" aria-hidden />
            </Link>
          )}
        </Sheet>
      </HomeSection>

      <div className={cn('min-w-0', AREA.spend)}>
        <SpendPanel
          monthly={spendView(monthlyTotals, 'mensal')}
          gross={spendView(gross, 'bruto')}
          bars={columns}
          averageCents={average}
          savingsCents={savings}
          monthName={monthLabel.split(' ')[0]!}
        />
      </div>

      <div className={cn('flex min-w-0 flex-col gap-8', AREA.rest)}>
        <HomeSection
          title="Cartões"
          action={{ href: `/cartoes${suffix}`, label: cards.length > 0 ? 'Ver todos' : 'Cadastrar' }}
        >
          <Sheet>
            {cards.length > 0 ? (
              <ul className="divide-y">
                {cards.map((c) => (
                  <CardRow
                    key={c.card.id}
                    s={c}
                    today={hoje}
                    fallbackHref={`/cartoes/${c.card.id}${suffix}`}
                  />
                ))}
              </ul>
            ) : (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                Nenhum cartão cadastrado ainda.
              </p>
            )}
          </Sheet>
        </HomeSection>

        {(budgetView.cap || budgetView.lines.length > 0) && (
          <HomeSection title="Orçamentos" action={{ href: `/orcamentos?mes=${mes}`, label: 'Ver todos' }}>
            <Sheet>
              {budgetLines.length > 0 ? (
                <ul className="divide-y" data-testid="home-budgets">
                  {budgetLines.map((l) => (
                    <BudgetRow key={l.id} line={l} href={`/orcamentos/${l.id}?mes=${mes}`} />
                  ))}
                </ul>
              ) : (
                // só alertas na Início (D79): sem nenhum, a seção diz que está tudo bem
                <p className="px-4 py-4 text-sm text-muted-foreground" data-testid="home-budgets">
                  Tudo no controle no mês.
                </p>
              )}
            </Sheet>
          </HomeSection>
        )}

        {benefitCards.length > 0 && (
          <HomeSection
            title="Benefícios"
            action={{ href: `/cartoes${suffix}#beneficios`, label: 'Ver todos' }}
          >
            <Sheet>
              {benefitCredited > 0 && (
                <p className="border-b px-4 py-2 text-meta text-muted-foreground">
                  Creditado em {monthLabel}: <Amount cents={benefitCredited} direction="in" />
                </p>
              )}
              <ul className="divide-y">
                {benefitCards.map((c) => (
                  <BenefitRow key={c.id} c={c} href={`/beneficios/${c.id}${suffix}`} />
                ))}
              </ul>
            </Sheet>
          </HomeSection>
        )}

        {activeLoans.length > 0 && (
          <HomeSection title="Empréstimos" action={{ href: '/emprestimos', label: 'Ver todos' }}>
            <Sheet>
              <ul className="divide-y">
                {activeLoans.map((l) => (
                  <LoanRow key={l.id} l={l} href={`/emprestimos/${l.id}`} />
                ))}
              </ul>
            </Sheet>
          </HomeSection>
        )}
      </div>

      <HomeSection
        title="Últimos lançamentos"
        className={AREA.recent}
        action={{ href: `/lancamentos?mes=${mes}`, label: 'Ver todos' }}
      >
        <Sheet>
          {recent.length > 0 ? (
            <ul className="divide-y">
              {recent.map((e) => (
                <RecentRow
                  key={e.id}
                  e={e}
                  people={people}
                  href={`/lancamentos/${e.id}${returnTo}`}
                  today={hoje}
                  viewerId={session?.user?.id}
                />
              ))}
            </ul>
          ) : (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              Nenhum lançamento pago em {monthLabel}.
            </p>
          )}
        </Sheet>
      </HomeSection>
    </div>
  );
}
