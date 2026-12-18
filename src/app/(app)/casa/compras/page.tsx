import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/layout/page-header';
import { ShoppingList } from '@/components/stock/shopping-list';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/states';
import { getServiceCtx } from '@/server/session';
import { shoppingItems, stockOverview } from '@/db/queries/stock';
import { today } from '@/domain/dates';

export const metadata: Metadata = { title: 'Lista de compras' };

const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';

/**
 * Lista de compras (D86): gerada na hora a partir do estoque, nunca guardada. Mostra o que está acabando (abaixo do
 * mínimo) e o que ainda está abaixo da meta, com quanto falta; "Comprei" abre a entrada já preenchida.
 */
export default async function ShoppingPage() {
  const { db } = await getServiceCtx();
  const items = shoppingItems(await stockOverview(db, today()));
  const low = items.filter((i) => i.need.belowMin);
  const rest = items.filter((i) => !i.need.belowMin);

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader
        title="Lista de compras"
        description="O que falta para chegar na meta de cada produto. Muda sozinha conforme você usa e dá entrada."
      />
      {items.length === 0 ? (
        <div className="rounded-lg border bg-card">
          <EmptyState
            action={
              <Button asChild variant="outline">
                <Link href="/casa/estoque">Ver o estoque</Link>
              </Button>
            }
          >
            Nada para comprar agora. Defina o estoque mínimo e a meta no cadastro do produto para a lista
            aparecer.
          </EmptyState>
        </div>
      ) : (
        <>
          {low.length > 0 && (
            <section aria-label="Acabando" className="overflow-hidden rounded-lg border bg-card">
              <header className="space-y-1 border-b px-4 py-3">
                <h2 className={H2}>
                  Acabando <span className="font-normal text-muted-foreground">({low.length})</span>
                </h2>
                <p className="text-meta text-muted-foreground">Abaixo do estoque mínimo.</p>
              </header>
              <ShoppingList items={low} />
            </section>
          )}
          {rest.length > 0 && (
            <section aria-label="Abaixo da meta" className="overflow-hidden rounded-lg border bg-card">
              <header className="space-y-1 border-b px-4 py-3">
                <h2 className={H2}>
                  Abaixo da meta <span className="font-normal text-muted-foreground">({rest.length})</span>
                </h2>
                <p className="text-meta text-muted-foreground">Ainda acima do mínimo, mas fora da meta.</p>
              </header>
              <ShoppingList items={rest} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
