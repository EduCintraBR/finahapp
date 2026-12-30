import type { Metadata } from 'next';
import Link from 'next/link';
import { PackagePlus, Plus } from 'lucide-react';
import { ActionButton } from '@/components/forms/action-button';
import { PageHeader } from '@/components/layout/page-header';
import { MOVEMENT_LABEL, signedPackages } from '@/components/stock/format';
import { RotationList } from '@/components/stock/rotation-list';
import { ShoppingList } from '@/components/stock/shopping-list';
import { StockSearchForm } from '@/components/stock/search-form';
import { StockCategoryIcon } from '@/components/stock/stock-icons';
import { Button } from '@/components/ui/button';
import { ListGroup, ListRow } from '@/components/ui/list-row';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import { getServiceCtx } from '@/server/session';
import {
  listStockCategories,
  recentMovements,
  rotationLots,
  shoppingItems,
  stockOverview,
} from '@/db/queries/stock';
import { formatDateBR, today } from '@/domain/dates';
import { SUGGESTED_CATEGORIES } from '@/domain/stock/catalog';
import { cn } from '@/lib/utils';
import { createSuggestedStockCategoriesAction } from './actions';

export const metadata: Metadata = { title: 'Casa' };

const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';

/**
 * Quadro do que pede atenção (folha com fio, sem amarelo): título com a contagem, a frase do que entra ali, até 4
 * linhas e "Ver todos" quando há mais.
 */
function Board({
  title,
  description,
  count,
  href,
  children,
}: {
  title: string;
  description: string;
  count: number;
  href: string;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <section aria-label={title} className="min-w-0 overflow-hidden rounded-lg border bg-card">
      <header className="space-y-1 border-b px-4 py-3">
        <div className="flex min-h-11 items-center justify-between gap-3">
          <h2 className={H2}>
            {title} <span className="font-normal text-muted-foreground">({count})</span>
          </h2>
          {count > 4 && (
            <Button asChild variant="ghost" size="sm" className="-mr-2">
              <Link href={href}>Ver todos</Link>
            </Button>
          )}
        </div>
        <p className="text-meta text-muted-foreground">{description}</p>
      </header>
      {children}
    </section>
  );
}

/**
 * Início da Casa (D81, D85): busca, os quadros do que pede atenção (vencidos e vencendo, conferências que chegaram),
 * as categorias do estoque (um toque abre a lista) e os últimos movimentos. Sem categoria ainda, oferece as sugeridas.
 */
