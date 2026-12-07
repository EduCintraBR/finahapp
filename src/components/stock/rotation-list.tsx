import type { RotationLot } from '@/db/queries/stock';
import { ListRow } from '@/components/ui/list-row';
import type { ISODate } from '@/domain/dates';
import { ageText } from '@/domain/stock/rotation';
import { cn } from '@/lib/utils';
import { entryLabel, lotContentText } from './format';
import { checkTag, expiryTag } from './stock-icons';

/**
 * Lotes do rodízio (D85, `ListRow`): produto e código no título; no detalhe, com vírgulas, a validade, a conferência,
 * a idade, quanto tem e onde fica. Um toque abre o lote.
 */
export function RotationList({
  lots,
  today,
  className,
}: {
  lots: RotationLot[];
  today: ISODate;
  className?: string;
}) {
  return (
    <ul className={cn('divide-y', className)} data-testid="rotation-lots">
      {lots.map((l) => (
        <ListRow
          key={l.id}
          href={`/casa/lotes/${l.id}`}
          title={
            <>
              {l.productName} <span className="font-mono text-meta text-muted-foreground">{l.code}</span>
            </>
          }
          detail={[
            expiryTag(l.expiryDate, l.expiry, l.expiryKind),
            checkTag(l.nextCheck, l.checkDue),
            `${entryLabel(l.origin)} ${ageText(l.entryDate, today)}`,
            lotContentText(l, l.measure),
            l.locationName,
          ]}
        />
      ))}
    </ul>
  );
}
