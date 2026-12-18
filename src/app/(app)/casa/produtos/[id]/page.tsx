import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Ellipsis, PackagePlus, Pencil, Undo2 } from 'lucide-react';
import { ActionButton } from '@/components/forms/action-button';
import { DetailColumns } from '@/components/layout/detail-columns';
import { PageHeader } from '@/components/layout/page-header';
import { dateBR, entryLabel, lotContentText, MOVEMENT_LABEL, quantityText } from '@/components/stock/format';
import { MovementRow } from '@/components/stock/movement-row';
import { checkTag, expiryTag, expiryWord, lowTag } from '@/components/stock/stock-icons';
import {
  CheckForm,
  CountForm,
  LotEditForm,
  LotForm,
  RepackForm,
  UseForm,
} from '@/components/stock/stock-forms';
import { Button } from '@/components/ui/button';
import { SheetAction } from '@/components/ui/sheet-action';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import { getServiceCtx } from '@/server/session';
import { listStockLocations, productDetail } from '@/db/queries/stock';
import { today } from '@/domain/dates';
import { formatAmount } from '@/domain/stock/measure';
import { formLabel } from '@/domain/stock/medicine';
import { expiryLevel } from '@/domain/stock/quantity';
import { ageText, checkDue, nextCheckDate } from '@/domain/stock/rotation';
import { cancelStockMovementAction, openStockLotAction } from '../../actions';

export const metadata: Metadata = { title: 'Produto' };

/**
 * Produto da Casa (D82 a D85): quanto tem (na medida e em embalagens), os lotes na ordem de uso (FEFO) com código,
 * validade, idade e conferência, as ações (entrada, usei, descartei, envasar, contei, conferi) e o histórico.
 */
