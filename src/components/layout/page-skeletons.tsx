import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ListRowsSkeleton } from '@/components/ui/states';
import { cn } from '@/lib/utils';

/**
 * Esqueletos dos `loading.tsx`: aparecem na hora ao tocar na navegação, dentro do layout (cabeçalho, menu e barra
 * inferior seguem usáveis), enquanto a tela busca os dados. Seguem a largura e os blocos de cada tela para a troca
 * não pular. Nenhum número aparece aqui: só blocos cinza.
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

/** Mesmo tamanho do `PageHeader`: título (text-2xl) e subtítulo (text-sm). */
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

/** Lista dentro de um cartão: linhas com nome à esquerda e valor à direita. */
function ListCardSkeleton({
  rows = 5,
  title = true,
  className,
}: {
  rows?: number;
  title?: boolean;
  className?: string;
}) {
  return (
    <Card className={cn('gap-0 py-0', className)}>
      {title && (
        <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-4 w-16" />
        </div>
      )}
      <div className={cn('divide-y', title && 'border-t')}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center justify-between gap-3 px-5 py-3.5">
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-3 w-2/5" />
            </div>
            <Skeleton className="h-4 w-20 shrink-0" />
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Qualquer tela sem esqueleto próprio. */
/** `loading.tsx` genérico (DESIGN.md §8): título e uma folha com linhas no formato da lista, sem spinner. */
export function GenericPageSkeleton() {
  return (
    <LoadingRegion className="mx-auto max-w-3xl space-y-4">
      <HeaderSkeleton />
      <div className="overflow-hidden rounded-lg border bg-card">
        <ListRowsSkeleton rows={6} announce={false} />
      </div>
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
      <div className="overflow-hidden rounded-lg border bg-card">
        <ListRowsSkeleton rows={5} announce={false} />
      </div>
    </LoadingRegion>
  );
}

/**
 * Início: a mesma grade da tela (`(inicio)/page.tsx`): no celular, saldo, os 4 números e a régua, depois Pendentes e
 * Gastos; no iPad retrato, Pendentes e Gastos lado a lado; a partir de 1024px, as duas colunas.
 */
export function HomeSkeleton() {
  const section = (rows: number) => (
    <>
      <Skeleton className="h-6 w-36" />
      <div className="overflow-hidden rounded-lg border bg-card">
        <ListRowsSkeleton rows={rows} announce={false} />
      </div>
    </>
  );
  return (
    <LoadingRegion className="flex flex-col gap-8 md:grid md:grid-cols-2 md:items-start md:gap-x-6 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="contents lg:col-start-1 lg:row-start-1 lg:flex lg:flex-col lg:gap-8">
        {/* saldo, previsto, os 4 números e a régua */}
        <div className="order-1 flex flex-col gap-4 md:col-span-2">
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
        {/* gastos do mês */}
        <div className="order-3 flex flex-col gap-3 md:col-start-2 md:row-start-2">{section(5)}</div>
      </div>
      {/* pendentes (coluna lateral a partir de 1024px) */}
      <div className="contents lg:col-start-2 lg:row-start-1 lg:flex lg:flex-col lg:gap-8">
        <div className="order-2 flex flex-col gap-3 md:col-start-1 md:row-start-2">{section(3)}</div>
      </div>
    </LoadingRegion>
  );
}

/** Lançamentos: resumo do mês, busca e filtros, lista. */
export function EntriesSkeleton() {
  return (
    <LoadingRegion className="space-y-4">
      <HeaderSkeleton action />
      <Card className="gap-0 py-0">
        <div className="grid grid-cols-2 gap-3 px-4 py-4 sm:px-6">
          <Skeleton className="h-12 rounded-lg" />
          <Skeleton className="h-12 rounded-lg" />
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-4 py-3 sm:px-6">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-5 w-24" />
        </div>
      </Card>
      <div className="space-y-2">
        <Skeleton className="h-11 w-full" />
        <div className="flex gap-2">
          <Skeleton className="h-8 w-20 rounded-full" />
          <Skeleton className="h-8 w-24 rounded-full" />
          <Skeleton className="h-8 w-20 rounded-full" />
        </div>
      </div>
      <ListCardSkeleton rows={7} title={false} />
    </LoadingRegion>
  );
}

/** Cartões: grade de cartões de crédito e, abaixo, os benefícios. */
export function CardsSkeleton() {
  return (
    <LoadingRegion className="space-y-4">
      <HeaderSkeleton action />
      <div className="grid gap-4 sm:grid-cols-2">
        {[0, 1].map((i) => (
          <Card key={i} className="gap-3 px-5 py-5">
            <div className="flex items-center justify-between gap-3">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
            <Skeleton className="h-8 w-36" />
            <Skeleton className="h-2 w-full rounded-full" />
            <Skeleton className="h-4 w-44" />
          </Card>
        ))}
      </div>
      <ListCardSkeleton rows={2} />
    </LoadingRegion>
  );
}

/** Relatórios: abas Bruto/Mensal, gráfico e categorias. */
export function ReportsSkeleton() {
  return (
    <LoadingRegion className="space-y-5">
      <HeaderSkeleton action />
      <Skeleton className="h-10 w-full rounded-lg sm:max-w-md" />
      <Card className="gap-0 py-0">
        <div className="flex justify-center px-5 py-6 sm:px-6">
          <Skeleton className="size-44 rounded-full" />
        </div>
      </Card>
      <ListCardSkeleton rows={5} />
    </LoadingRegion>
  );
}

/** Orçamentos, benefícios e Casa: coluna estreita no celular, larga no desktop. */
export function PanelsSkeleton({ panels = 2 }: { panels?: number }) {
  return (
    <LoadingRegion className="mx-auto max-w-2xl space-y-4 lg:max-w-5xl">
      <HeaderSkeleton action />
      <Skeleton className="h-10 w-full" />
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: panels }, (_, i) => (
          <ListCardSkeleton key={i} rows={4} />
        ))}
      </div>
    </LoadingRegion>
  );
}
