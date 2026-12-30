import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Ellipsis } from 'lucide-react';
import { DetailColumns } from '@/components/layout/detail-columns';
import { ActionButton } from '@/components/forms/action-button';
import { PageHeader } from '@/components/layout/page-header';
import { LoanInstallments } from '@/components/loans/loan-forms';
import { loanStatusTag } from '@/components/loans/loan-summary';
import { Amount } from '@/components/money/amount';
import { Meter } from '@/components/ui/meter';
import { SheetAction } from '@/components/ui/sheet-action';
import { getServiceCtx } from '@/server/session';
import { getLoan } from '@/db/queries/loans';
import { formatDateBR, today } from '@/domain/dates';
import { deleteLoanAction } from '../actions';

export const metadata: Metadata = { title: 'Empréstimo' };
export const dynamic = 'force-dynamic';

export default async function LoanPage({ params }: PageProps<'/emprestimos/[id]'>) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const hoje = today();
  const { db } = await getServiceCtx();
  const loan = await getLoan(db, id, hoje);
  if (!loan) notFound();
  const s = loan.summary;
  const canDelete = s.paidCount === 0;
  const status = loanStatusTag(s);
  const progress = `${s.paidCount} de ${loan.installmentCount} parcelas pagas`;

  return (
    <div className="mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader
        title={loan.name}
        description={loan.lender ?? undefined}
        back={{ href: '/emprestimos', label: 'Empréstimos' }}
        actions={
          <SheetAction
            label="Mais ações"
            description={loan.name}
            iconOnly
            variant="ghost"
            icon={<Ellipsis aria-hidden />}
          >
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                {canDelete
                  ? 'Excluir tira o valor recebido do saldo e apaga as parcelas. Só dá enquanto nenhuma parcela foi paga.'
                  : 'Já tem parcela paga, então não dá mais para excluir. Para desfazer um pagamento, volte a parcela para pendente em Lançamentos.'}
              </p>
              {canDelete && (
                <ActionButton
                  action={deleteLoanAction}
                  fields={{ id: loan.id }}
                  variant="destructive"
                  label="Excluir empréstimo"
                  pendingLabel="Excluindo…"
                  confirm={{
                    title: 'Excluir este empréstimo?',
                    description:
                      'O valor recebido sai do saldo da conta e as parcelas somem. Fica registrado no histórico de alterações.',
                    confirmLabel: 'Excluir',
                  }}
                />
              )}
            </div>
          </SheetAction>
        }
      />

      <DetailColumns
        aside={
          <section
            aria-label="Resumo do empréstimo"
            className="space-y-4 rounded-lg border bg-card p-4 sm:p-5"
          >
            <div className="space-y-2">
              {status}
              <div>
                <div className="text-sm text-muted-foreground">Falta pagar</div>
                <Amount
                  cents={s.remainingCents}
                  className="block text-figure-l font-[650] tracking-[-0.025em] [font-stretch:112%] sm:text-figure-xl"
                  data-testid="loan-remaining"
                />
              </div>
              {/* o parágrafo logo abaixo já comunica o progresso em texto: barra decorativa para leitor de tela */}
              <div aria-hidden="true">
                <Meter value={s.paidCount} max={loan.installmentCount} label="" />
              </div>
              <p className="text-sm text-muted-foreground">
                {progress}
                {s.nextDueDate && !s.settled ? `, próxima em ${formatDateBR(s.nextDueDate)}` : ''}
              </p>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t pt-4 text-sm">
              <Stat label="Recebido">
                <Amount cents={loan.principalCents} />
              </Stat>
              <Stat label="Total a pagar">
                <Amount cents={loan.totalCents} />
              </Stat>
              <Stat label="Juros embutidos">
                <Amount cents={loan.interestCents} />
              </Stat>
              <Stat label="Já pago">
                <Amount cents={s.paidCents} data-testid="loan-paid" />
              </Stat>
              <Stat label="Economia com desconto">
                <Amount
                  cents={s.savingsCents}
                  direction={s.savingsCents > 0 ? 'in' : undefined}
                  data-testid="loan-savings"
                />
              </Stat>
              {s.lateFeesCents > 0 && (
                <Stat label="Acréscimos pagos">
                  <Amount cents={s.lateFeesCents} className="text-destructive" />
                </Stat>
              )}
            </dl>
          </section>
        }
      >
        {/* uma lista só: as pagas e as pendentes, que você marca e paga com o botão que fica à vista */}
        <LoanInstallments
          loanId={loan.id}
          installments={loan.installments}
          total={loan.installmentCount}
          today={hoje}
        />

        {loan.notes && (
          <section aria-label="Observações" className="space-y-2 rounded-lg border bg-card p-4">
            <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Observações</h2>
            <p className="max-w-[65ch] text-sm whitespace-pre-line text-muted-foreground">{loan.notes}</p>
          </section>
        )}
      </DetailColumns>
    </div>
  );
}

/** Um par rótulo e valor do resumo: rótulo em tinta 2 à esquerda, valor alinhado à direita. */
function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </>
  );
}
