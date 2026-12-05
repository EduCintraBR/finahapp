import { auth } from '@/auth';
import { compactBRL } from '@/components/charts/compact';
import type { ColumnBar } from '@/components/charts/column-chart';
import {
  BenefitRow,
  BudgetRow,
  CardRow,
  HomeSection,
  LoanRow,
  RecentRow,
  Sheet,
} from '@/components/dashboard/home-panels';
import { MonthRuler } from '@/components/dashboard/month-ruler';
import { HomeSummary } from '@/components/dashboard/overview';
import { buildSlices } from '@/components/dashboard/slices';
import { SpendPanel, type SpendView } from '@/components/dashboard/spend-panel';
import { PendingList } from '@/components/entries/pending-list';
import { monthSuffix } from '@/components/layout/month-link';
import { Amount, directionOf } from '@/components/money/amount';
import { Card, CardHeader, CardDescription, CardTitle } from '@/components/ui/card';
import { getDb } from '@/db/client';
import { getPrimaryAccount } from '@/db/queries/accounts';
import { getAccountBalance } from '@/db/queries/balance';
import { benefitCreditsTotal, listBenefitCards, payableWallets } from '@/db/queries/benefits';
import { budgetMonthView } from '@/db/queries/budgets';
import { listLoans } from '@/db/queries/loans';
import { listCardMonthViews } from '@/db/queries/cards';
import { listEntries, listPending } from '@/db/queries/entries';
import { listCategories } from '@/db/queries/lookups';
import {
  ADJUSTMENTS_KEY,
  anticipationSavings,
  cashSummary,
  grossSpend,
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
  today,
  toMonthParam,
} from '@/domain/dates';
import { pendingPayableCents } from '@/domain/pending-total';
import { resolveMonth } from '@/lib/month';
import { cn } from '@/lib/utils';
import { ensureOccurrences } from '@/server/ensure-occurrences';

/**
 * Início (U3, DESIGN.md §6 "Início"). A ordem muda por faixa, com o mesmo conteúdo:
 * - < 768px: Saldo → Previsto → 4 números → régua → Pendentes (3, com "Paguei", na 1ª tela) → Gastos do mês →
 *   Cartões → Orçamentos → Benefícios → Empréstimos → Últimos lançamentos (`order-*` numa coluna só);
 * - 768–1023px (iPad retrato): Saldo e régua na largura toda; Pendentes (com Cartões, Orçamentos…) e Gastos lado a
 *   lado; Últimos lançamentos no fim, na largura toda;
 * - ≥ 1024px: coluna principal (Saldo, 4 números, régua, Gastos) e coluna lateral (Pendentes, Cartões, Orçamentos,
 *   Benefícios, Empréstimos, Últimos lançamentos).
 * As colunas são `contents` abaixo de 1024px para que a ordem valha entre elas. O DOM segue as colunas do desktop.
 */
const ORDER = {
  summary: 'order-1',
  ruler: 'order-2',
  pending: 'order-3',
  spend: 'order-4',
  cards: 'order-5',
  budgets: 'order-6',
  benefits: 'order-7',
  loans: 'order-8',
  recent: 'order-9',
} as const;
const COLUMN = 'lg:flex lg:min-w-0 lg:flex-col lg:gap-8';

