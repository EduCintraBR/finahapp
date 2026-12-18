import type { Metadata } from 'next';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { ActionButton } from '@/components/forms/action-button';
import { PageHeader } from '@/components/layout/page-header';
import { NewStockCategoryForm, RenameForm } from '@/components/stock/catalog-forms';
import { StockCategoryIcon } from '@/components/stock/stock-icons';
import { SheetAction } from '@/components/ui/sheet-action';
import { getServiceCtx } from '@/server/session';
import { listStockCategories, type StockCategoryRow } from '@/db/queries/stock';
import { archiveStockCategoryAction, createSuggestedStockCategoriesAction } from '../actions';

export const metadata: Metadata = { title: 'Categorias da Casa' };

const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';

function Row({ c, sub = false }: { c: StockCategoryRow; sub?: boolean }) {
  return (
    <li
      className={
        sub
          ? 'flex min-h-14 items-center gap-3 py-2 pr-4 pl-15 pointer-fine:min-h-11'
          : 'flex min-h-16 items-center gap-3 px-4 py-2 pointer-fine:min-h-13'
      }
    >
      {!sub && (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
          <StockCategoryIcon name={c.icon} />
        </span>
      )}
      <span
        className={sub ? 'min-w-0 flex-1 truncate text-sm' : 'min-w-0 flex-1 truncate text-base font-[550]'}
      >
        {c.name}
      </span>
      <SheetAction
        label={`Renomear ${c.name}`}
        title="Renomear"
        iconOnly
        icon={<Pencil aria-hidden />}
        variant="ghost"
      >
        <RenameForm kind="category" id={c.id} name={c.name} />
      </SheetAction>
      <ActionButton
        action={archiveStockCategoryAction}
        fields={{ id: c.id }}
        label={`Remover ${c.name}`}
        variant="destructive"
        icon={<Trash2 aria-hidden />}
        confirm={{
          title: `Remover ${c.name}?`,
          description: 'Sai das escolhas. Só dá para remover sem produtos e sem subcategorias dentro.',
          confirmLabel: 'Remover',
        }}
      />
    </li>
  );
}

/** Categorias da Casa (D81): 2 níveis, independentes das financeiras. Remover arquiva; nada é apagado. */
export default async function StockCategoriesPage() {
  const { db } = await getServiceCtx();
  const categories = await listStockCategories(db);
  const tops = categories.filter((c) => c.parentId === null);

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader
        title="Categorias"
        description="Da Casa: separadas das categorias de gastos."
        back={{ href: '/casa/mais', label: 'Mais' }}
        actions={
          <SheetAction label="Nova" title="Nova categoria" icon={<Plus aria-hidden />} variant="default">
            <NewStockCategoryForm parents={tops} />
          </SheetAction>
        }
      />
      {tops.length === 0 ? (
        <section
          aria-label="Nenhuma categoria ainda"
          className="space-y-4 rounded-lg border bg-card p-4 sm:p-5"
        >
          <div className="space-y-1">
            <h2 className={H2}>Nenhuma categoria ainda</h2>
            <p className="text-sm text-muted-foreground">Use as sugeridas ou crie as suas pelo botão Nova.</p>
          </div>
          <ActionButton
            action={createSuggestedStockCategoriesAction}
            fields={{}}
            label="Usar categorias sugeridas"
            pendingLabel="Criando…"
            variant="default"
          />
        </section>
      ) : (
        <section aria-label="Categorias da Casa" className="overflow-hidden rounded-lg border bg-card">
          <ul className="divide-y" data-testid="stock-categories">
            {tops.map((t) => {
              const children = categories.filter((c) => c.parentId === t.id);
              return (
                <li key={t.id}>
                  <ul className="divide-y">
                    <Row c={t} />
                    {children.map((c) => (
                      <Row key={c.id} c={c} sub />
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
