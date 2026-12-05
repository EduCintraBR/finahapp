import Link from 'next/link';
import { cn } from '@/lib/utils';

/**
 * Linha de lista (DESIGN.md §8): ícone da categoria num quadrado vazado de 32px, título 16px/550, detalhe 13px em tinta
 * 2 com vírgulas (nunca " · "), valor à direita. 64px no toque e 52px com ponteiro fino. Com `href`, a linha inteira
 * é o link; a `action` (ex.: "Paguei") fica fora do link, para não aninhar controles.
 */
export function ListRow({
  icon,
  title,
  detail,
  value,
  by,
  href,
  action,
  className,
  ...props
}: Omit<React.ComponentProps<'li'>, 'title' | 'value'> & {
  icon?: React.ReactNode;
  title: React.ReactNode;
  /** fatos do detalhe; os textos vazios somem e o resto é unido por vírgula */
  detail?: React.ReactNode[];
  value?: React.ReactNode;
  /** quem lançou: inicial num quadrado de 18px no canto do ícone */
  by?: { initial: string; name: string };
  href?: string;
  action?: React.ReactNode;
}) {
  const facts = (detail ?? []).filter((d) => d !== null && d !== undefined && d !== false && d !== '');
  const body = (
    <>
      {icon !== undefined && (
        <span className="relative flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4">
          {icon}
          {by && (
            <span
              role="img"
              aria-label={`Lançado por ${by.name}`}
              className="absolute -right-1.5 -bottom-1.5 flex size-[18px] items-center justify-center rounded-[2px] bg-foreground text-[0.625rem] leading-none font-semibold text-background"
            >
              {by.initial}
            </span>
          )}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-base font-[550]">{title}</span>
        {facts.length > 0 && (
          <span className="truncate text-[0.8125rem] text-muted-foreground">
            {facts.map((f, i) => (
              <span key={i}>
                {i > 0 && ', '}
                {f}
              </span>
            ))}
          </span>
        )}
      </span>
      {value !== undefined && <span className="shrink-0 text-right text-base">{value}</span>}
    </>
  );
  const rowBox = 'flex min-h-16 min-w-0 items-center gap-3 px-4 py-2 pointer-fine:min-h-13';
  return (
    <li data-slot="list-row" className={cn('flex items-center', className)} {...props}>
      {href ? (
        <Link
          href={href}
          className={cn(
            rowBox,
            'flex-1 transition-[background-color] duration-120 ease-concreto hover:bg-accent active:bg-accent/60',
          )}
        >
          {body}
        </Link>
      ) : (
        <div className={cn(rowBox, 'flex-1')}>{body}</div>
      )}
      {action && <div className="shrink-0 pr-4">{action}</div>}
    </li>
  );
}

/**
 * Folha de grupo: borda de 1px, raio de 8px, sem sombra, linhas separadas por fio. Nunca dentro de outro card.
 */
export function ListGroup({
  title,
  action,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<'section'>, 'title'> & { title?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section
      data-slot="list-group"
      className={cn('overflow-hidden rounded-lg border bg-card', className)}
      {...props}
    >
      {(title || action) && (
        <header className="flex min-h-12 items-center justify-between gap-3 border-b px-4">
          {title && <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">{title}</h2>}
          {action}
        </header>
      )}
      <ul className="divide-y">{children}</ul>
    </section>
  );
}
