import { cn } from '@/lib/utils';

/** Bloco cinza de "carregando" (padrão shadcn/ui). Sem animação para quem pediu menos movimento. */
function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn('rounded-md bg-muted motion-safe:animate-pulse', className)}
      {...props}
    />
  );
}

export { Skeleton };
