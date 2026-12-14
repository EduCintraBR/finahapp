import type { Metadata } from 'next';
import { Pencil, Trash2, User } from 'lucide-react';
import { ActionButton } from '@/components/forms/action-button';
import { PageHeader } from '@/components/layout/page-header';
import { NewStockPersonForm, RenameForm } from '@/components/stock/catalog-forms';
import { SheetAction } from '@/components/ui/sheet-action';
import { getServiceCtx } from '@/server/session';
import { listStockPeople } from '@/db/queries/stock';
import { SUGGESTED_PEOPLE } from '@/domain/stock/catalog';
import { archiveStockPersonAction, createSuggestedStockPeopleAction } from '../actions';

export const metadata: Metadata = { title: 'Pessoas' };

const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';

/**
 * Pessoas e bichos da casa (D89): servem só para dizer "para quem" é um produto (ex.: o remédio da Liz). Não são
 * usuários do app. Remover arquiva; os produtos que já eram dela continuam mostrando o nome.
 */
export default async function StockPeoplePage() {
  const { db } = await getServiceCtx();
  const people = await listStockPeople(db);
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader
        title="Pessoas"
        description="Para quem são os produtos: vocês, a filha e os bichos."
        back={{ href: '/casa/mais', label: 'Mais' }}
      />
      {people.length === 0 && (
        <section
          aria-label="Começar pelos sugeridos"
          className="space-y-3 rounded-lg border bg-card p-4 sm:p-5"
        >
          <div className="space-y-1">
            <h2 className={H2}>Começar pelos sugeridos</h2>
            <p className="text-meta text-muted-foreground">
              Cria vocês dois ({SUGGESTED_PEOPLE.join(' e ')} entram também). Dá para mudar depois.
            </p>
          </div>
          <ActionButton
            action={createSuggestedStockPeopleAction}
            fields={{}}
            label="Usar os sugeridos"
            pendingLabel="Criando…"
            variant="default"
          />
        </section>
      )}
      <section aria-label="Nova pessoa ou bicho" className="space-y-3 rounded-lg border bg-card p-4 sm:p-5">
        <div className="space-y-1">
          <h2 className={H2}>Nova pessoa ou bicho</h2>
          <p className="text-meta text-muted-foreground">
            Nome como você chama: Eduardo, Viviane, Liz, Molly…
          </p>
        </div>
        <NewStockPersonForm />
      </section>
      {people.length > 0 && (
        <section
          aria-label="Pessoas e bichos cadastrados"
          className="overflow-hidden rounded-lg border bg-card"
        >
          <ul className="divide-y" data-testid="stock-people">
            {people.map((p) => (
              <li key={p.id} className="flex min-h-16 items-center gap-3 px-4 py-2 pointer-fine:min-h-13">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
                  <User aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate text-base font-[550]">{p.name}</span>
                <SheetAction
                  label={`Renomear ${p.name}`}
                  title="Renomear"
                  iconOnly
                  icon={<Pencil aria-hidden />}
                  variant="ghost"
                >
                  <RenameForm kind="person" id={p.id} name={p.name} />
                </SheetAction>
                <ActionButton
                  action={archiveStockPersonAction}
                  fields={{ id: p.id }}
                  label={`Remover ${p.name}`}
                  variant="destructive"
                  icon={<Trash2 aria-hidden />}
                  confirm={{
                    title: `Remover ${p.name}?`,
                    description:
                      'Sai das escolhas. Os produtos que já eram dela deixam de mostrar o nome quando você os editar.',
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
