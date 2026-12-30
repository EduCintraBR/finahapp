import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/layout/page-header';
import { RotationList } from '@/components/stock/rotation-list';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/states';
import { getServiceCtx } from '@/server/session';
import { rotationLots, type RotationLot } from '@/db/queries/stock';
import { today } from '@/domain/dates';

export const metadata: Metadata = { title: 'Rodízio' };

const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';

function Section({
  title,
  description,
  lots,
  hoje,
}: {
  title: string;
  description: string;
  lots: RotationLot[];
  hoje: string;
}) {
  if (lots.length === 0) return null;
  return (
    <section aria-label={title} className="overflow-hidden rounded-lg border bg-card">
      <header className="space-y-1 border-b px-4 py-3">
        <h2 className={H2}>
          {title} <span className="font-normal text-muted-foreground">({lots.length})</span>
        </h2>
        <p className="text-meta text-muted-foreground">{description}</p>
      </header>
      <RotationList lots={lots} today={hoje} />
    </section>
  );
}

/**
 * Rodízio (D85): os lotes com estoque da casa toda, na ordem de uso. Primeiro o que pede atenção (vencido,
 * vencendo em 30 dias, conferência que chegou), depois o resto, com a idade de cada lote.
 */
export default async function RotationPage() {
  const hoje = today();
  const { db } = await getServiceCtx();
  const lots = await rotationLots(db, hoje);
  const attention = lots.filter((l) => l.expiry === 'expired' || l.expiry === 'soon' || l.checkDue);
  const rest = lots.filter((l) => !attention.includes(l));

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader
        title="Rodízio"
        description="O que vence primeiro vem antes. Use, troque ou confira o que está marcado."
      />
      {lots.length === 0 ? (
        <div className="rounded-lg border bg-card">
          <EmptyState
            action={
              <Button asChild variant="outline" className="h-11">
                <Link href="/casa/entrada">Dar entrada</Link>
              </Button>
            }
          >
            Nenhum lote com estoque ainda.
          </EmptyState>
        </div>
      ) : (
        <>
          <Section
            title="Pede atenção"
            description="Vencido, vencendo nos próximos 30 dias ou com a conferência na data."
            lots={attention}
            hoje={hoje}
          />
          <Section title="Em dia" description="Na ordem de uso." lots={rest} hoje={hoje} />
        </>
      )}
    </div>
  );
}
