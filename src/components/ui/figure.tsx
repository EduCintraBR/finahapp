import { cn } from '@/lib/utils';

/**
 * Número do mês (DESIGN.md §8): rótulo `text-sm` em tinta 2 e o valor em `text-figure-m`. Substitui o KPI com ícone em
 * círculo. O valor vem pronto (normalmente um `<Amount>`, que leva o `data-testid` `kpi-*`); aqui não há conta.
 */
export function Figure({
  label,
  hint,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'> & {
  label: React.ReactNode;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div data-slot="figure" className={cn('flex min-w-0 flex-col gap-1 bg-card p-4', className)} {...props}>
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="text-figure-m font-semibold tracking-[-0.01em] [font-stretch:105%]">{children}</span>
      {hint && <span className="text-[0.8125rem] text-muted-foreground">{hint}</span>}
    </div>
  );
}

/** Grade de números separados por fio de 1px (2 colunas no celular, 4 a partir de 768px). */
export function FigureGrid({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="figure-grid"
      className={cn(
        'grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-4',
        className,
      )}
      {...props}
    />
  );
}
