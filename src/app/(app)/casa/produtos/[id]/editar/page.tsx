import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/forms/action-button';
import { FormCard } from '@/components/forms/form-card';
import { PageHeader } from '@/components/layout/page-header';
import { ProductForm } from '@/components/stock/stock-forms';
import { CardContent } from '@/components/ui/card';
import { getServiceCtx } from '@/server/session';
import { listStockCategories, listStockLocations, listStockPeople, productDetail } from '@/db/queries/stock';
import { medicineCategoryIds } from '@/domain/stock/catalog';
import { today } from '@/domain/dates';
import { archiveStockProductAction } from '../../../actions';

export const metadata: Metadata = { title: 'Editar produto' };

export default async function EditProductPage({ params }: PageProps<'/casa/produtos/[id]/editar'>) {
  const { id } = await params;
  const { db } = await getServiceCtx();
  const [detail, categories, locations, people] = await Promise.all([
    productDetail(db, id, today()),
    listStockCategories(db),
    listStockLocations(db),
    listStockPeople(db),
  ]);
  if (!detail || detail.product.archivedAt) notFound();
  const { product, lots } = detail;

  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader
        title="Editar produto"
        description={product.categoryLabel}
        back={{ href: `/casa/produtos/${id}`, label: product.name }}
      />
      <FormCard>
        <CardContent>
          <ProductForm
            categories={categories}
            locations={locations}
            people={people}
            medicineCategoryIds={medicineCategoryIds(categories)}
            product={{ ...product, hasLots: lots.length > 0 }}
          />
        </CardContent>
      </FormCard>
      {product.packages === 0 && (
        <div className="max-md:pb-2">
          <ActionButton
            action={archiveStockProductAction}
            fields={{ id }}
            label="Arquivar produto"
            variant="destructive"
            confirm={{
              title: `Arquivar ${product.name}?`,
              description:
                'Sai das listas e da busca. Nada é apagado: o histórico e o código dos lotes continuam guardados.',
              confirmLabel: 'Arquivar',
            }}
          />
        </div>
      )}
    </div>
  );
}
