'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { PackagePlus, Plus } from 'lucide-react';
import type { TourAnchor } from '@/components/tour/tour-steps';
import { cn } from '@/lib/utils';
import { AreaLink } from './area-switch';
import { Wordmark } from './logo';
import { withMonth } from './month-link';
import { openNewEntry } from './new-entry-sheet';
import {
  BOTTOM_NAV,
  CASA_BOTTOM_NAV,
  CASA_ITEMS,
  CASA_MORE_ITEMS,
  CASA_RAIL_ITEMS,
  CASA_SIDEBAR_GROUPS,
  MORE_ITEMS,
  NAV_ITEMS,
  RAIL_ITEMS,
  SIDEBAR_GROUPS,
  activeItem,
  areaOf,
  type NavItem,
} from './nav-items';

/** Marcas do tour guiado (EDU-163) nos itens das Finanças; a Casa não tem tour. */
const TOUR_MARK = new Map<NavItem, TourAnchor>([
  [NAV_ITEMS.entries, 'lancamentos'],
  [NAV_ITEMS.reports, 'relatorios'],
  [NAV_ITEMS.more, 'mais'],
]);

/** O (+) e o "Lançar" são o único amarelo cheio da navegação. */
const PLUS = 'bg-accent-fill text-accent-fill-foreground active:bg-accent-fill/85';

/**
 * Navegação principal (DESIGN.md §7): um componente, três formas, lendo os mesmos itens de `nav-items.ts`.
 * - < 768px: barra inferior Início · Lançamentos · (+) · Relatórios · Mais (as telas do Mais acendem o Mais).
 * - 768–1279px (iPad nos dois giros) e sidebar recolhida: trilho de 80px com o (+) no topo e rótulo sob cada ícone.
 * - ≥ 1280px (`nav-wide`): sidebar de 240px com "Lançar" (atalho N), grupos e, no pé, a troca de área e Ajustes.
 * Cada forma é uma lista própria escondida fora da sua faixa (`display: none`): só a lista visível entra na ordem de
 * tabulação e na árvore de acessibilidade. Item atual: `aria-current="page"` + peso 600 + fio ou bloco amarelo.
 */