export default async function HomePage({ searchParams }: PageProps<'/'>) {
  await ensureOccurrences();
  const db = getDb();
  const hoje = today();
  const [session, month, account] = await Promise.all([
    auth(),
    resolveMonth(searchParams),
    getPrimaryAccount(db),
  ]);

  if (!account) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Conta principal não configurada</CardTitle>
          <CardDescription>Rode o seed (pnpm db:seed) com o saldo inicial no .env.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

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
    cards,
    entries,
    categories,
    benefitCards,
    benefitCredited,
    loans,
    budgetView,
  ] = await Promise.all([
    getAccountBalance(db, account.id, hoje),
    cashSummary(db, month, hoje),
    grossSpend(db, month, end, 'category'),
    monthlySpend(db, month, end, 'category'),
    monthlySpend(db, sixMonthsAgo, end, 'month'),
    anticipationSavings(db, month, end),
    listPending(db, month, hoje),
    listCardMonthViews(db, hoje, month),
    listEntries(db, { month }),
    listCategories(db, { includeArchived: true }),
    listBenefitCards(db, hoje, month),
    benefitCreditsTotal(db, month, end),
    listLoans(db, hoje),
    budgetMonthView(db, month),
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
      short: compactBRL(cents),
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
  const overdueCount = pending.filter(
    (e) => directionOf(e.kind) === 'out' && e.dueDate !== null && compareDates(e.dueDate, hoje) < 0,
  ).length;
  const budgetLines = [
    ...(budgetView.cap ? [budgetView.cap] : []),
    ...budgetView.lines.filter((l) => l.level !== 'ok').slice(0, 3),
  ];
  const returnTo = `?voltar=${encodeURIComponent(`/${suffix}`)}`;

  return (
    <div className="flex flex-col gap-8 md:grid md:grid-cols-2 md:items-start md:gap-x-6 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
      {/* D-UI-1: sem "Olá" nem mês repetido; o título fica para leitor de tela */}
      <h1 className="sr-only">Início</h1>

      {/* coluna principal (≥ 1024px): o mês */}
      <div className={`contents ${COLUMN} lg:col-start-1 lg:row-start-1`}>
        <div className={cn(ORDER.summary, 'md:col-span-2 md:row-start-1')}>
          <HomeSummary
            month={month}
            isCurrentMonth={isCurrentMonth}
            accountName={account.name}
            balanceCents={balance}
            summary={summary}
            overdueCount={overdueCount}
            suffix={suffix}
          />
        </div>
        <div className={cn(ORDER.ruler, '-mt-5 md:col-span-2 md:row-start-2 lg:-mt-6')}>
          <MonthRuler
            month={month}
            today={hoje}
            href={`/resumo/previsto${suffix}`}
            pending={pending.map((e) => ({ dueDate: e.dueDate, income: directionOf(e.kind) === 'in' }))}
          />
        </div>
        <div className={cn(ORDER.spend, 'md:col-start-2 md:row-start-3')}>
          <SpendPanel
            monthly={spendView(monthlyTotals, 'mensal')}
            gross={spendView(gross, 'bruto')}
            bars={columns}
            averageCents={average}
            savingsCents={savings}
            monthName={monthLabel.split(' ')[0]!}
          />
        </div>
      </div>

      {/* coluna lateral (≥ 1024px): os compromissos; no iPad retrato, ao lado dos Gastos */}
      <div className={`contents ${COLUMN} lg:col-start-2 lg:row-start-1`}>
        <div className="contents md:col-start-1 md:row-start-3 md:flex md:flex-col md:gap-8">
          <HomeSection
            title="Pendentes"
            className={ORDER.pending}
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
            </Sheet>
          </HomeSection>

          <HomeSection
            title="Cartões"
            className={ORDER.cards}
            action={{ href: `/cartoes${suffix}`, label: cards.length > 0 ? 'Ver todos' : 'Cadastrar' }}
          >
            <Sheet>
              {cards.length > 0 ? (
                <ul className="divide-y">
                  {cards.map((c) => (
                    <CardRow key={c.card.id} s={c} fallbackHref={`/cartoes/${c.card.id}${suffix}`} />
                  ))}
                </ul>
              ) : (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                  Nenhum cartão cadastrado ainda.
                </p>
              )}
            </Sheet>
          </HomeSection>

          {budgetLines.length > 0 && (
            <HomeSection
              title="Orçamentos"
              className={ORDER.budgets}
              action={{ href: `/orcamentos?mes=${mes}`, label: 'Ver todos' }}
            >
              <Sheet>
                <ul className="divide-y" data-testid="home-budgets">
                  {budgetLines.map((l) => (
                    <BudgetRow key={l.id} line={l} href={`/orcamentos/${l.id}?mes=${mes}`} />
                  ))}
                </ul>
              </Sheet>
            </HomeSection>
          )}

          {benefitCards.length > 0 && (
            <HomeSection
              title="Benefícios"
              className={ORDER.benefits}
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
            <HomeSection
              title="Empréstimos"
              className={ORDER.loans}
              action={{ href: '/emprestimos', label: 'Ver todos' }}
            >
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
          className={cn(ORDER.recent, 'md:col-span-2 md:row-start-4')}
          action={{ href: `/lancamentos?mes=${mes}`, label: 'Ver todos' }}
        >
          <Sheet>
            {recent.length > 0 ? (
              <ul className="divide-y">
                {recent.map((e) => (
                  <RecentRow
                    key={e.id}
                    e={e}
                    href={`/lancamentos/${e.id}${returnTo}`}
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
    </div>
  );
}
