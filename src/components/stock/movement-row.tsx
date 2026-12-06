import type { MovementRow as Movement } from '@/db/queries/stock';
import { Tag } from '@/components/ui/tag';
import { cn } from '@/lib/utils';
import { dateBR, MOVEMENT_LABEL, signedPackages } from './format';

/**
 * Um movimento do estoque no histórico (produto ou lote): o que foi (e o código do lote, no produto) no título; no
 * detalhe, com vírgulas, a data, quem fez, a observação e "Desfeito"; à direita, as embalagens com sinal (riscadas
 * quando desfeito) e a ação ("Desfazer"), fora do texto.
 */
export function MovementRow({
  m,
  code,
  children,
}: {
  m: Movement;
  /** código do lote no título (no histórico do produto; no do lote, já se sabe qual é) */
  code?: string;
  children?: React.ReactNode;
}) {
  const facts: React.ReactNode[] = [dateBR(m.movementDate), m.userName, m.notes].filter(Boolean);
  if (m.cancelledAt)
    facts.push(
      <Tag key="undone" tone="neutral">
        Desfeito
      </Tag>,
    );
  return (
    <li className="flex min-h-16 items-center gap-3 px-4 py-2 pointer-fine:min-h-13">
      <div className={cn('flex min-w-0 flex-1 flex-col gap-0.5', m.cancelledAt && 'text-muted-foreground')}>
        <span className="text-base font-[550]">
          {MOVEMENT_LABEL[m.kind]}
          {code && <span className="font-mono"> {code}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-1 gap-y-1 text-meta text-muted-foreground">
          {facts.map((f, i) => (
            <span key={i} className="inline-flex items-center">
              {f}
              {i < facts.length - 1 && ','}
            </span>
          ))}
        </span>
      </div>
      <span
        className={cn(
          'shrink-0 text-base tabular-nums',
          m.cancelledAt ? 'text-muted-foreground line-through' : 'font-medium',
        )}
      >
        {signedPackages(m.quantity)}
      </span>
      {children}
    </li>
  );
}