export function AppNav() {
  const pathname = usePathname();
  const params = useSearchParams();
  const casa = areaOf(pathname) === 'casa';
  // nas Finanças os links levam o mês escolhido (?mes=); a Casa não tem mês
  const to = (href: string) => (casa ? href : withMonth(href, params));

  const bar = casa ? CASA_BOTTOM_NAV : BOTTOM_NAV;
  const rail = casa ? CASA_RAIL_ITEMS : RAIL_ITEMS;
  const groups = casa ? CASA_SIDEBAR_GROUPS : SIDEBAR_GROUPS;
  const moreItems = casa ? CASA_MORE_ITEMS : MORE_ITEMS;
  const moreItem = casa ? CASA_ITEMS.more : NAV_ITEMS.more;
  const current = activeItem(pathname, [
    ...bar.left,
    ...bar.right,
    ...rail,
    ...groups.flatMap((g) => g.items),
    ...moreItems,
  ]);
  // barra: tudo que mora no Mais acende o Mais; trilho: idem, menos o que tem lugar no trilho (Cartões)
  const barLit = current && moreItems.includes(current) ? moreItem : current;
  const railLit = current && !rail.includes(current) && moreItems.includes(current) ? moreItem : current;
  const sideLit = current;

  return (
    <nav
      id="app-nav"
      aria-label="Navegação principal"
      className={cn(
        'fixed inset-x-0 bottom-0 z-40 border-t bg-sidebar pb-safe text-sidebar-foreground print:hidden',
        'md:top-0 md:right-auto md:flex md:w-[calc(5rem+env(safe-area-inset-left))] md:flex-col md:overflow-y-auto md:border-t-0 md:border-r md:pt-[env(safe-area-inset-top)] md:pl-[env(safe-area-inset-left)]',
        'nav-wide:w-60',
      )}
    >
      {/* ── barra inferior (< 768px) ── */}
      <ul data-nav-form="bar" className="mx-auto flex h-16 max-w-lg items-stretch md:hidden">
        {bar.left.map((item) => (
          <BarLink key={item.href} item={item} href={to(item.href)} current={barLit === item} />
        ))}
        <li className="flex flex-1 items-center justify-center">
          <PlusAction casa={casa} className="size-12" iconClassName="size-6" />
        </li>
        {bar.right.map((item) => (
          <BarLink key={item.href} item={item} href={to(item.href)} current={barLit === item} />
        ))}
      </ul>

      {/* ── trilho (768–1279px e sidebar recolhida) ── */}
      <ul data-nav-form="rail" className="hidden md:flex md:flex-1 md:flex-col md:pt-2 nav-wide:hidden">
        <li className="mb-1 flex justify-center border-b pb-2">
          <PlusAction casa={casa} className="size-14" iconClassName="size-7" />
        </li>
        {rail.map((item) => (
          <RailLink key={item.href} item={item} href={to(item.href)} current={railLit === item} />
        ))}
        <li className="mt-auto border-t pt-1 pb-2">
          <AreaLink variant="rail" />
        </li>
      </ul>

      {/* ── sidebar (≥ 1280px) ── */}
      <div
        data-nav-form="sidebar"
        className="hidden nav-wide:flex nav-wide:flex-1 nav-wide:flex-col nav-wide:gap-1 nav-wide:px-3 nav-wide:py-4"
      >
        <Wordmark href={casa ? '/casa' : '/'} className="px-2 pb-4" />
        <PlusAction casa={casa} variant="sidebar" />
        {/* o 1º grupo fica solto; os de título (Planejamento e Conta) vão juntos, numa só marca do tour */}
        {groups.slice(0, 1).map((group) => (
          <SideGroup key="main" group={group} first to={to} lit={sideLit} />
        ))}
        <div data-tour={casa ? undefined : 'planejamento-conta'} className="flex flex-col gap-1">
          {groups.slice(1).map((group, i) => (
            <SideGroup key={group.title ?? i} group={group} to={to} lit={sideLit} />
          ))}
        </div>
        <ul
          data-tour={casa ? undefined : 'casa-ajustes'}
          className="mt-auto flex flex-col gap-0.5 border-t pt-3"
        >
          <li>
            <AreaLink variant="sidebar" />
          </li>
          <SideLink
            item={NAV_ITEMS.settings}
            href={to(NAV_ITEMS.settings.href)}
            current={sideLit === NAV_ITEMS.settings}
          />
        </ul>
      </div>
    </nav>
  );
}

function SideGroup({
  group,
  first = false,
  to,
  lit,
}: {
  group: { title?: string; items: NavItem[] };
  first?: boolean;
  to: (href: string) => string;
  lit: NavItem | undefined;
}) {
  return (
    <div className={first ? 'pt-4' : 'pt-3'}>
      {group.title && <p className="px-2 pb-1 text-xs text-muted-foreground">{group.title}</p>}
      <ul className="flex flex-col gap-0.5">
        {group.items.map((item) => (
          <SideLink key={item.href} item={item} href={to(item.href)} current={lit === item} />
        ))}
      </ul>
    </div>
  );
}

