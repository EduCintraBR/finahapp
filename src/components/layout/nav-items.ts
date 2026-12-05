import {
  ArrowLeftRight,
  Boxes,
  CalendarClock,
  ChartPie,
  CreditCard,
  Ellipsis,
  FileUp,
  House,
  Landmark,
  MapPin,
  Package,
  Repeat,
  Scale,
  ShoppingCart,
  Users,
  Search,
  Settings,
  Tags,
  Target,
  Utensils,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** frase curta da tela "Mais" */
  description?: string;
  /** prefixos de rota que acendem este item (padrão: o próprio href) */
  match?: string[];
};

export const NAV_ITEMS = {
  home: { href: '/', label: 'Início', icon: House },
  entries: { href: '/lancamentos', label: 'Lançamentos', icon: ArrowLeftRight },
  reports: { href: '/relatorios', label: 'Relatórios', icon: ChartPie },
  more: { href: '/mais', label: 'Mais', icon: Ellipsis },
  budgets: {
    href: '/orcamentos',
    label: 'Orçamentos',
    icon: Target,
    description: 'Teto do mês e limite por categoria, com alertas',
  },
  cards: {
    href: '/cartoes',
    label: 'Cartões',
    icon: CreditCard,
    description: 'Faturas, compras parceladas, limite e crediários',
  },
  benefits: {
    href: '/cartoes#beneficios',
    label: 'Benefícios',
    icon: Utensils,
    description: 'Vale-alimentação e refeição',
    match: ['/beneficios'],
  },
  recurring: {
    href: '/fixos',
    label: 'Fixos e recorrentes',
    icon: Repeat,
    description: 'Contas e receitas que se repetem todo mês',
  },
  loans: {
    href: '/emprestimos',
    label: 'Empréstimos',
    icon: Landmark,
    description: 'Parcelas e quanto falta pagar',
  },
  import: {
    href: '/lancamentos/importar',
    label: 'Importar extrato',
    icon: FileUp,
    description: 'OFX ou CSV da conta, para conferir e lançar',
    match: ['/lancamentos/importar', '/importacoes'],
  },
  checkpoint: {
    href: '/conta/conferencia',
    label: 'Conferir saldo',
    icon: Scale,
    description: 'Comparar com o saldo do banco',
    match: ['/conta'],
  },
  categories: {
    href: '/categorias',
    label: 'Categorias',
    icon: Tags,
    description: 'Categorias e subcategorias dos gastos e receitas',
  },
  casa: {
    href: '/casa',
    label: 'Casa',
    icon: Package,
    description: 'Estoque da despensa, água, limpeza e remédios',
  },
  settings: {
    href: '/ajustes',
    label: 'Ajustes',
    icon: Settings,
    description: 'Senha, tema e conta',
  },
} satisfies Record<string, NavItem>;

/** Barra inferior do celular: o botão (+) fica no meio. */
export const BOTTOM_NAV = {
  left: [NAV_ITEMS.home, NAV_ITEMS.entries],
  right: [NAV_ITEMS.reports, NAV_ITEMS.more],
} satisfies Record<string, NavItem[]>;

/** Telas do "Mais" (celular) — no desktop ficam na sidebar. */
export const MORE_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Planejamento',
    items: [NAV_ITEMS.budgets, NAV_ITEMS.cards, NAV_ITEMS.benefits, NAV_ITEMS.recurring, NAV_ITEMS.loans],
  },
  { title: 'Conta', items: [NAV_ITEMS.import, NAV_ITEMS.checkpoint] },
  { title: 'Cadastros', items: [NAV_ITEMS.categories] },
  { title: 'Outras áreas', items: [NAV_ITEMS.casa] },
  { title: 'App', items: [NAV_ITEMS.settings] },
];

export const MORE_ITEMS: NavItem[] = MORE_GROUPS.flatMap((g) => g.items);

/**
 * Trilho do iPad (768–1279px) e da sidebar recolhida: o (+) fica no topo, à parte. Cartões ganha lugar próprio; o
 * resto continua no "Mais".
 */
export const RAIL_ITEMS: NavItem[] = [
  NAV_ITEMS.home,
  NAV_ITEMS.entries,
  NAV_ITEMS.reports,
  NAV_ITEMS.cards,
  NAV_ITEMS.more,
];

/**
 * Sidebar do notebook e do desktop (≥ 1280px, UX-6): os principais, os grupos Planejamento e Conta e, no pé, Ajustes.
 * "Lançar" (atalho N) fica acima, à parte; a troca de área (D81), no pé.
 */
export const SIDEBAR_GROUPS: { title?: string; items: NavItem[] }[] = [
  { items: [NAV_ITEMS.home, NAV_ITEMS.entries, NAV_ITEMS.reports, NAV_ITEMS.cards] },
  {
    title: 'Planejamento',
    items: [NAV_ITEMS.budgets, NAV_ITEMS.recurring, NAV_ITEMS.loans, NAV_ITEMS.benefits],
  },
  { title: 'Conta', items: [NAV_ITEMS.import, NAV_ITEMS.checkpoint, NAV_ITEMS.categories] },
];

// ───────────── Casa (D81): área separada, com menu e Início próprios ─────────────