export default async function ProductPage({ params }: PageProps<'/casa/produtos/[id]'>) {
  const { id } = await params;
  const { db } = await getServiceCtx();
  const hoje = today();
  const [detail, locations] = await Promise.all([productDetail(db, id, hoje), listStockLocations(db)]);
  if (!detail) notFound();
  const { product, lots, movements } = detail;
  const q = quantityText(product);
  const inStock = lots.filter((l) => l.quantity > 0);
  const empty = lots.filter((l) => l.quantity <= 0);
  const option = {
    id: product.id,
    name: product.name,
    categoryLabel: product.categoryLabel,
    measure: product.measure,
    defaultPackage: product.defaultPackage,
    defaultContent: product.defaultContent,
    defaultLocationId: product.defaultLocationId,
  };
  const lotChoices = inStock.map((l) => {
    const level = expiryLevel(l.expiryDate, hoje);
    return {
      id: l.id,
      label: `${l.code}, ${lotContentText(l, product.measure)}${l.expiryDate && level ? `, ${expiryWord(product.expiryKind, level).toLowerCase()} ${dateBR(l.expiryDate)}` : ''}`,
    };
  });
  const repackChoices = inStock.map((l) => ({
    id: l.id,
    code: l.code,
    quantity: l.quantity,
    label: lotContentText(l, product.measure),
  }));
  const archived = product.archivedAt !== null;
  const kind = product.expiryKind;
  // "Abri" (D90): a primeira embalagem fechada na ordem de uso, se o produto tem validade depois de aberto
  const toOpen = product.openShelfLifeDays ? inStock.find((l) => l.origin !== 'OPENED') : undefined;
  const medicine = product.isMedicine
    ? [product.activeIngredient, product.strength, product.medicineForm && formLabel(product.medicineForm)]
        .filter(Boolean)
        .join(', ')
    : '';

  const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';
  const tags = [product.low && lowTag(), expiryTag(product.nextExpiry, product.expiry, kind)].filter(Boolean);

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader
        title={product.name}
        description={product.categoryLabel}
        back={{ href: `/casa/estoque?categoria=${product.topCategoryId}`, label: 'Estoque' }}
        actions={
          !archived && (
            <Button asChild variant="outline" size="icon" aria-label="Editar produto">
              <Link href={`/casa/produtos/${id}/editar`}>
                <Pencil aria-hidden />
              </Link>
            </Button>
          )
        }
      />

      <DetailColumns
        aside={
          <section aria-label="Resumo do produto" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
            <div className="space-y-2">
              {tags.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
                  {tags}
                </div>
              )}
              <p
                className="text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%] tabular-nums"
                data-testid="product-total"
              >
                {q.main}
              </p>
              {q.packages && <p className="text-sm text-muted-foreground tabular-nums">{q.packages}</p>}
              {medicine && (
                <p className="text-sm" data-testid="product-medicine">
                  {medicine}
                </p>
              )}
              {product.people.length > 0 && (
                <p className="text-sm text-muted-foreground" data-testid="product-people">
                  Para {product.people.map((p) => p.name).join(', ')}
                </p>
              )}
            </div>
            {(product.minQuantity !== null ||
              product.targetQuantity !== null ||
              product.locationNames.length > 0) && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t pt-4 text-sm">
                {product.locationNames.length > 0 && (
                  <>
                    <dt className="text-muted-foreground">Onde fica</dt>
                    <dd className="text-right">{product.locationNames.join(', ')}</dd>
                  </>
                )}
                {product.minQuantity !== null && (
                  <>
                    <dt className="text-muted-foreground">Mínimo</dt>
                    <dd className="text-right font-medium tabular-nums">
                      {formatAmount(product.measure, product.minQuantity)}
                    </dd>
                  </>
                )}
                {product.targetQuantity !== null && (
                  <>
                    <dt className="text-muted-foreground">Meta</dt>
                    <dd className="text-right font-medium tabular-nums">
                      {formatAmount(product.measure, product.targetQuantity)}
                    </dd>
                  </>
                )}
              </dl>
            )}
            {archived ? (
              <p className="text-sm text-muted-foreground">Produto arquivado.</p>
            ) : (
              <div className="grid grid-cols-3 gap-2 border-t pt-4">
                <SheetAction
                  label="Entrada"
                  title={`Entrada de ${product.name}`}
                  icon={<PackagePlus aria-hidden />}
                  variant="default"
                >
                  <LotForm product={option} locations={locations} today={hoje} />
                </SheetAction>
                <SheetAction label="Usei" title={`Usei ${product.name}`} variant="outline">
                  {inStock.length > 0 ? (
                    <UseForm productId={id} kind="USE" lots={lotChoices} today={hoje} />
                  ) : (
                    <p className="text-sm text-muted-foreground">Sem estoque para dar baixa.</p>
                  )}
                </SheetAction>
                <SheetAction label="Descartei" title={`Descartei ${product.name}`} variant="outline">
                  {inStock.length > 0 ? (
                    <UseForm productId={id} kind="DISCARD" lots={lotChoices} today={hoje} />
                  ) : (
                    <p className="text-sm text-muted-foreground">Sem estoque para descartar.</p>
                  )}
                </SheetAction>
                {toOpen && (
                  <div className="col-span-3 [&_button]:w-full">
                    <ActionButton
                      action={openStockLotAction}
                      fields={{ lotId: toOpen.id, date: hoje }}
                      label={`Abri 1 ${toOpen.packageName}`}
                      pendingLabel="Abrindo…"
                      variant="outline"
                    />
                  </div>
                )}
                {inStock.length > 0 && (
                  <SheetAction
                    label="Envasar"
                    title={`Envasar ${product.name}`}
                    description="Passe para garrafas PET (ou outra embalagem): os pacotes saem e nasce um lote novo, com código e etiqueta."
                    variant="outline"
                    className="col-span-3"
                  >
                    <RepackForm
                      product={{ ...option, repackShelfLifeMonths: product.repackShelfLifeMonths }}
                      lots={repackChoices}
                      locations={locations}
                      today={hoje}
                    />
                  </SheetAction>
                )}
              </div>
            )}
          </section>
        }
      >
        <section aria-label="Lotes" className="overflow-hidden rounded-lg border bg-card">
          <header className="space-y-1 border-b px-4 py-3">
            <h2 className={H2}>Lotes</h2>
            <p className="text-meta text-muted-foreground">
              Na ordem de uso: o que vence primeiro vem antes.
            </p>
          </header>
          {inStock.length === 0 ? (
            <EmptyState>Nenhum lote com estoque.</EmptyState>
          ) : (
            <ul className="divide-y" data-testid="product-lots">
              {inStock.map((l, i) => {
                const next = nextCheckDate(l.entryDate, l.lastCheckDate, product.checkEveryMonths);
                const facts = [
                  `${entryLabel(l.origin)} em ${dateBR(l.entryDate)} (${ageText(l.entryDate, hoje)})`,
                  l.locationName,
                  l.notes,
                ].filter(Boolean);
                return (
                  <li key={l.id} className="flex min-h-16 items-center gap-3 px-4 py-2 pointer-fine:min-h-13">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
                        <Link
                          href={`/casa/lotes/${l.id}`}
                          className="font-mono text-base font-semibold text-foreground underline decoration-rule-strong underline-offset-4 hover:decoration-foreground"
                        >
                          {l.code}
                        </Link>
                        {i === 0 && inStock.length > 1 && <Tag tone="neutral">Usar primeiro</Tag>}
                        {expiryTag(l.expiryDate, expiryLevel(l.expiryDate, hoje), kind)}
                        {checkTag(next, checkDue(next, hoje))}
                      </div>
                      <p className="text-sm tabular-nums">{lotContentText(l, product.measure)}</p>
                      <p className="text-meta text-muted-foreground">{facts.join(', ')}</p>
                    </div>
                    {!archived && (
                      <SheetAction
                        label={`Lote ${l.code}`}
                        iconOnly
                        icon={<Ellipsis aria-hidden />}
                        variant="ghost"
                        description="Conte o que tem de verdade, registre a conferência ou corrija os dados do lote."
                      >
                        <div className="space-y-6">
                          <Button asChild variant="outline" className="w-full">
                            <Link href={`/casa/etiquetas?lote=${l.id}`}>Imprimir etiquetas</Link>
                          </Button>
                          <section className="space-y-3">
                            <h3 className="text-base font-semibold">Contei</h3>
                            <CountForm lotId={l.id} code={l.code} current={l.quantity} today={hoje} />
                          </section>
                          <section className="space-y-3 border-t pt-4">
                            <h3 className="text-base font-semibold">Conferi</h3>
                            <CheckForm lotId={l.id} code={l.code} today={hoje} />
                          </section>
                          <section className="space-y-3 border-t pt-4">
                            <h3 className="text-base font-semibold">Corrigir o lote</h3>
                            <LotEditForm
                              lot={l}
                              measure={product.measure}
                              locations={locations}
                              today={hoje}
                            />
                          </section>
                        </div>
                      </SheetAction>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {empty.length > 0 && (
            <p className="border-t px-4 py-3 text-meta text-muted-foreground">
              Lotes zerados: {empty.map((l) => l.code).join(', ')}
            </p>
          )}
        </section>

        <section aria-label="Histórico" className="overflow-hidden rounded-lg border bg-card">
          <header className="space-y-1 border-b px-4 py-3">
            <h2 className={H2}>Histórico</h2>
            <p className="text-meta text-muted-foreground">
              Movimento errado? Desfaça: ele sai da conta, mas fica registrado.
            </p>
          </header>
          {movements.length === 0 ? (
            <EmptyState>Nenhum movimento ainda.</EmptyState>
          ) : (
            <ul className="divide-y" data-testid="product-history">
              {movements.map((m) => (
                <MovementRow key={m.id} m={m} code={m.lotCode}>
                  {!m.cancelledAt && !archived && (
                    <ActionButton
                      action={cancelStockMovementAction}
                      fields={{ id: m.id }}
                      label="Desfazer"
                      icon={<Undo2 aria-hidden />}
                      confirm={{
                        title: `Desfazer “${MOVEMENT_LABEL[m.kind]}” do ${m.lotCode}?`,
                        description:
                          'O movimento sai da conta do estoque, mas continua no histórico como desfeito.',
                        confirmLabel: 'Desfazer',
                      }}
                    />
                  )}
                </MovementRow>
              ))}
            </ul>
          )}
        </section>
      </DetailColumns>
    </div>
  );
}
