import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Chip de filtro (DESIGN.md §8): 36px visíveis com alvo de 44px (`::after`), raio 4px. Ativo = cheio em tinta.
 * Numa fileira que rola de lado, dê `py-1` à fileira para o alvo não ser cortado.
 */
export const chipVariants = cva(
  "relative inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-3 text-sm whitespace-nowrap transition-[background-color,color,border-color] duration-120 ease-concreto after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      active: {
        true: 'border-foreground bg-foreground font-medium text-background active:bg-foreground/80',
        false: 'border-input text-foreground hover:bg-accent active:bg-accent/60',
      },
    },
    defaultVariants: { active: false },
  },
);

/** Chip que liga e desliga (`aria-pressed`). Para o chip que abre um painel, use `chipVariants` no gatilho. */
export function Chip({
  active = false,
  className,
  type = 'button',
  ...props
}: Omit<React.ComponentProps<'button'>, 'aria-pressed'> & { active?: boolean }) {
  return (
    <button
      type={type}
      data-slot="chip"
      aria-pressed={active}
      className={cn(chipVariants({ active }), className)}
      {...props}
    />
  );
}
