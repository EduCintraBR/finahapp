import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Ellipsis, Pencil } from 'lucide-react';
import { EntryRowItem } from '@/components/entries/entry-list';
import { ActionButton } from '@/components/forms/action-button';
import { DetailColumns } from '@/components/layout/detail-columns';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { EndTemplateForm } from '@/components/recurring/end-template-form';
import { ClearLeftPerson } from '@/components/recurring/clear-left-person';
import { TemplateForm } from '@/components/recurring/template-form';
import { SheetAction } from '@/components/ui/sheet-action';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import { getPeople, getServiceCtx } from '@/server/session';
import { listActiveCards } from '@/db/queries/cards';
import { getTemplate, listOccurrences } from '@/db/queries/entries';
import { listCategories } from '@/db/queries/lookups';
import { compareDates, formatMonthLabel, monthStart, today, toMonthParam } from '@/domain/dates';
import { hasCouple, isLeft, personName } from '@/domain/people';
import { PAYMENT_METHOD_LABEL, RECURRING_TYPE_LABEL } from '@/lib/labels';
import { deleteTemplateAction } from '../actions';

export const metadata: Metadata = { title: 'Fixo' };

export default async function TemplatePage({ params }: PageProps<'/fixos/[id]'>) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await getServiceCtx();
  const { db } = ctx;
  const [t, people, occurrences, cards] = await Promise.all([
    getTemplate(db, id),
    getPeople(ctx),
    listOccurrences(db, [id]),
    listActiveCards(db),
  ]);
  if (!t) notFound();
  const categories = await listCategories(db, { alsoIds: [t.categoryId] });

  const hoje = today();
  const month = monthStart(hoje);
  const ended = !t.isActive || (t.endMonth !== null && compareDates(t.endMonth, month) < 0);
  const effectiveDefault = compareDates(t.startMonth, month) > 0 ? t.startMonth : month;

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader
        title={t.description}
        description={t.direction === 'INCOME' ? 'Receita prevista' : 'Conta a pagar'}
        back={{ href: '/fixos', label: 'Fixos' }}
        actions={
          <SheetAction
            label="Mais ações"
            description={t.description}
            iconOnly
            variant="ghost"
            icon={<Ellipsis aria-hidden />}
          >
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Excluir apaga este fixo e as contas dele que não foram pagas (a pagar e canceladas, de
                qualquer mês). As já pagas ficam no extrato e no saldo, só deixam de ser ligadas a um fixo.
              </p>
              <ActionButton
                action={deleteTemplateAction}
                fields={{ id: t.id }}
                variant="destructive"
                label="Excluir fixo"
                pendingLabel="Excluindo…"
                confirm={{
                  title: 'Excluir este fixo?',
                  description:
                    'O fixo e todas as contas dele ainda não pagas somem do histórico. As contas já pagas continuam no extrato e o saldo não muda. Fica registrado no histórico de alterações.',
                  confirmLabel: 'Excluir',
                }}
              />
            </div>
          </SheetAction>
        }
      />

      <DetailColumns
        aside={
          <>
            <section aria-label="Resumo do fixo" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
              <div className="space-y-2">
                {ended && <Tag tone="neutral">{!t.isActive ? 'Desativado' : 'Encerrado'}</Tag>}
                <Amount
                  cents={t.amountCents}
                  direction={t.direction === 'INCOME' ? 'in' : 'out'}
                  className="block text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%] sm:text-figure-xl"
                />
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t pt-4 text-sm">
                <dt className="text-muted-foreground">Tipo</dt>
                <dd>{RECURRING_TYPE_LABEL[t.type]}</dd>
                <dt className="text-muted-foreground">Vencimento</dt>
                <dd>todo dia {t.dayOfMonth}</dd>
                <dt className="text-muted-foreground">Categoria</dt>
                <dd>
                  {t.categoryName}, {PAYMENT_METHOD_LABEL[t.paymentMethod]}
                </dd>
                <dt className="text-muted-foreground">Período</dt>
                <dd className="first-letter:uppercase">
                  {formatMonthLabel(t.startMonth)}
                  {t.endMonth ? ` até ${formatMonthLabel(t.endMonth)}` : ' em diante'}
                  {!t.isActive && ' (desativado)'}
                </dd>
              </dl>
              {/* EDU-107: fixo ativo de quem saiu; o aviso fica no quadro, abaixo dos dados */}
              {!ended && people.left.length > 0 && (
                <ClearLeftPerson
                  id={t.id}
                  title={t.description}
                  name={isLeft(people, t.beneficiaryUserId) ? personName(people, t.beneficiaryUserId!) : null}
                  couple={hasCouple(people)}
                  className="border-t pt-4"
                />
              )}
            </section>

            {/* só leitura; mudar e encerrar abrem painel (o vermelho cheio só dentro do "Encerrar") */}
            {!ended && (
              <div className="grid grid-cols-2 gap-2">
                <SheetAction
                  label="Editar"
                  title="Alterar a partir de um mês"
                  description="Reajuste de aluguel, mudança de vencimento etc. Os meses anteriores ficam como estão."
                  icon={<Pencil aria-hidden />}
                  money
                >
                  <TemplateForm
                    categories={categories}
                    people={people}
                    currentMonth={toMonthParam(effectiveDefault)}
                    cards={cards.filter((c) => c.kind === 'CARD').map((c) => ({ id: c.id, name: c.name }))}
                    defaults={{
                      id: t.id,
                      direction: t.direction,
                      type: t.type,
                      description: t.description,
                      categoryId: t.categoryId,
                      amountCents: t.amountCents,
                      dayOfMonth: t.dayOfMonth,
                      paymentMethod: t.paymentMethod,
                      creditCardId: t.creditCardId,
                      beneficiaryUserId: t.beneficiaryUserId,
                    }}
                  />
                </SheetAction>
                <SheetAction
                  label="Encerrar"
                  title="Encerrar este fixo"
                  description="Para de gerar contas depois do mês escolhido (por exemplo, o mês atual). O que já foi gerado até lá continua no histórico."
                >
                  <EndTemplateForm id={t.id} defaultMonth={toMonthParam(month)} />
                </SheetAction>
              </div>
            )}
          </>
        }
      >
        <section aria-label="Histórico" className="overflow-hidden rounded-lg border bg-card">
          <header className="flex min-h-12 items-center border-b px-4">
            <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Histórico</h2>
          </header>
          {occurrences.length === 0 ? (
            <EmptyState>Nenhuma conta gerada ainda.</EmptyState>
          ) : (
            <ul className="divide-y">
              {occurrences.map((e) => (
                <li key={e.id}>
                  <EntryRowItem
                    e={e}
                    people={people}
                    today={hoje}
                    href={`/lancamentos/${e.id}?voltar=/fixos/${t.id}`}
                    showDate
                    hideRecurring
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      </DetailColumns>
    </div>
  );
}
