import Link from 'next/link';
import { cn } from '@/lib/utils';

/**
 * Número do mês (DESIGN.md §8): rótulo `text-sm` em tinta 2 e o valor em `text-figure-m`. Substitui o KPI com ícone em
 * círculo. O valor vem pronto (normalmente um `<Amount>`, que leva o `data-testid` `kpi-*`); aqui não há conta.
 * Com `href`, o número inteiro é o link (os outros atributos, como `data-testid`, vão para ele); o anel de foco vai
 * para dentro, porque a `FigureGrid` corta o que passa da borda.
 */
export function Figure({
  label,
  hint,
  href,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'> & {
  label: React.ReactNode;
  hint?: React.ReactNode;
  href?: string;
  children: React.ReactNode;
}) {
  const box = cn('flex min-w-0 flex-col gap-1 bg-card p-4', className);
  const content = (
    <>
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="text-figure-m font-semibold tracking-[-0.01em] [font-stretch:105%]">{children}</span>
      {hint && <span className="text-meta text-muted-foreground">{hint}</span>}
    </>
  );
  if (href) {
    return (
      <Link
        {...(props as React.ComponentProps<'a'>)}
        href={href}
        data-slot="figure"
        className={cn(
          box,
          'transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] active:bg-accent/60',
        )}
      >
        {content}
      </Link>
    );
  }
  return (
    <div data-slot="figure" className={box} {...props}>
      {content}
    </div>
  );
}

/** Grade de números separados por fio de 1px (2 colunas no estreito, 4 quando o próprio contêiner chega a 40rem). */
export function FigureGrid({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div className="@container">
      <div
        data-slot="figure-grid"
        className={cn(
          'grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border @[40rem]:grid-cols-4',
          className,
        )}
        {...props}
      />
    </div>
  );
}
