import { cn } from '@/lib/utils';

/**
 * Tag de situação (DESIGN.md §8): 22px, raio 3px, sempre com texto (nunca só cor ou ponto).
 * - `open`: aberta / previsto, contorno tracejado;
 * - `paid`: paga / adiantado, texto com um quadrado cheio de 8px (preenchimento é só de botão);
 * - `today`: "Vence hoje", amarelo cheio com texto em tinta;
 * - `late`: atrasada, perigo cheio (vermelho);
 * - `neutral`: fechada / "Perto do limite", só o fio.
 */
export type TagTone = 'open' | 'paid' | 'today' | 'late' | 'neutral';

const TONE: Record<TagTone, string> = {
  open: 'border border-dashed border-input text-foreground',
  paid: 'text-foreground',
  today: 'bg-accent-fill text-accent-fill-foreground',
  late: 'bg-destructive text-destructive-foreground',
  neutral: 'border border-rule-strong text-foreground',
};

export function Tag({
  tone,
  className,
  children,
  ...props
}: React.ComponentProps<'span'> & { tone: TagTone }) {
  return (
    <span
      data-slot="tag"
      data-tone={tone}
      className={cn(
        'inline-flex h-[22px] w-fit shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-[0.8125rem] leading-none font-medium whitespace-nowrap',
        tone === 'paid' && 'px-0',
        TONE[tone],
        className,
      )}
      {...props}
    >
      {tone === 'paid' && <span aria-hidden className="size-2 shrink-0 bg-foreground" />}
      {children}
    </span>
  );
}
