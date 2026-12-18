import type { Metadata } from 'next';
import Link from 'next/link';
import { CreditCard, Plus, Utensils } from 'lucide-react';
import { BenefitSummaryCard } from '@/components/benefits/benefit-summary';
import { CardSummaryCard } from '@/components/cards/card-summary';
import { monthSuffix } from '@/components/layout/month-link';
import { PageHeader } from '@/components/layout/page-header';
import { ScrollToHash } from '@/components/layout/scroll-to-hash';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/states';
import { listBenefitCards } from '@/db/queries/benefits';
import { listCardMonthViews } from '@/db/queries/cards';
import { monthStart } from '@/domain/dates';
import { resolveMonth } from '@/lib/month';
import { ensureOccurrences } from '@/server/ensure-occurrences';
import { getServiceCtx } from '@/server/session';

export const metadata: Metadata = { title: 'Cartões' };

export default async function CardsPage({ searchParams }: PageProps<'/cartoes'>) {
  const ctx = await getServiceCtx();
  await ensureOccurrences(ctx); // assinaturas no cartão do mês
  const { db, today: hoje } = ctx;
  const month = await resolveMonth(searchParams);
  const [summaries, benefits] = await Promise.all([
    listCardMonthViews(db, hoje, month),
    listBenefitCards(db, hoje, month),
  ]);
  const suffix = monthSuffix(month, monthStart(hoje));
  const cards = summaries.filter((s) => s.card.kind === 'CARD');
  const stores = summaries.filter((s) => s.card.kind === 'STORE_CREDIT');

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {/* o Mais leva a /cartoes#beneficios: rola até lá depois do esqueleto do loading.tsx */}
      <ScrollToHash />
      <PageHeader
        title="Cartões"
        actions={
          <>
            {summaries.length > 0 && (
              <Button asChild size="sm" variant="outline" className="focus-visible:outline-offset-2">
                <Link href="/lancamentos/novo?tipo=cartao">
                  <CreditCard aria-hidden /> Compra
                </Link>
              </Button>
            )}
            <Button asChild size="sm" className="focus-visible:outline-offset-2">
              <Link href="/cartoes/novo">
                <Plus aria-hidden /> Cartão
              </Link>
            </Button>
          </>
        }
      />

      {cards.length === 0 && benefits.length === 0 && stores.length === 0 ? (
        <div className="rounded-lg border bg-card">
          <EmptyState>
            Nenhum cartão cadastrado. Cadastre o primeiro com os dias de fechamento e vencimento da fatura.
          </EmptyState>
        </div>
      ) : cards.length === 0 ? null : (
        <div className="grid gap-4 sm:grid-cols-2">
          {cards.map((s) => (
            <CardSummaryCard key={s.card.id} s={s} today={hoje} href={`/cartoes/${s.card.id}${suffix}`} />
          ))}
        </div>
      )}

      {/* #crediarios: crédito de loja (D73) */}
      <section id="crediarios" aria-label="Crediários" className="scroll-mt-20 space-y-3">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 text-[1.1875rem] font-semibold tracking-[-0.01em]">Crediários</h2>
          <Button asChild size="sm" variant="outline" className="focus-visible:outline-offset-2">
            <Link href="/cartoes/novo?tipo=crediario">
              <Plus aria-hidden /> Crediário
            </Link>
          </Button>
        </div>
        {stores.length === 0 ? (
          <div className="rounded-lg border bg-card">
            <EmptyState>
              Shopee Parcelado, carnê Magalu… Cadastre o crédito da loja: o app monta as faturas, acompanha o
              limite e mostra os juros de cada compra.
            </EmptyState>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {stores.map((s) => (
              <CardSummaryCard key={s.card.id} s={s} today={hoje} href={`/cartoes/${s.card.id}${suffix}`} />
            ))}
          </div>
        )}
      </section>

      {/* #beneficios: destino do item "Benefícios" do Mais e da sidebar */}
      <section id="beneficios" aria-label="Cartões de benefícios" className="scroll-mt-20 space-y-3">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 text-[1.1875rem] font-semibold tracking-[-0.01em]">Cartões de benefícios</h2>
          <div className="flex gap-2">
            {benefits.length > 0 && (
              <Button asChild size="sm" variant="outline" className="focus-visible:outline-offset-2">
                <Link href="/lancamentos/novo?tipo=beneficio">
                  <Utensils aria-hidden /> Gasto
                </Link>
              </Button>
            )}
            <Button asChild size="sm" variant="outline" className="focus-visible:outline-offset-2">
              <Link href="/beneficios/novo">
                <Plus aria-hidden /> Benefício
              </Link>
            </Button>
          </div>
        </div>
        {benefits.length === 0 ? (
          <div className="rounded-lg border bg-card">
            <EmptyState>
              Vale-refeição, multibenefícios… Cadastre o cartão pré-pago da empresa: o app credita todo mês e
              acompanha o saldo de cada carteira.
            </EmptyState>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {benefits.map((c) => (
              <BenefitSummaryCard key={c.id} c={c} href={`/beneficios/${c.id}${suffix}`} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
