import type { ProductSummary } from '@/db/queries/stock';
import { ListRow } from '@/components/ui/list-row';
import { cn } from '@/lib/utils';
import { quantityText } from './format';
import { expiryTag, lowTag } from './stock-icons';

/**
 * Linhas de produto (DESIGN.md §8, `ListRow`): nome; no detalhe, com vírgulas, categoria (na busca), princípio ativo e
 * dosagem, onde fica, as embalagens, para quem é, "Acabando" e a próxima validade; à direita, quanto tem.
 */
export function ProductList({
  products,
  showCategory = false,
  className,
}: {
  products: ProductSummary[];
  /** na busca e na lista de tudo: mostra "Alimentos › Grãos" */
  showCategory?: boolean;
  className?: string;
}) {
  return (
    <ul className={cn('divide-y', className)} data-testid="stock-products">
      {products.map((p) => {
        const q = quantityText(p);
        return (
          <ListRow
            key={p.id}
            href={`/casa/produtos/${p.id}`}
            title={p.name}
            detail={[
              showCategory && p.categoryLabel,
              [p.activeIngredient, p.strength].filter(Boolean).join(' '),
              p.locationNames.join(' e '),
              q.packages,
              p.people.length > 0 && `para ${p.people.map((x) => x.name).join(' e ')}`,
              p.low && lowTag(),
              expiryTag(p.nextExpiry, p.expiry, p.expiryKind),
            ]}
            value={
              <span className={cn('font-medium tabular-nums', p.packages === 0 && 'text-muted-foreground')}>
                {q.main}
              </span>
            }
          />
        );
      })}
    </ul>
  );
}
