import Link from 'next/link';
import { ShoppingCart } from 'lucide-react';
import type { ShoppingItem } from '@/db/queries/stock';
import { formatAmount, formatPackages } from '@/domain/stock/measure';
import { Button } from '@/components/ui/button';
import { ListRow } from '@/components/ui/list-row';
import { cn } from '@/lib/utils';
import { lowTag } from './stock-icons';

/** "6 pacotes de 5 kg" / "4 un": as embalagens que cobrem a falta, pelo conteúdo de costume do produto. */
function suggestionText(item: ShoppingItem): string | null {
  const { packages } = item.need;
  if (packages === null) return null;
  const text = formatPackages(packages, item.defaultPackage ?? 'un');
  return item.defaultContent ? `${text} de ${formatAmount(item.measure, item.defaultContent)}` : text;
}

/** Entrada já preenchida com a quantidade sugerida ("Comprei"). */
export function boughtHref(item: ShoppingItem): string {
  const base = `/casa/entrada?produto=${item.id}`;
  return item.need.packages === null ? base : `${base}&embalagens=${item.need.packages}`;
}

/**
 * Lista de compras (D86, `ListRow`): o nome; no detalhe, quanto falta, o que comprar, quanto tem e a meta (ou o
 * mínimo); "Comprei" fica fora do link e abre a entrada já preenchida.
 */
export function ShoppingList({ items, className }: { items: ShoppingItem[]; className?: string }) {
  return (
    <ul className={cn('divide-y', className)} data-testid="shopping-list">
      {items.map((item) => {
        const suggestion = suggestionText(item);
        return (
          <ListRow
            key={item.id}
            href={`/casa/produtos/${item.id}`}
            title={item.name}
            detail={[
              <span key="missing" className="font-medium text-foreground tabular-nums">
                Falta {formatAmount(item.measure, item.need.missing)}
              </span>,
              suggestion && `comprar ${suggestion}`,
              `tem ${item.packages === 0 ? 'nada' : formatAmount(item.measure, item.total)}`,
              item.targetQuantity !== null
                ? `meta ${formatAmount(item.measure, item.targetQuantity)}`
                : `mínimo ${formatAmount(item.measure, item.need.reference)}`,
              item.need.belowMin && lowTag(),
            ]}
            action={
              <Button asChild variant="outline" size="sm">
                <Link href={boughtHref(item)} aria-label={`Comprei ${item.name}`}>
                  <ShoppingCart aria-hidden /> Comprei
                </Link>
              </Button>
            }
          />
        );
      })}
    </ul>
  );
}
