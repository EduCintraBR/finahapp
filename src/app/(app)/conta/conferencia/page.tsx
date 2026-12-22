import type { Metadata } from 'next';
import { CircleCheck, Scale } from 'lucide-react';
import { FormCard } from '@/components/forms/form-card';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { CardContent } from '@/components/ui/card';
import { ListGroup, ListRow } from '@/components/ui/list-row';
import { getPeople, getServiceCtx } from '@/server/session';
import { listCheckpoints } from '@/db/queries/entries';
import { formatDateBR, today } from '@/domain/dates';
import { personName } from '@/domain/people';
import { CheckpointForm } from './checkpoint-form';

export const metadata: Metadata = { title: 'Conferir saldo' };

/** Conferência do saldo com o banco (DESIGN.md §8): formulário numa folha e o histórico em linhas planas. */
export default async function CheckpointPage() {
  const ctx = await getServiceCtx();
  const [history, people] = await Promise.all([listCheckpoints(ctx.db), getPeople(ctx)]);
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader
        title="Conferir saldo"
        description="Abra o app do banco, veja o saldo e informe aqui. Se não bater, o Finah mostra a diferença."
        back={{ href: '/', label: 'Início' }}
      />
      <FormCard>
        <CardContent>
          <CheckpointForm today={today()} />
        </CardContent>
      </FormCard>

      {history.length > 0 && (
        <ListGroup title="Conferências anteriores">
          {history.map((h) => {
            const diff = h.statementCents - h.computedCents;
            const result =
              diff === 0 ? (
                'Bateu'
              ) : h.adjustmentTransactionId ? (
                <>
                  Ajuste de <Amount cents={diff} />
                </>
              ) : (
                <>
                  Diferença de <Amount cents={diff} /> sem ajuste
                </>
              );
            return (
              <ListRow
                key={h.id}
                // com ajuste, a linha inteira abre o lançamento dele
                href={
                  h.adjustmentTransactionId
                    ? `/lancamentos/${h.adjustmentTransactionId}?voltar=${encodeURIComponent('/conta/conferencia')}`
                    : undefined
                }
                icon={diff === 0 ? <CircleCheck /> : <Scale />}
                title={formatDateBR(h.date)}
                detail={[
                  <span key="result">
                    {result}, por {personName(people, h.createdById, h.createdByName)}
                  </span>,
                ]}
                value={<Amount cents={h.statementCents} className="font-medium" />}
              />
            );
          })}
        </ListGroup>
      )}
    </div>
  );
}
