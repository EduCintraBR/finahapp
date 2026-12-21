import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { Slot } from 'radix-ui';

/**
 * Botão Concreto (DESIGN.md §8): raio 4px, 44px de altura; transição só de cor e fundo (120ms), nunca `transition-all`.
 * Estados: padrão, hover, foco (anel global de 2px do globals.css), ativo, desabilitado, carregando (`aria-busy`),
 * erro (`aria-invalid`) e sucesso (`data-success`). Erro e sucesso pintam o texto só em `outline`, `ghost` e `link`: sobre o
 * fundo cheio do principal e do destrutivo o vermelho/verde não tem contraste (o desenho deles fica para o R1). Os tamanhos compactos (`sm`, `xs`, `icon-sm`, `icon-xs`) mantêm o
 * desenho menor e ganham um `::after` invisível que leva o alvo de toque a 44px; deixe ~8px entre dois deles e não os
 * ponha dentro de `overflow-hidden` rente à borda (o alvo seria cortado).
 */
const TARGET_44 = "relative after:absolute after:content-['']";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[background-color,color,border-color] duration-120 ease-concreto disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-65 aria-busy:cursor-progress aria-busy:opacity-80 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // principal: tinta invertida
        default: 'bg-primary text-primary-foreground hover:bg-primary/88 active:bg-primary/76',
        destructive:
          'bg-destructive text-destructive-foreground hover:bg-destructive/88 active:bg-destructive/76',
        // secundário: borda de campo + tinta
        outline:
          'border border-input bg-transparent text-foreground hover:bg-accent active:bg-accent/60 aria-invalid:border-destructive aria-invalid:text-destructive data-success:text-income',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80 active:bg-secondary/60',
        // quieto: só texto em tinta 2
        ghost:
          'text-muted-foreground hover:bg-accent hover:text-foreground active:bg-accent/60 aria-invalid:text-destructive data-success:text-income',
        link: 'text-foreground underline underline-offset-4 hover:decoration-2 active:text-muted-foreground aria-invalid:text-destructive data-success:text-income',
      },
      size: {
        default: 'h-11 px-4 has-[>svg]:px-3',
        xs: `h-7 gap-1 px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3 ${TARGET_44} after:inset-x-0 after:-inset-y-2`,
        sm: `h-9 gap-1.5 px-3 has-[>svg]:px-2.5 ${TARGET_44} after:inset-x-0 after:-inset-y-[5px]`,
        lg: 'h-12 px-6 has-[>svg]:px-4',
        icon: 'size-11',
        'icon-xs': `size-7 [&_svg:not([class*='size-'])]:size-3 ${TARGET_44} after:-inset-2`,
        'icon-sm': `size-9 ${TARGET_44} after:-inset-1`,
        'icon-lg': 'size-12',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
