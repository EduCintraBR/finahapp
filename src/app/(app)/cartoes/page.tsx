import type { Metadata } from 'next';
import Link from 'next/link';
import { CreditCard, Plus, Utensils } from 'lucide-react';
import { BenefitSummaryCard } from '@/components/benefits/benefit-summary';
import { CardSummaryCard } from '@/components/cards/card-summary';
import { Button } from '@/components/ui/button';
import { getDb } from '@/db/client';
import { listBenefitCards } from '@/db/queries/benefits';
import { listCardMonthViews } from '@/db/queries/cards';
import { monthSuffix } from '@/components/layout/month-link';
import { ScrollToHash } from '@/components/layout/scroll-to-hash';
import { monthStart, today } from '@/domain/dates';
import { resolveMonth } from '@/lib/month';
import { ensureOccurrences } from '@/server/ensure-occurrences';

export const metadata: Metadata = { title: 'Cartões' };

export default async function CardsPage({ searchParams }: PageProps<'/cartoes'>) {
  await ensureOccurrences(); // assinaturas no cartão do mês
  const hoje = today();
  const month = await resolveMonth(searchParams);
  const [summaries, benefits] = await Promise.all([
    listCardMonthViews(getDb(), hoje, month),
    listBenefitCards(getDb(), hoje, month),
  ]);
  const suffix = monthSuffix(month, monthStart(hoje));
  const cards = summaries.filter((s) => s.card.kind === 'CARD');
  const stores = summaries.filter((s) => s.card.kind === 'STORE_CREDIT');
  return (
    <div className="space-y-4">
      {/* o Mais leva a /cartoes#beneficios: rola até lá depois do esqueleto do loading.tsx */}
      <ScrollToHash />
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Cartões</h1>
        <div className="flex gap-1">
          {summaries.length > 0 && (
            <Button asChild size="sm" variant="ghost">
              <Link href="/lancamentos/novo?tipo=cartao">
                <CreditCard aria-hidden /> Compra
              </Link>
            </Button>
          )}
          <Button asChild size="sm">
            <Link href="/cartoes/novo">
              <Plus aria-hidden /> Cartão
            </Link>
          </Button>
        </div>
      </div>
      {cards.length === 0 && benefits.length === 0 && stores.length === 0 ? (
        <div className="rounded-xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          Nenhum cartão cadastrado. Cadastre o primeiro com os dias de fechamento e vencimento da fatura.
        </div>
      ) : cards.length === 0 ? null : (
        <div className="grid gap-4 sm:grid-cols-2">
          {cards.map((s) => (
            <CardSummaryCard key={s.card.id} s={s} href={`/cartoes/${s.card.id}${suffix}`} />
          ))}
        </div>
      )}

      {/* #crediarios: crédito de loja (D73) */}
      <section id="crediarios" aria-label="Crediários" className="scroll-mt-20 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 text-lg font-semibold tracking-tight">Crediários</h2>
          <Button asChild size="sm" variant="outline">
            <Link href="/cartoes/novo?tipo=crediario">
              <Plus aria-hidden /> Crediário
            </Link>
          </Button>
        </div>
        {stores.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-card px-4 py-6 text-center text-sm text-muted-foreground">
            Shopee Parcelado, carnê Magalu… Cadastre o crédito da loja: o app monta as faturas, acompanha o
            limite e mostra os juros de cada compra.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {stores.map((s) => (
              <CardSummaryCard key={s.card.id} s={s} href={`/cartoes/${s.card.id}${suffix}`} />
            ))}
          </div>
        )}
      </section>

      {/* #beneficios: destino do item "Benefícios" do Mais e da sidebar */}
      <section id="beneficios" aria-label="Cartões de benefícios" className="scroll-mt-20 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 text-lg font-semibold tracking-tight">Cartões de benefícios</h2>
          <div className="flex gap-1">
            {benefits.length > 0 && (
              <Button asChild size="sm" variant="ghost">
                <Link href="/lancamentos/novo?tipo=beneficio">
                  <Utensils aria-hidden /> Gasto
                </Link>
              </Button>
            )}
            <Button asChild size="sm" variant="outline">
              <Link href="/beneficios/novo">
                <Plus aria-hidden /> Benefício
              </Link>
            </Button>
          </div>
        </div>
        {benefits.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-card px-4 py-6 text-center text-sm text-muted-foreground">
            Vale-refeição, multibenefícios… Cadastre o cartão pré-pago da empresa: o app credita todo mês e
            acompanha o saldo de cada carteira.
          </p>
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
