import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Printer, Undo2 } from 'lucide-react';
import { ActionButton } from '@/components/forms/action-button';
import { DetailColumns } from '@/components/layout/detail-columns';
import { PageHeader } from '@/components/layout/page-header';
import { dateBR, entryLabel, lotContentText, MOVEMENT_LABEL } from '@/components/stock/format';
import { MovementRow } from '@/components/stock/movement-row';
import { checkTag, expiryTag } from '@/components/stock/stock-icons';
import { CheckForm } from '@/components/stock/stock-forms';
import { Button } from '@/components/ui/button';
import { SheetAction } from '@/components/ui/sheet-action';
import { getServiceCtx } from '@/server/session';
import { lotDetail } from '@/db/queries/stock';
import { today } from '@/domain/dates';
import { ageText } from '@/domain/stock/rotation';
import { cancelStockMovementAction, openStockLotAction, useStockAction } from '../../actions';

export const metadata: Metadata = { title: 'Lote' };

/**
 * Um lote (D87): é o que o QR da etiqueta abre. "Abri 1" dá baixa de uma embalagem deste lote num toque; mostra a
 * selagem e a idade, a validade, a conferência periódica, de onde veio (envase) e o histórico.
 */
export default async function LotPage({ params }: PageProps<'/casa/lotes/[id]'>) {
  const { id } = await params;
  const hoje = today();
  const { db } = await getServiceCtx();
  const detail = await lotDetail(db, id, hoje);
  if (!detail) notFound();
  const { lot, product, sources, repacks, checks, movements } = detail;
  const opened = lot.origin === 'OPENED';
  const canOpen = !opened && !!product.openShelfLifeDays;
  const active = !product.archivedAt;

  const H2 = 'text-[1.1875rem] font-semibold tracking-[-0.01em]';
  const tags = [
    expiryTag(lot.expiryDate, detail.expiry, product.expiryKind),
    checkTag(detail.nextCheck, detail.checkDue),
  ].filter(Boolean);
  const lotLinks = (items: { lotId: string; code: string; packages: number | string }[]) =>
    items.map((s, i) => (
      <span key={s.lotId}>
        {i > 0 && ', '}
        <Link
          href={`/casa/lotes/${s.lotId}`}
          className="font-mono underline decoration-rule-strong underline-offset-4 hover:decoration-foreground"
        >
          {s.code}
        </Link>{' '}
        ({s.packages})
      </span>
    ));

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader
        title={<span className="font-mono">{lot.code}</span>}
        description={product.name}
        back={{ href: `/casa/produtos/${product.id}`, label: product.name }}
        actions={
          <Button asChild variant="outline" size="icon" aria-label="Imprimir etiquetas">
            <Link href={`/casa/etiquetas?lote=${lot.id}`}>
              <Printer aria-hidden />
            </Link>
          </Button>
        }
      />

      <DetailColumns
        aside={
          <section aria-label="Resumo do lote" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
            <div className="space-y-2">
              {tags.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
                  {tags}
                </div>
              )}
              <p
                className="text-figure-m font-semibold tracking-[-0.01em] [font-stretch:105%] tabular-nums"
                data-testid="lot-quantity"
              >
                {lot.quantity > 0 ? lotContentText(lot, product.measure) : 'Lote zerado'}
              </p>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t pt-4 text-sm">
              <dt className="text-muted-foreground">{entryLabel(lot.origin)} em</dt>
              <dd className="text-right">
                {dateBR(lot.entryDate)} ({ageText(lot.entryDate, hoje)})
              </dd>
              {lot.locationName && (
                <>
                  <dt className="text-muted-foreground">Onde fica</dt>
                  <dd className="text-right">{lot.locationName}</dd>
                </>
              )}
              {sources.length > 0 && (
                <>
                  <dt className="text-muted-foreground">{opened ? 'Aberto de' : 'Envasado de'}</dt>
                  <dd className="text-right">{lotLinks(sources)}</dd>
                </>
              )}
              {repacks.length > 0 && (
                <>
                  <dt className="text-muted-foreground">
                    {repacks.every((r) => r.opened) ? 'Aberto em' : 'Envasado em'}
                  </dt>
                  <dd className="text-right">{lotLinks(repacks)}</dd>
                </>
              )}
            </dl>
            {lot.notes && <p className="text-sm text-muted-foreground">{lot.notes}</p>}
            {active && (
              <div className="grid grid-cols-2 gap-2 border-t pt-4 [&_button]:w-full">
                {lot.quantity > 0 ? (
                  canOpen ? (
                    <ActionButton
                      action={openStockLotAction}
                      fields={{ lotId: lot.id, date: hoje }}
                      label={`Abri 1 ${lot.packageName}`}
                      pendingLabel="Abrindo…"
                      variant="default"
                    />
                  ) : (
                    <ActionButton
                      action={useStockAction}
                      fields={{ productId: product.id, kind: 'USE', packages: 1, lotId: lot.id, date: hoje }}
                      label={`${opened || product.openShelfLifeDays ? 'Usei' : 'Abri'} 1 ${lot.packageName}`}
                      pendingLabel="Salvando…"
                      variant="default"
                    />
                  )
                ) : (
                  <Button asChild variant="outline">
                    <Link href={`/casa/produtos/${product.id}`}>Ver o produto</Link>
                  </Button>
                )}
                <SheetAction label="Conferi" title={`Conferi o ${lot.code}`}>
                  <CheckForm lotId={lot.id} code={lot.code} today={hoje} />
                </SheetAction>
              </div>
            )}
          </section>
        }
      >
        {checks.length > 0 && (
          <section aria-label="Conferências" className="overflow-hidden rounded-lg border bg-card">
            <header className="flex min-h-12 items-center border-b px-4">
              <h2 className={H2}>Conferências</h2>
            </header>
            <ul className="divide-y" data-testid="lot-checks">
              {checks.map((c) => (
                <li
                  key={c.id}
                  className="flex min-h-16 flex-col justify-center gap-0.5 px-4 py-2 pointer-fine:min-h-13"
                >
                  <span className="text-base font-[550]">{dateBR(c.checkDate)}</span>
                  <span className="text-meta text-muted-foreground">
                    {[c.userName, c.notes].filter(Boolean).join(', ')}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-label="Histórico do lote" className="overflow-hidden rounded-lg border bg-card">
          <header className="flex min-h-12 items-center border-b px-4">
            <h2 className={H2}>Histórico do lote</h2>
          </header>
          <ul className="divide-y" data-testid="lot-history">
            {movements.map((m) => (
              <MovementRow key={m.id} m={m}>
                {!m.cancelledAt && active && (
                  <ActionButton
                    action={cancelStockMovementAction}
                    fields={{ id: m.id }}
                    label="Desfazer"
                    icon={<Undo2 aria-hidden />}
                    confirm={{
                      title: `Desfazer “${MOVEMENT_LABEL[m.kind]}” do ${lot.code}?`,
                      description:
                        m.kind === 'OPEN_IN' || m.kind === 'OPEN_OUT'
                          ? 'Desfaz a abertura inteira: a embalagem volta fechada para o lote de origem e o lote aberto zera.'
                          : m.kind === 'REPACK_IN' || m.kind === 'REPACK_OUT'
                            ? 'Desfaz o envase inteiro: as embalagens voltam para os lotes de origem e o lote envasado zera.'
                            : 'O movimento sai da conta do estoque, mas continua no histórico como desfeito.',
                      confirmLabel: 'Desfazer',
                    }}
                  />
                )}
              </MovementRow>
            ))}
          </ul>
        </section>
      </DetailColumns>
    </div>
  );
}
