import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { CategoryIcon } from '@/components/categories/category-icon';
import { EmptyState } from '@/components/ui/states';
import type { ManagedCategory } from '@/db/queries/lookups';
import { cn } from '@/lib/utils';

/** Abas do menu Categorias (D77): categorias e subcategorias têm cada uma a sua lista e o seu cadastro. */
export function CategoryTabs({ active }: { active: 'categorias' | 'subcategorias' }) {
  const tabs = [
    { id: 'categorias', href: '/categorias', label: 'Categorias' },
    { id: 'subcategorias', href: '/categorias/subcategorias', label: 'Subcategorias' },
  ] as const;
  return (
    <div
      role="tablist"
      aria-label="Cadastro"
      className="grid grid-cols-2 gap-1 rounded-md border bg-muted p-1 text-sm"
    >
      {tabs.map((t) => (
        <Link
          key={t.id}
          role="tab"
          aria-selected={active === t.id}
          href={t.href}
          className={cn(
            'flex min-h-11 items-center justify-center rounded-sm px-3 text-center font-medium transition-[background-color,color] duration-120 ease-concreto',
            active === t.id
              ? 'bg-card font-semibold text-foreground shadow-[inset_0_-3px_0_var(--foreground)]'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t.label}
        </Link>
      ))}
    </div>
  );
}

export const usageLabel = (n: number) =>
  n === 0 ? 'Sem lançamentos' : `${n} ${n === 1 ? 'lançamento' : 'lançamentos'}`;

export const aliasesLabel = (aliases: string[]) =>
  aliases.length === 0 ? null : `${aliases.slice(0, 4).join(', ')}${aliases.length > 4 ? '…' : ''}`;

/** Uma linha Concreto que abre a edição da categoria ou subcategoria (sem bloco colorido no ícone nem " · "). */
export function CategoryLinkRow({
  c,
  href,
  icon,
  details,
  trailing,
}: {
  c: ManagedCategory;
  href: string;
  /** ícone a mostrar (a subcategoria sem ícone usa o da categoria) */
  icon: string | null;
  details: (string | null | false)[];
  /** ação na própria linha (ex.: remover a subcategoria) */
  trailing?: React.ReactNode;
}) {
  const detailText = details.filter(Boolean).join(', ');
  return (
    <li className="flex items-center gap-1 pr-2" data-testid="category-row">
      <Link
        href={href}
        className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2.5 pl-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px] pointer-fine:min-h-13"
      >
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-sm border border-rule-strong text-muted-foreground [&_svg]:size-4',
            c.archived && 'opacity-60',
          )}
        >
          <CategoryIcon name={icon} />
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={cn('block text-base break-words', c.archived ? 'text-muted-foreground' : 'font-[550]')}
          >
            {c.name}
          </span>
          {detailText && (
            <span className="block text-meta break-words text-muted-foreground">{detailText}</span>
          )}
        </span>
        {!trailing && <ChevronRight className="mr-2 size-4 shrink-0 text-muted-foreground" aria-hidden />}
      </Link>
      {trailing}
    </li>
  );
}

/** Lista em folha Concreto, com título de seção e ação opcional; vazia usa EmptyState. */
export function CategorySection({
  title,
  description,
  empty,
  action,
  children,
}: {
  title: string;
  description?: string;
  empty?: string;
  action?: React.ReactNode;
  children: React.ReactNode[];
}) {
  return (
    <section aria-label={title} className="space-y-3">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">{title}</h2>
          {description && <p className="text-meta text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      <div className="overflow-hidden rounded-lg border bg-card">
        {children.length === 0 ? (
          <EmptyState>{empty ?? 'Nenhuma.'}</EmptyState>
        ) : (
          <ul className="divide-y">{children}</ul>
        )}
      </div>
    </section>
  );
}
