import Link from 'next/link';
import { Ellipsis, Maximize2, Pencil, Repeat, X } from 'lucide-react';
import { deleteBenefitSpendAction } from '@/app/(app)/beneficios/actions';
import { removeEntryAction, revertPaymentAction } from '@/app/(app)/lancamentos/actions';
import { ConfirmPaymentDialog } from '@/components/entries/confirm-payment-dialog';
import { EntryForm } from '@/components/entries/entry-form';
import { DetailPaneFocus } from '@/components/entries/entry-split';
import { DueTag } from '@/components/entries/pending-list';
import { ActionButton } from '@/components/forms/action-button';
import { PageHeader } from '@/components/layout/page-header';
import { Amount, directionOf } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { SheetAction } from '@/components/ui/sheet-action';
import { Tag } from '@/components/ui/tag';
import type { AnyDB } from '@/db/client';
import { listBenefitCards, payableWallets } from '@/db/queries/benefits';
import { getAnticipationLink, getEntry, planIdOfTransaction } from '@/db/queries/entries';
import { listCategories } from '@/db/queries/lookups';
import { paymentAdjustment } from '@/domain/account/early-payment';
import { isScheduled } from '@/domain/account/rules';
import { isPlainBenefitSpend } from '@/domain/benefits/spend';
import { formatDateBR, monthStart, today } from '@/domain/dates';
import { beneficiaryLabel, type People, personName } from '@/domain/people';
import { KIND_LABEL, PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { cn } from '@/lib/utils';

const SOURCE_LABEL: Record<string, string> = {
  MANUAL: 'pelo app',
  BOT: 'pelo bot (antigo)', // lançamentos históricos do antigo bot continuam válidos
  RECURRING: 'automaticamente (fixo)',
  SYSTEM: 'pelo sistema',
  IMPORT: 'por importação',
  ONBOARDING: 'no cadastro inicial',
};

export const isEntryId = (v: string | undefined): v is string => !!v && /^[0-9a-f-]{36}$/i.test(v);

/**
 * Carrega o detalhe de um lançamento (D-UI-8: o mesmo para a página `/lancamentos/[id]` e o painel ao lado da lista).
 * Compra de cartão volta como `plan` (a página redireciona; o painel mostra o link). `people`: pessoas da Família da
 * sessão (EDU-107), as mesmas da lista.
 */
export async function loadEntryDetail(db: AnyDB, id: string, people: People) {
  if (!db) throw new Error('db é obrigatório.');
  const entry = await getEntry(db, id);
  if (!entry || entry.categoryId === undefined) return { kind: 'missing' as const };
  if (entry.creditCardId) {
    const planId = await planIdOfTransaction(db, entry.id);
    if (planId) return { kind: 'plan' as const, planId, description: entry.description };
  }
  // a categoria atual continua escolhível mesmo arquivada (D49); a lista traz as arquivadas sem dizer quais
  const categories = await listCategories(db, { alsoIds: [entry.categoryId] });
  const hoje = today();
  // cartão de benefícios (D65, D78): de qual cartão/carteira é; o crédito da carteira não se edita nem se exclui
  const pendingExpense = entry.status === 'PENDING' && entry.kind !== 'INCOME' && entry.loanId === null;
  const [benefitCards, link] = await Promise.all([
    entry.benefitWalletId || pendingExpense
      ? listBenefitCards(db, hoje, monthStart(hoje))
      : Promise.resolve([]),
    // pagamento antecipado (D70): o vínculo entre a conta original (vencimento) e o pagamento
    getAnticipationLink(db, entry),
  ]);
  return { kind: 'ok' as const, entry, people, categories, benefitCards, link, hoje };
}

type Detail = Extract<Awaited<ReturnType<typeof loadEntryDetail>>, { kind: 'ok' }>;

/**
 * Miolo do detalhe do lançamento. `page`: tela inteira, com `<h1>` e "Voltar". `pane`: painel ao lado da lista
 * (`/lancamentos?detalhe=`), com `<h2>`, "Fechar" e "Abrir tela inteira"; editar volta para o painel e excluir
 * fecha o painel, preservando mês e filtros (`listHref`).
 */
export function EntryDetailView({
  detail,
  variant,
  back,
  listHref,
  paneHref,
}: {
  detail: Detail;
  variant: 'page' | 'pane';
  /** página: para onde "Voltar" leva; painel: a lista sem `detalhe` */
  back: string;
  /** painel: a lista sem o painel (fechar, excluir) */
  listHref?: string;
  /** painel: a URL atual (lista + `detalhe`), para onde a edição volta */
  paneHref?: string;
}) {
  const { entry, people, categories, benefitCards, link, hoje } = detail;
  const beneficiary = beneficiaryLabel(people, entry.beneficiaryId, entry.beneficiaryName);
  const pane = variant === 'pane';
  const benefitCard = benefitCards.find((c) => c.wallets.some((w) => w.id === entry.benefitWalletId));
  const wallet = benefitCard?.wallets.find((w) => w.id === entry.benefitWalletId);
  const walletSpend = entry.benefitWalletId !== null && entry.kind === 'EXPENSE';
  const plainWalletSpend =
    walletSpend &&
    entry.status === 'POSTED' &&
    isPlainBenefitSpend({ ...entry, anticipatesTransactionId: entry.anticipatesId });

  const editable =
    (entry.kind === 'INCOME' || entry.kind === 'EXPENSE') &&
    entry.status !== 'CANCELLED' &&
    entry.status !== 'ANTICIPATED' &&
    !(entry.benefitWalletId !== null && entry.kind === 'INCOME');
  // editar o gasto do benefício: as carteiras do mesmo cartão (o saldo da atual ainda tem o gasto descontado)
  const walletOptions = plainWalletSpend
    ? (benefitCard?.wallets ?? []).map((w) => ({
        id: w.id,
        label: w.name,
        balanceCents: w.balanceCents,
      }))
    : [];
  const isPayment = entry.anticipatesId !== null;
  const adjustment =
    isPayment && entry.estimatedAmountCents !== null
      ? paymentAdjustment(entry.estimatedAmountCents, entry.amountCents)
      : null;
  const pending = entry.status === 'PENDING';
  const inactive = entry.status === 'CANCELLED' || entry.status === 'ANTICIPATED';
  const isOccurrence = entry.recurringTemplateId !== null;
  const income = entry.kind === 'INCOME';
  const scheduled = isScheduled(entry, hoje);
  // no painel a edição volta para o painel; excluir fecha o painel (a lista segue no mês e nos filtros)
  const editReturn = pane ? (paneHref ?? back) : back;
  const removeReturn = pane ? (listHref ?? back) : back;
  const fields = { id: entry.id, version: entry.version, returnTo: editReturn };
  // despesa pendente pode ser paga com uma carteira do cartão de benefícios (D69)
  const wallets = pending && !income && entry.loanId === null ? payableWallets(benefitCards) : [];
  // despesa ou receita lançada no app que nasceu paga pode voltar a "a pagar"/"a receber" (D69, D93); aporte não
  const canReopen =
    entry.status === 'POSTED' &&
    !entry.dueDate &&
    entry.loanId === null &&
    entry.fundingForId === null &&
    entry.benefitWalletId === null &&
    !isPayment &&
    (entry.source === 'MANUAL' || entry.source === 'BOT') &&
    editable;
  // a conta pareada do pagamento antecipado quase sempre é de outro mês: abre em tela inteira e volta para cá
  const otherHref = (otherId: string) =>
    pane
      ? `/lancamentos/${otherId}?voltar=${encodeURIComponent(paneHref ?? back)}`
      : `/lancamentos/${otherId}`;

  const removeConfirm = walletSpend
    ? {
        title: 'Excluir este gasto?',
        description: `${entry.description} volta para o saldo de ${wallet?.name ?? 'carteira'} e sai dos relatórios. Fica registrado no histórico de alterações.`,
        confirmLabel: 'Excluir',
      }
    : isOccurrence
      ? {
          title: 'Cancelar esta ocorrência?',
          description: 'Ela não vai mais aparecer neste mês. O fixo continua valendo nos outros meses.',
          confirmLabel: 'Cancelar ocorrência',
        }
      : {
          title: 'Excluir lançamento?',
          description: 'Ele sai do saldo e do extrato (fica registrado no histórico de auditoria).',
          confirmLabel: 'Excluir',
        };
  const canRemove = editable && !isPayment;
  // ações raras ficam no menu "⋯"; a principal (dar baixa, estornar) fica à vista
  const hasMore = canReopen || canRemove;

  const statusTag = scheduled ? (
    <Tag tone="open">Agendado para {formatDateBR(entry.postedDate!).slice(0, 5)}</Tag>
  ) : isPayment ? (
    <Tag tone="paid">Paga antes do vencimento</Tag>
  ) : entry.status === 'ANTICIPATED' ? (
    <Tag tone="neutral">
      {link?.role === 'original' && link.other.postedDate
        ? `Substituída pelo pagamento de ${formatDateBR(link.other.postedDate).slice(0, 5)}`
        : 'Substituída por pagamento anterior'}
    </Tag>
  ) : entry.status === 'CANCELLED' ? (
    <Tag tone="neutral">Cancelado</Tag>
  ) : pending ? (
    <Tag tone="open">{income ? 'A receber' : 'A pagar'}</Tag>
  ) : (
    <Tag tone="paid">{income ? 'Recebido' : 'Pago'}</Tag>
  );

  const moreActions = hasMore && (
    <SheetAction
      label="Mais ações"
      description={entry.description}
      iconOnly
      variant="ghost"
      icon={<Ellipsis aria-hidden />}
    >
      <div className="grid gap-2">
        {canReopen && (
          <ActionButton
            action={revertPaymentAction}
            fields={fields}
            label={income ? 'Marcar como a receber' : 'Marcar como a pagar'}
            confirm={{
              title: income ? 'Marcar como a receber?' : 'Marcar como a pagar?',
              description: income
                ? 'O lançamento volta a ficar a receber, previsto para a data em que foi lançado, e sai do saldo até você dar baixa em "Recebi".'
                : 'O lançamento volta a ficar a pagar, vencendo na data em que foi lançado, e sai do saldo até você dar baixa em "Paguei".',
              confirmLabel: income ? 'Marcar como a receber' : 'Marcar como a pagar',
            }}
          />
        )}
        {canRemove && (
          <ActionButton
            // gasto no benefício sai pela carteira (devolve o valor; conta paga volta para "a pagar")
            action={walletSpend ? deleteBenefitSpendAction : removeEntryAction}
            fields={
              walletSpend ? { id: entry.id, returnTo: removeReturn } : { ...fields, returnTo: removeReturn }
            }
            variant="destructive"
            label={isOccurrence && !walletSpend ? 'Cancelar esta ocorrência' : 'Excluir'}
            confirm={removeConfirm}
          />
        )}
      </div>
    </SheetAction>
  );

  return (
    <div className={cn('space-y-5', !pane && 'mx-auto max-w-2xl')}>
      {pane ? (
        <div className="flex items-start gap-1">
          <DetailPaneFocus id={entry.id}>
            <h2
              id="entry-detail-title"
              tabIndex={-1}
              className="min-w-0 flex-1 pt-2 text-[1.1875rem] leading-snug font-semibold tracking-[-0.01em] break-words focus-visible:outline-offset-2"
            >
              {entry.description}
            </h2>
          </DetailPaneFocus>
          {/* abaixo de 1024px o painel já ocupa a tela toda */}
          <Button asChild variant="ghost" size="icon" className="hidden size-11 shrink-0 lg:inline-flex">
            <Link
              href={`/lancamentos/${entry.id}?voltar=${encodeURIComponent(listHref ?? back)}`}
              aria-label="Abrir tela inteira"
              title="Abrir tela inteira"
            >
              <Maximize2 aria-hidden />
            </Link>
          </Button>
          {moreActions}
          <Button asChild variant="ghost" size="icon" className="size-11 shrink-0">
            <Link
              href={listHref ?? back}
              replace
              scroll={false}
              aria-label="Fechar"
              title="Fechar (Esc)"
              data-pane-close=""
            >
              <X aria-hidden />
            </Link>
          </Button>
        </div>
      ) : (
        <PageHeader title={entry.description} back={{ href: back, label: 'Voltar' }} actions={moreActions} />
      )}

      <section aria-label="Resumo do lançamento" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {statusTag}
            {pending && entry.dueDate && (
              <DueTag dueDate={entry.dueDate} today={hoje} income={directionOf(entry.kind) === 'in'} />
            )}
            {isOccurrence && (
              <Link
                href={`/fixos/${entry.recurringTemplateId}`}
                className="inline-flex min-h-11 items-center gap-1 rounded-sm px-1 text-meta font-semibold underline decoration-rule-strong underline-offset-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent"
              >
                <Repeat className="size-3.5" aria-hidden /> ver fixo
              </Link>
            )}
          </div>
          <Amount
            cents={entry.amountCents}
            direction={directionOf(entry.kind)}
            pending={pending}
            className={cn(
              'block text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%]',
              !pane && 'sm:text-figure-xl',
              inactive && 'text-muted-foreground line-through',
            )}
          />
        </div>

        <dl
          className={cn(
            'grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t pt-4 text-sm',
            !pane && 'sm:grid-cols-[auto_1fr_auto_1fr]',
          )}
        >
          <dt className="text-muted-foreground">Tipo</dt>
          <dd>
            {entry.categoryName ? `${KIND_LABEL[entry.kind]}, ${entry.categoryName}` : KIND_LABEL[entry.kind]}
          </dd>
          <dt className="text-muted-foreground">Meio</dt>
          <dd>
            {PAYMENT_METHOD_LABEL[entry.paymentMethod]}
            {benefitCard && wallet && (
              <>
                {', '}
                <Link
                  href={`/beneficios/${benefitCard.id}`}
                  className="font-medium underline decoration-rule-strong underline-offset-4"
                >
                  {benefitCard.name}, {wallet.name}
                </Link>
              </>
            )}
          </dd>
          {entry.dueDate && (
            <>
              <dt className="text-muted-foreground">Vencimento</dt>
              <dd>{formatDateBR(entry.dueDate)}</dd>
            </>
          )}
          {entry.postedDate && (
            <>
              <dt className="text-muted-foreground">{income ? 'Recebido em' : 'Pago em'}</dt>
              <dd>{formatDateBR(entry.postedDate)}</dd>
            </>
          )}
          {entry.estimatedAmountCents !== null && entry.estimatedAmountCents !== entry.amountCents && (
            <>
              <dt className="text-muted-foreground">{isPayment ? 'Previsto' : 'Estimado'}</dt>
              <dd>
                <Amount cents={entry.estimatedAmountCents} />
              </dd>
            </>
          )}
          {adjustment && adjustment.discountCents > 0 && (
            <>
              <dt className="text-muted-foreground">Desconto</dt>
              <dd data-testid="entry-discount">
                <Amount cents={adjustment.discountCents} className="font-medium text-income" />
              </dd>
            </>
          )}
          {adjustment && adjustment.surchargeCents > 0 && (
            <>
              <dt className="text-muted-foreground">Acréscimo</dt>
              <dd data-testid="entry-surcharge">
                <Amount cents={adjustment.surchargeCents} />
              </dd>
            </>
          )}
          {link?.role === 'payment' && (
            <>
              <dt className="text-muted-foreground">Conta paga</dt>
              <dd>
                <Link
                  href={otherHref(link.other.id)}
                  data-testid="anticipation-link"
                  className="font-medium underline decoration-rule-strong underline-offset-4"
                >
                  vencia em {link.other.dueDate ? formatDateBR(link.other.dueDate) : 'sem data'}, ver conta
                  original
                </Link>
              </dd>
            </>
          )}
          {link?.role === 'original' && (
            <>
              <dt className="text-muted-foreground">Pagamento</dt>
              <dd>
                <Link
                  href={otherHref(link.other.id)}
                  data-testid="anticipation-link"
                  className="font-medium underline decoration-rule-strong underline-offset-4"
                >
                  {link.other.postedDate ? formatDateBR(link.other.postedDate) : ''},{' '}
                  <Amount cents={link.other.amountCents} />, ver pagamento
                </Link>
                <span className="mt-0.5 block text-meta text-muted-foreground">
                  Fica de registro: não entra nas somas de{' '}
                  {entry.dueDate ? formatDateBR(entry.dueDate) : 'seu mês'}.
                </span>
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">Lançado</dt>
          <dd>
            por {personName(people, entry.createdById, entry.createdByName)}{' '}
            {SOURCE_LABEL[entry.source] ?? ''}
          </dd>
          {beneficiary && (
            <>
              <dt className="text-muted-foreground">De quem é</dt>
              <dd>{beneficiary}</dd>
            </>
          )}
          {entry.notes && (
            <>
              <dt className="text-muted-foreground">Observações</dt>
              <dd className="whitespace-pre-line">{entry.notes}</dd>
            </>
          )}
        </dl>
      </section>

      {/* a ação principal à vista; editar abre o formulário num painel (o detalhe é só leitura) */}
      <div className={cn('grid gap-2', !pane && 'sm:flex sm:flex-wrap')}>
        {pending && (
          <ConfirmPaymentDialog
            // trocar de linha no painel remonta o diálogo: o valor digitado não passa de um lançamento para outro
            // (só pelo id: com a versão, a baixa remontaria o diálogo no meio da animação de fechar)
            key={entry.id}
            id={entry.id}
            version={entry.version}
            description={entry.description}
            income={income}
            amountCents={entry.amountCents}
            today={hoje}
            wallets={wallets}
            trigger={
              <Button className={cn('w-full', !pane && 'sm:w-auto')}>
                {income ? 'Confirmar recebimento' : 'Confirmar pagamento'}
              </Button>
            }
          />
        )}
        {entry.status === 'POSTED' && entry.dueDate && editable && !walletSpend && (
          <ActionButton
            action={revertPaymentAction}
            fields={fields}
            label="Estornar baixa"
            confirm={{
              title: 'Estornar a baixa?',
              description: (
                <>
                  O lançamento volta a ficar {income ? 'a receber' : 'a pagar'}
                  {entry.estimatedAmountCents !== null && (
                    <>
                      {' '}
                      com o valor estimado (<Amount cents={entry.estimatedAmountCents} />)
                    </>
                  )}{' '}
                  e sai do saldo.
                </>
              ),
              confirmLabel: 'Estornar',
              money: entry.estimatedAmountCents !== null,
            }}
          />
        )}
        {isPayment && editable && (
          <ActionButton
            action={revertPaymentAction}
            fields={fields}
            label="Estornar pagamento"
            confirm={{
              title: 'Estornar este pagamento?',
              description: `O pagamento sai do saldo e a conta original volta para "a pagar"${
                link?.role === 'payment' && link.other.dueDate
                  ? `, vencendo em ${formatDateBR(link.other.dueDate)}`
                  : ''
              }.`,
              confirmLabel: 'Estornar',
            }}
          />
        )}
        {editable && (!walletSpend || plainWalletSpend) && (
          <SheetAction
            // a nova versão (depois de salvar) remonta o painel de edição fechado, com os valores novos
            key={`${entry.id}:${entry.version}`}
            label="Editar"
            title="Editar lançamento"
            money
            icon={<Pencil aria-hidden />}
          >
            <EntryForm
              key={entry.version} // depois de uma baixa o formulário recomeça com os valores novos, não os de antes
              categories={categories}
              people={people}
              today={hoje}
              returnTo={editReturn}
              wallets={walletOptions}
              defaults={{
                id: entry.id,
                version: entry.version,
                kind: entry.kind as 'INCOME' | 'EXPENSE',
                amountCents: entry.amountCents,
                description: entry.description,
                categoryId: entry.categoryId ?? '',
                paymentMethod: entry.paymentMethod,
                date: pending ? entry.dueDate! : (entry.postedDate ?? entry.transactionDate),
                beneficiaryUserId: entry.beneficiaryId,
                notes: entry.notes,
                pending,
                reopenable:
                  editable &&
                  !isPayment &&
                  !walletSpend &&
                  (canReopen || (entry.status === 'POSTED' && !!entry.dueDate)),
                ...(plainWalletSpend && entry.benefitWalletId ? { walletId: entry.benefitWalletId } : {}),
              }}
            />
          </SheetAction>
        )}
      </div>
    </div>
  );
}

/** Painel do detalhe ao lado da lista (`/lancamentos?detalhe=<uuid>`): nunca derruba a lista com 404 ou redirect. */
export async function EntryDetailPane({
  db,
  id,
  listHref,
  paneHref,
  people,
}: {
  db: AnyDB;
  id: string;
  listHref: string;
  paneHref: string;
  people: People;
}) {
  const detail = isEntryId(id) ? await loadEntryDetail(db, id, people) : { kind: 'missing' as const };
  if (detail.kind === 'ok') {
    return (
      <EntryDetailView
        detail={detail}
        variant="pane"
        back={listHref}
        listHref={listHref}
        paneHref={paneHref}
      />
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-1">
        <DetailPaneFocus id={id}>
          <h2
            id="entry-detail-title"
            tabIndex={-1}
            className="min-w-0 flex-1 pt-2 text-[1.1875rem] leading-snug font-semibold tracking-[-0.01em] break-words"
          >
            {detail.kind === 'plan' ? detail.description : 'Lançamento não encontrado'}
          </h2>
        </DetailPaneFocus>
        <Button asChild variant="ghost" size="icon" className="size-11 shrink-0">
          <Link
            href={listHref}
            replace
            scroll={false}
            aria-label="Fechar"
            title="Fechar (Esc)"
            data-pane-close=""
          >
            <X aria-hidden />
          </Link>
        </Button>
      </div>
      {detail.kind === 'plan' ? (
        <div className="space-y-3 rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">
            É uma compra no cartão: o detalhe fica na compra parcelada.
          </p>
          <Button asChild variant="outline" className="h-11">
            <Link href={`/cartoes/compras/${detail.planId}`}>Abrir compra parcelada</Link>
          </Button>
        </div>
      ) : (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          Ele pode ter sido excluído, ou o link está incompleto.
        </p>
      )}
    </div>
  );
}
