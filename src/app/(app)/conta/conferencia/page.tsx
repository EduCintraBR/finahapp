import type { Metadata } from 'next';
import Link from 'next/link';
import { CircleCheck, Scale } from 'lucide-react';
import { FormCard } from '@/components/forms/form-card';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { CardContent } from '@/components/ui/card';
import { ListGroup, ListRow } from '@/components/ui/list-row';
import { getDb } from '@/db/client';
import { listCheckpoints } from '@/db/queries/entries';
import { formatDateBR, today } from '@/domain/dates';
import { formatBRL } from '@/domain/money';
import { CheckpointForm } from './checkpoint-form';

export const metadata: Metadata = { title: 'Conferir saldo' };

/** Conferência do saldo com o banco (DESIGN.md §8): formulário numa folha e o histórico em linhas planas. */
export default async function CheckpointPage() {
  const history = await listCheckpoints(getDb());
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
            return (
              <ListRow
                key={h.id}
                icon={diff === 0 ? <CircleCheck /> : <Scale />}
                title={formatDateBR(h.date)}
                detail={[
                  `por ${h.createdByName}`,
                  diff === 0 ? (
                    'bateu'
                  ) : h.adjustmentTransactionId ? (
                    <Link
                      key="adj"
                      href={`/lancamentos/${h.adjustmentTransactionId}?voltar=${encodeURIComponent('/conta/conferencia')}`}
                      className="inline-flex min-h-11 items-center font-medium text-foreground underline decoration-rule-strong underline-offset-4 focus-visible:outline-offset-2"
                    >
                      ajuste de {formatBRL(diff)}
                    </Link>
                  ) : (
                    `diferença de ${formatBRL(diff)} sem ajuste`
                  ),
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
