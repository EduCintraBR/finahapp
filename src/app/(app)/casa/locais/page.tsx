import type { Metadata } from 'next';
import { MapPin, Pencil, Trash2 } from 'lucide-react';
import { ActionButton } from '@/components/forms/action-button';
import { PageHeader } from '@/components/layout/page-header';
import { NewStockLocationForm, RenameForm } from '@/components/stock/catalog-forms';
import { SheetAction } from '@/components/ui/sheet-action';
import { getServiceCtx } from '@/server/session';
import { listStockLocations } from '@/db/queries/stock';
import { archiveStockLocationAction } from '../actions';

export const metadata: Metadata = { title: 'Locais' };

const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';

/** Locais da Casa (D81): onde as coisas ficam. Remover arquiva; os lotes que estão lá continuam com o nome. */
export default async function StockLocationsPage() {
  const { db } = await getServiceCtx();
  const locations = await listStockLocations(db);
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader
        title="Locais"
        description="Onde as coisas ficam, para saber onde procurar."
        back={{ href: '/casa/mais', label: 'Mais' }}
      />
      <section aria-label="Novo local" className="space-y-3 rounded-lg border bg-card p-4 sm:p-5">
        <div className="space-y-1">
          <h2 className={H2}>Novo local</h2>
          <p className="text-meta text-muted-foreground">
            Despensa, Área de serviço, Armário do banheiro, Caixa de remédios…
          </p>
        </div>
        <NewStockLocationForm />
      </section>
      {locations.length > 0 && (
        <section aria-label="Locais cadastrados" className="overflow-hidden rounded-lg border bg-card">
          <ul className="divide-y" data-testid="stock-locations">
            {locations.map((l) => (
              <li key={l.id} className="flex min-h-16 items-center gap-3 px-4 py-2 pointer-fine:min-h-13">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
                  <MapPin aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate text-base font-[550]">{l.name}</span>
                <SheetAction
                  label={`Renomear ${l.name}`}
                  title="Renomear"
                  iconOnly
                  icon={<Pencil aria-hidden />}
                  variant="ghost"
                >
                  <RenameForm kind="location" id={l.id} name={l.name} />
                </SheetAction>
                <ActionButton
                  action={archiveStockLocationAction}
                  fields={{ id: l.id }}
                  label={`Remover ${l.name}`}
                  variant="destructive"
                  icon={<Trash2 aria-hidden />}
                  confirm={{
                    title: `Remover ${l.name}?`,
                    description: 'Sai das escolhas. Os lotes que estão lá continuam mostrando o nome.',
                    confirmLabel: 'Remover',
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