/** O (+): nas Finanças abre o painel de tipos; na Casa (D81) leva à entrada de estoque. */
function PlusAction({
  casa,
  variant = 'square',
  className,
  iconClassName,
}: {
  casa: boolean;
  variant?: 'square' | 'sidebar';
  className?: string;
  iconClassName?: string;
}) {
  const Icon = casa ? PackagePlus : Plus;
  const box =
    variant === 'sidebar'
      ? cn('flex h-11 w-full items-center gap-3 rounded-md px-3 text-sm font-semibold', PLUS)
      : cn('flex items-center justify-center rounded-md', PLUS, className);
  const content =
    variant === 'sidebar' ? (
      <>
        <Icon className="size-5" strokeWidth={2.25} aria-hidden />
        {casa ? 'Dar entrada' : 'Lançar'}
        {!casa && (
          <kbd
            aria-hidden
            className="ml-auto hidden rounded-sm border border-current px-1 font-sans text-xs leading-4 font-medium opacity-75 pointer-fine:inline"
          >
            N
          </kbd>
        )}
      </>
    ) : (
      <Icon className={iconClassName} strokeWidth={2.25} aria-hidden />
    );

  if (casa)
    return (
      <Link
        href="/casa/entrada"
        aria-label={variant === 'sidebar' ? undefined : 'Dar entrada no estoque'}
        className={box}
      >
        {content}
      </Link>
    );
  return (
    <button
      type="button"
      // "Novo lançamento" sem texto visível; com o rótulo "Lançar" à vista, o nome começa por ele (WCAG 2.5.3)
      aria-label={variant === 'sidebar' ? 'Lançar: novo lançamento' : 'Novo lançamento'}
      aria-keyshortcuts="n"
      data-tour="lancar"
      className={box}
      onClick={(e) => openNewEntry(e.currentTarget)}
    >
      {content}
    </button>
  );
}

type LinkProps = { item: NavItem; href: string; current: boolean };

/** Indicador do item atual: fio amarelo de 3px junto ao ícone (`--nav-indicator`, escurecido no claro para ≥ 3:1; o bloco amarelo cheio é só do +). */
const IND_LINE =
  'relative flex items-center justify-center before:absolute before:inset-x-3 before:h-[3px] before:bg-nav-indicator before:opacity-0 group-aria-[current=page]:before:opacity-100';

function BarLink({ item, href, current }: LinkProps) {
  const { label, icon: Icon } = item;
  return (
    <li className="flex min-w-0 flex-1">
      <Link
        href={href}
        aria-current={current ? 'page' : undefined}
        data-tour={TOUR_MARK.get(item)}
        className="group flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium text-muted-foreground [font-stretch:88%] aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
      >
        <span className={cn(IND_LINE, 'h-7 w-12 before:-top-1.5')}>
          <Icon className="size-5" aria-hidden />
        </span>
        <span className="max-w-full truncate">{label}</span>
      </Link>
    </li>
  );
}

function RailLink({ item, href, current }: LinkProps) {
  const { label, icon: Icon } = item;
  return (
    <li>
      <Link
        href={href}
        aria-current={current ? 'page' : undefined}
        data-tour={TOUR_MARK.get(item)}
        className="group flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-xs font-medium text-muted-foreground [font-stretch:88%] transition-[background-color,color] duration-120 ease-concreto focus-visible:outline-offset-[-2px] aria-[current=page]:bg-card aria-[current=page]:font-semibold aria-[current=page]:text-foreground pointer-fine:hover:text-foreground"
      >
        <span className={cn(IND_LINE, 'h-7 w-12 before:-bottom-0.5')}>
          <Icon className="size-5" aria-hidden />
        </span>
        <span className="max-w-full truncate">{label}</span>
      </Link>
    </li>
  );
}

function SideLink({ item, href, current }: LinkProps) {
  const { label, icon: Icon } = item;
  return (
    <li>
      <Link
        href={href}
        aria-current={current ? 'page' : undefined}
        data-tour={TOUR_MARK.get(item)}
        className="group flex min-h-11 items-center gap-3 rounded-md px-2 text-sm text-muted-foreground transition-[background-color,color] duration-120 ease-concreto aria-[current=page]:font-semibold aria-[current=page]:text-foreground pointer-fine:min-h-10 pointer-fine:hover:bg-accent pointer-fine:hover:text-foreground"
      >
        <span className="flex h-7 w-8 shrink-0 items-center justify-center rounded-sm group-aria-[current=page]:bg-accent-fill group-aria-[current=page]:text-accent-fill-foreground">
          <Icon className="size-[18px]" aria-hidden />
        </span>
        <span className="min-w-0 truncate">{label}</span>
      </Link>
    </li>
  );
}
