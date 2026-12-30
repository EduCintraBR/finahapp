import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { ProductList } from '@/components/stock/product-list';
import { StockSearchForm } from '@/components/stock/search-form';
import { Button } from '@/components/ui/button';
import { chipVariants } from '@/components/ui/chip';
import { EmptyState } from '@/components/ui/states';
import { getServiceCtx } from '@/server/session';
import { listStockCategories, stockOverview, type ProductSummary } from '@/db/queries/stock';
import { today } from '@/domain/dates';

export const metadata: Metadata = { title: 'Estoque' };

/**
 * Estoque por categoria (D81): chips das categorias no topo; a lista agrupa pela categoria (ou, dentro de uma
 * categoria, pelas subcategorias), com quanto tem, onde fica e a próxima validade.
 */
export default async function StockPage({ searchParams }: PageProps<'/casa/estoque'>) {
  const { categoria } = await searchParams;
  const { db } = await getServiceCtx();
  const [categories, products] = await Promise.all([listStockCategories(db), stockOverview(db, today())]);
  const tops = categories.filter((c) => c.parentId === null);
  const selected = tops.find((c) => c.id === categoria);
  const shown = selected ? products.filter((p) => p.topCategoryId === selected.id) : products;

  // dentro de uma categoria, agrupa pela subcategoria ("geral" = direto na categoria); sem filtro, pela categoria
  const groups = new Map<string, ProductSummary[]>();
  for (const p of shown) {
    const key = selected
      ? p.categoryId === selected.id
        ? selected.name
        : p.categoryName
      : (tops.find((t) => t.id === p.topCategoryId)?.name ?? p.categoryLabel);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) =>
    selected && a === selected.name ? -1 : selected && b === selected.name ? 1 : a.localeCompare(b, 'pt-BR'),
  );
  const newHref = selected ? `/casa/produtos/novo?categoria=${selected.id}` : '/casa/produtos/novo';

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader
        title={selected?.name ?? 'Estoque'}
        description={`${shown.length} ${shown.length === 1 ? 'produto' : 'produtos'}`}
        actions={
          <Button asChild>
            <Link href={newHref}>
              <Plus aria-hidden /> Produto
            </Link>
          </Button>
        }
      />
      <StockSearchForm />
      {tops.length > 0 && (
        // a fileira rola de lado: py-1 para o alvo de 44px dos chips não ser cortado
        <nav aria-label="Categorias" className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1">
          <Link
            href="/casa/estoque"
            aria-current={!selected ? 'page' : undefined}
            className={chipVariants({ active: !selected })}
          >
            Todas
          </Link>
          {tops.map((t) => (
            <Link
              key={t.id}
              href={`/casa/estoque?categoria=${t.id}`}
              aria-current={selected?.id === t.id ? 'page' : undefined}
              className={chipVariants({ active: selected?.id === t.id })}
            >
              {t.name}
            </Link>
          ))}
        </nav>
      )}

      {shown.length === 0 ? (
        <div className="rounded-lg border bg-card">
          <EmptyState
            action={
              <Button asChild variant="outline">
                <Link href={tops.length === 0 ? '/casa' : newHref}>
                  {tops.length === 0 ? 'Começar pelas categorias' : 'Cadastrar produto'}
                </Link>
              </Button>
            }
          >
            {selected ? `Nenhum produto em ${selected.name} ainda.` : 'Nenhum produto cadastrado ainda.'}
          </EmptyState>
        </div>
      ) : (
        ordered.map(([name, items]) => (
          <section key={name} aria-label={name} className="overflow-hidden rounded-lg border bg-card">
            <header className="flex min-h-12 items-center border-b px-4">
              <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">{name}</h2>
            </header>
            <ProductList products={items} />
          </section>
        ))
      )}
    </div>
  );
}
