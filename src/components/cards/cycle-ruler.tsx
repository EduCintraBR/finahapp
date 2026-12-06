import { cn } from '@/lib/utils';
import type { Cycle, CycleMarkKind } from './cycle';

/** O mesmo traço da barra, em miniatura, antes do rótulo: hoje em amarelo, fechamento em tinta. */
function MarkGlyph({ kind }: { kind: CycleMarkKind }) {
  if (!kind) return null;
  return (
    <span
      aria-hidden
      className={cn(
        'inline-block h-3 shrink-0 align-[-0.125em]',
        kind === 'today'
          ? 'w-[3px] bg-accent-fill outline-1 outline-foreground dark:outline-0'
          : 'w-0.5 bg-foreground',
      )}
    />
  );
}

/**
 * Régua do ciclo da fatura (assinatura do produto, DIRECAO-REDESIGN §5): barra quadrada de 12px com o que já passou do
 * ciclo em tinta 2, "hoje" num traço amarelo e o fechamento num traço em tinta. Os rótulos vêm embaixo em ordem de
 * data, cada um com o traço da sua marca, e quebram de linha sem se sobrepor em 375px. O desenho e os
 * rótulos são `aria-hidden`; para o leitor de tela é uma imagem com o ciclo em texto (`aria-label`).
 */
export function CycleRuler({ cycle, className }: { cycle: Cycle; className?: string }) {
  return (
    <div
      role="img"
      aria-label={cycle.aria}
      className={cn('space-y-2', className)}
      data-testid="invoice-cycle"
    >
      <div aria-hidden className="relative h-3 rounded-[2px] border border-rule-strong">
        <span
          className="absolute inset-y-0 left-0 bg-muted-foreground/60"
          style={{ width: `${cycle.filledPct}%` }}
        />
        {cycle.closingPct !== null && (
          <span
            className="absolute -inset-y-1 w-0 -translate-x-px border-l-2 border-foreground"
            style={{ left: `${cycle.closingPct}%` }}
          />
        )}
        {cycle.todayPct !== null && (
          <span
            className="absolute -inset-y-1 w-[3px] -translate-x-px bg-accent-fill outline-1 outline-foreground dark:outline-0"
            style={{ left: `${cycle.todayPct}%` }}
          />
        )}
      </div>
      <ul
        aria-hidden
        className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-meta text-muted-foreground"
      >
        {cycle.labels.map((l) => (
          <li
            key={l.text}
            className={cn(
              'inline-flex items-center gap-1.5 whitespace-nowrap',
              l.strong && 'font-semibold text-foreground',
              l.late && 'text-destructive',
            )}
          >
            <MarkGlyph kind={l.mark} />
            {l.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