export const CASA_ITEMS = {
  home: { href: '/casa', label: 'Início', icon: House },
  stock: {
    href: '/casa/estoque',
    label: 'Estoque',
    icon: Boxes,
    match: ['/casa/estoque', '/casa/produtos', '/casa/entrada', '/casa/lotes', '/casa/etiquetas'],
  },
  search: { href: '/casa/buscar', label: 'Buscar', icon: Search },
  rotation: {
    href: '/casa/rodizio',
    label: 'Rodízio',
    icon: CalendarClock,
    description: 'Validades, idade dos lotes e conferências',
  },
  shopping: {
    href: '/casa/compras',
    label: 'Lista de compras',
    icon: ShoppingCart,
    description: 'O que está acabando e o que falta para a meta',
  },
  more: { href: '/casa/mais', label: 'Mais', icon: Ellipsis },
  categories: {
    href: '/casa/categorias',
    label: 'Categorias',
    icon: Tags,
    description: 'Alimentos, Água, Limpeza… e as subcategorias',
  },
  locations: {
    href: '/casa/locais',
    label: 'Locais',
    icon: MapPin,
    description: 'Onde as coisas ficam: despensa, área de serviço…',
  },
  people: {
    href: '/casa/pessoas',
    label: 'Pessoas',
    icon: Users,
    description: 'Para quem são os produtos: você, a família e os bichos',
  },
  finances: {
    href: '/',
    label: 'Finanças',
    icon: Wallet,
    description: 'Conta, cartões, contas e orçamentos',
  },
} satisfies Record<string, NavItem>;

export const CASA_BOTTOM_NAV = {
  left: [CASA_ITEMS.home, CASA_ITEMS.stock],
  right: [CASA_ITEMS.search, CASA_ITEMS.more],
} satisfies Record<string, NavItem[]>;

/** Telas do "Mais" da Casa (celular); no desktop, na sidebar. */
export const CASA_MORE_GROUPS: { title: string; items: NavItem[] }[] = [
  { title: 'Estoque', items: [CASA_ITEMS.rotation, CASA_ITEMS.shopping] },
  { title: 'Cadastros', items: [CASA_ITEMS.categories, CASA_ITEMS.locations, CASA_ITEMS.people] },
  { title: 'Outras áreas', items: [CASA_ITEMS.finances] },
  { title: 'App', items: [NAV_ITEMS.settings] },
];

export const CASA_MORE_ITEMS: NavItem[] = CASA_MORE_GROUPS.flatMap((g) => g.items);

export const CASA_RAIL_ITEMS: NavItem[] = [
  CASA_ITEMS.home,
  CASA_ITEMS.stock,
  CASA_ITEMS.search,
  CASA_ITEMS.more,
];

export const CASA_SIDEBAR_GROUPS: { title?: string; items: NavItem[] }[] = [
  {
    items: [CASA_ITEMS.home, CASA_ITEMS.stock, CASA_ITEMS.rotation, CASA_ITEMS.shopping, CASA_ITEMS.search],
  },
  { title: 'Cadastros', items: [CASA_ITEMS.categories, CASA_ITEMS.locations, CASA_ITEMS.people] },
];

export type Area = 'financas' | 'casa';

export const AREAS: Record<Area, { href: string; label: string; description: string; icon: LucideIcon }> = {
  financas: {
    href: '/',
    label: 'Finanças',
    description: 'Conta, cartões, contas e orçamentos',
    icon: Wallet,
  },
  casa: {
    href: '/casa',
    label: 'Casa',
    description: 'Estoque da despensa, água, limpeza e remédios',
    icon: Package,
  },
};

/** A área de uma rota: tudo em /casa é da Casa; o resto (inclusive Ajustes) é das Finanças. */
export function areaOf(pathname: string): Area {
  return pathname === '/casa' || pathname.startsWith('/casa/') ? 'casa' : 'financas';
}

function routePrefixes(item: NavItem): string[] {
  return item.match ?? [item.href.split('#')[0]!];
}

function matches(pathname: string, prefix: string): boolean {
  return prefix === '/' ? pathname === '/' : pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * O item que acende para a rota: o de prefixo mais longo vence
 * (em /lancamentos/importar acende "Importar extrato", não "Lançamentos").
 */
export function activeItem(pathname: string, items: NavItem[]): NavItem | undefined {
  let best: { item: NavItem; length: number } | undefined;
  for (const item of items) {
    for (const prefix of routePrefixes(item)) {
      if (matches(pathname, prefix) && (!best || prefix.length > best.length))
        best = { item, length: prefix.length };
    }
  }
  return best?.item;
}

/** Rotas que dependem do mês escolhido: só nelas o cabeçalho mostra o seletor de mês. */
const MONTH_ROUTES = [
  /^\/$/,
  /^\/lancamentos$/,
  /^\/relatorios$/,
  /^\/resumo\/[^/]+$/,
  /^\/cartoes$/,
  /^\/cartoes\/[0-9a-f-]{36}$/i,
  /^\/beneficios\/[0-9a-f-]{36}$/i,
  /^\/orcamentos$/,
  /^\/orcamentos\/[0-9a-f-]{36}$/i,
];

export function isMonthRoute(pathname: string): boolean {
  return MONTH_ROUTES.some((r) => r.test(pathname));
}
