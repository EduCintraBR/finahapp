import { cn } from '@/lib/utils';

/**
 * Estado vazio (DESIGN.md §8): uma frase do que entra ali e, no máximo, uma ação.
 * Ex.: "Nenhum gasto lançado em dezembro." + "Lançar despesa".
 */
export function EmptyState({
  children,
  action,
  className,
}: {
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="empty-state"
      className={cn('flex flex-col items-start gap-3 px-4 py-6 text-base text-muted-foreground', className)}
    >
      <p>{children}</p>
      {action}
    </div>
  );
}

/**
 * Carregando no formato das linhas da lista (sem spinner no meio): quadrado de 32px, duas linhas de texto e o valor.
 * Sem pulsar para quem pediu menos movimento.
 */
export function ListRowsSkeleton({
  rows = 4,
  announce = true,
  className,
}: {
  rows?: number;
  /** `false` quando a região em volta já anuncia "Carregando…" (um `role="status"` por região) */
  announce?: boolean;
  className?: string;
}) {
  const list = (
    <ul data-slot="list-skeleton" aria-hidden className={cn('divide-y', className)}>
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex min-h-16 items-center gap-3 px-4 py-2 pointer-fine:min-h-13">
          <span className="size-8 shrink-0 rounded-sm bg-muted motion-safe:animate-pulse" />
          <span className="flex flex-1 flex-col gap-1.5">
            <span className="h-4 w-2/5 rounded-sm bg-muted motion-safe:animate-pulse" />
            <span className="h-3 w-3/5 rounded-sm bg-muted motion-safe:animate-pulse" />
          </span>
          <span className="h-4 w-16 rounded-sm bg-muted motion-safe:animate-pulse" />
        </li>
      ))}
    </ul>
  );
  if (!announce) return list;
  // um `role="status"` só, no contêiner: o desenho é aria-hidden e o leitor de tela ouve só "Carregando…"
  return (
    <div role="status" data-slot="list-skeleton-region">
      <span className="sr-only">Carregando…</span>
      {list}
    </div>
  );
}
