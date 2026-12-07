import { HOME_AREA, HOME_GRID } from '@/components/dashboard/home-grid';
import { Skeleton } from '@/components/ui/skeleton';
import { ListRowsSkeleton } from '@/components/ui/states';
import { cn } from '@/lib/utils';

/**
 * Esqueletos dos `loading.tsx`: aparecem na hora ao tocar na navegação, dentro do layout (cabeçalho, menu e barra
 * inferior seguem usáveis), enquanto a tela busca os dados. Seguem a largura e os blocos de cada tela para a troca
 * não pular. Nenhum número aparece aqui: só blocos cinza em folhas Concreto (sem sombra, sem pílula).
 */

/** Região anunciada aos leitores de tela; os blocos em si são `aria-hidden`. */
function LoadingRegion({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div role="status" aria-live="polite" aria-busy className={className} data-testid="page-loading">
      <span className="sr-only">Carregando…</span>
      {children}
    </div>
  );
}

/** Mesmo tamanho do `PageHeader`: título (23px) e subtítulo (text-sm). */
function HeaderSkeleton({ back, action }: { back?: boolean; action?: boolean }) {
  return (
    <div className="space-y-1">
      {back && <Skeleton className="mb-2 h-11 w-24" />}
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-2 py-0.5">
          <Skeleton className="h-[1.8rem] w-40" />
          <Skeleton className="h-4 w-28" />
        </div>
        {action && <Skeleton className="h-11 w-28 shrink-0 max-sm:hidden" />}
      </div>
    </div>
  );
}

/** Folha Concreto de lista (DESIGN.md §8): borda de 1px, sem sombra, linhas no formato da ListRow. */
function ListSheetSkeleton({
  rows = 5,
  title = true,
  className,
}: {
  rows?: number;
  title?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('space-y-2', className)}>
      {title && <Skeleton className="h-6 w-36" />}
      <div className="overflow-hidden rounded-lg border bg-card">
        <ListRowsSkeleton rows={rows} announce={false} />
      </div>
    </div>
  );
}

/** `loading.tsx` genérico (DESIGN.md §8): título e uma folha com linhas no formato da lista, sem spinner. */
export function GenericPageSkeleton() {
  return (
    <LoadingRegion className="mx-auto max-w-3xl space-y-4">
      <HeaderSkeleton />
      <ListSheetSkeleton rows={6} title={false} />
    </LoadingRegion>
  );
}

/** Telas de detalhe estreitas: Resumo, Previsto, Projeção, cartão (voltar, título, número e a lista). */
export function DetailPageSkeleton({ className = 'max-w-3xl' }: { className?: string }) {
  return (
    <LoadingRegion className={cn('mx-auto space-y-4', className)}>
      <Skeleton className="h-11 w-24" />
      <div className="space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-11 w-40" />
        <Skeleton className="h-4 w-56" />
      </div>
      <Skeleton className="h-40 w-full rounded-lg" />
      <ListSheetSkeleton rows={5} title={false} />
    </LoadingRegion>
  );
}

/**
 * Início: a mesma grade da tela (`HOME_GRID`/`HOME_AREA`, na mesma ordem de HTML): saldo, os 4 números e a régua,
 * depois Pendentes e Gastos; no iPad retrato, lado a lado; a partir de 1024px, as duas colunas.
 */
export function HomeSkeleton() {
  return (
    <LoadingRegion className={HOME_GRID}>
      {/* saldo, previsto, os 4 números e a régua */}
      <div className={cn('flex flex-col gap-4', HOME_AREA.top)}>
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-11 w-52" />
        <Skeleton className="h-11 w-40" />
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex flex-col gap-2 bg-card p-4">
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-6 w-28" />
            </div>
          ))}
        </div>
        <Skeleton className="h-6 w-full" />
      </div>
      <div className={cn('flex flex-col gap-3', HOME_AREA.pending)}>
        <ListSheetSkeleton rows={3} />
      </div>
      <div className={cn('flex flex-col gap-3', HOME_AREA.spend)}>
        <ListSheetSkeleton rows={5} />
      </div>
    </LoadingRegion>
  );
}

/** Lançamentos: resumo de 4 números, busca, chips quadrados de filtro e lista em folha. */
export function EntriesSkeleton() {
  return (
    <LoadingRegion className="space-y-4">
      <HeaderSkeleton action />
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-2 bg-card p-4">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-6 w-28" />
          </div>
        ))}
      </div>
      <div className="space-y-2">
        <Skeleton className="h-11 w-full rounded-md" />
        <div className="flex gap-2">
          <Skeleton className="h-9 w-20 rounded-md" />
          <Skeleton className="h-9 w-24 rounded-md" />
          <Skeleton className="h-9 w-24 rounded-md" />
        </div>
      </div>
      <ListSheetSkeleton rows={7} title={false} />
    </LoadingRegion>
  );
}

/** Cartões: grade de folhas de cartão e, abaixo, os benefícios. */
export function CardsSkeleton() {
  return (
    <LoadingRegion className="space-y-4">
      <HeaderSkeleton action />
      <div className="grid gap-4 sm:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="space-y-3 rounded-lg border bg-card p-5">
            <div className="flex items-center justify-between gap-3">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-5 w-16 rounded-sm" />
            </div>
            <Skeleton className="h-8 w-36" />
            <Skeleton className="h-2.5 w-full rounded-xs" />
            <Skeleton className="h-4 w-44" />
          </div>
        ))}
      </div>
      <ListSheetSkeleton rows={2} />
    </LoadingRegion>
  );
}

/** Relatórios: filtros de visão, folha de gráfico e lista de categorias. */
export function ReportsSkeleton() {
  return (
    <LoadingRegion className="space-y-5">
      <HeaderSkeleton action />
      <div className="flex gap-2">
        <Skeleton className="h-9 w-36 rounded-md" />
        <Skeleton className="h-9 w-36 rounded-md" />
      </div>
      <div className="rounded-lg border bg-card p-5">
        <Skeleton className="h-44 w-full rounded-md" />
      </div>
      <ListSheetSkeleton rows={5} />
    </LoadingRegion>
  );
}

/** Orçamentos, benefícios e Casa: coluna estreita no celular, larga no desktop. */
export function PanelsSkeleton({ panels = 2 }: { panels?: number }) {
  return (
    <LoadingRegion className="mx-auto max-w-2xl space-y-4 lg:max-w-5xl">
      <HeaderSkeleton action />
      <Skeleton className="h-11 w-full rounded-md" />
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: panels }, (_, i) => (
          <ListSheetSkeleton key={i} rows={4} />
        ))}
      </div>
    </LoadingRegion>
  );
}