export default async function CasaHomePage() {
  const { db } = await getServiceCtx();
  const hoje = today();
  const [categories, products, recent, rotation] = await Promise.all([
    listStockCategories(db),
    stockOverview(db, hoje),
    recentMovements(db, 6),
    rotationLots(db, hoje),
  ]);
  const tops = categories.filter((c) => c.parentId === null);
  const expiring = rotation.filter((l) => l.expiry === 'expired' || l.expiry === 'soon');
  const toCheck = rotation.filter((l) => l.checkDue);
  const shopping = shoppingItems(products);
  const running = shopping.filter((i) => i.need.belowMin);
  const belowTarget = shopping.filter((i) => !i.need.belowMin);

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader
        title="Casa"
        description="O estoque da casa: o que tem, quanto e onde."
        actions={
          tops.length > 0 && (
            <Button asChild className="max-sm:hidden">
              <Link href="/casa/entrada">
                <PackagePlus aria-hidden /> Dar entrada
              </Link>
            </Button>
          )
        }
      />

      {tops.length === 0 ? (
        <section
          aria-label="Comece pelas categorias"
          className="space-y-4 rounded-lg border bg-card p-4 sm:p-5"
        >
          <h2 className={H2}>Comece pelas categorias</h2>
          <p className="max-w-[65ch] text-sm text-muted-foreground">
            Elas organizam o estoque. As sugeridas são {SUGGESTED_CATEGORIES.map((c) => c.name).join(', ')}, e
            Alimentos já vem com Grãos, Massas, Enlatados, Café da manhã e Temperos. Dá para renomear, criar e
            arquivar depois.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <ActionButton
              action={createSuggestedStockCategoriesAction}
              fields={{}}
              label="Usar categorias sugeridas"
              pendingLabel="Criando…"
              variant="default"
            />
            <Button asChild variant="outline" className="w-full sm:w-auto">
              <Link href="/casa/categorias">Criar as minhas</Link>
            </Button>
          </div>
        </section>
      ) : (
        <>
          <StockSearchForm />
          {(expiring.length > 0 || toCheck.length > 0 || shopping.length > 0) && (
            <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
              <Board
                title="Vencidos e vencendo"
                description="Vencido ou vencendo nos próximos 30 dias: use primeiro ou troque."
                count={expiring.length}
                href="/casa/rodizio"
              >
                <RotationList lots={expiring.slice(0, 4)} today={hoje} />
              </Board>
              <Board
                title="Conferir"
                description="A conferência periódica chegou: veja umidade, bicho e vedação."
                count={toCheck.length}
                href="/casa/rodizio"
              >
                <RotationList lots={toCheck.slice(0, 4)} today={hoje} />
              </Board>
              <Board
                title="Acabando"
                description="Abaixo do estoque mínimo: hora de repor."
                count={running.length}
                href="/casa/compras"
              >
                <ShoppingList items={running.slice(0, 4)} />
              </Board>
              <Board
                title="Lista de compras"
                description="Fora da meta, além do que está acabando: o que falta de cada produto."
                count={belowTarget.length}
                href="/casa/compras"
              >
                <ShoppingList items={belowTarget.slice(0, 4)} />
              </Board>
            </div>
          )}
          <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
            <ListGroup title="Categorias" aria-label="Categorias">
              {tops.map((c) => {
                const mine = products.filter((p) => p.topCategoryId === c.id);
                const alerts = mine.filter(
                  (p) => p.low || p.expiry === 'expired' || p.expiry === 'soon',
                ).length;
                return (
                  <ListRow
                    key={c.id}
                    href={`/casa/estoque?categoria=${c.id}`}
                    icon={<StockCategoryIcon name={c.icon} />}
                    title={c.name}
                    detail={[
                      mine.length === 0
                        ? 'Nenhum produto'
                        : `${mine.length} ${mine.length === 1 ? 'produto' : 'produtos'}`,
                      alerts > 0 && (
                        <Tag key="alerts" tone="neutral">
                          {alerts} {alerts === 1 ? 'alerta' : 'alertas'}
                        </Tag>
                      ),
                    ]}
                  />
                );
              })}
            </ListGroup>

            <ListGroup
              title="Últimos movimentos"
              aria-label="Últimos movimentos"
              action={
                <Button asChild variant="ghost" size="sm" className="-mr-2">
                  <Link href="/casa/produtos/novo">
                    <Plus aria-hidden /> Produto
                  </Link>
                </Button>
              }
            >
              {recent.length === 0 ? (
                <li>
                  <EmptyState>Nada ainda. Cadastre um produto e dê a primeira entrada.</EmptyState>
                </li>
              ) : (
                recent.map((m) => (
                  <ListRow
                    key={m.id}
                    href={`/casa/produtos/${m.productId}`}
                    title={m.productName}
                    detail={[
                      MOVEMENT_LABEL[m.kind],
                      <span key="code" className="font-mono">
                        {m.lotCode}
                      </span>,
                      formatDateBR(m.movementDate),
                      m.userName,
                      m.cancelledAt && (
                        <Tag key="undone" tone="neutral">
                          Desfeito
                        </Tag>
                      ),
                    ]}
                    value={
                      <span
                        className={cn(
                          'tabular-nums',
                          m.cancelledAt ? 'text-muted-foreground line-through' : 'font-medium',
                        )}
                      >
                        {signedPackages(m.quantity)}
                      </span>
                    }
                  />
                ))
              )}
            </ListGroup>
          </div>
        </>
      )}
    </div>
  );
}
