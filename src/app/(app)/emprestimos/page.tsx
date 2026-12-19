import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { LoanListRow } from '@/components/loans/loan-summary';
import { Button } from '@/components/ui/button';
import { ListGroup } from '@/components/ui/list-row';
import { EmptyState } from '@/components/ui/states';
import { getServiceCtx } from '@/server/session';
import { listLoans } from '@/db/queries/loans';
import { today } from '@/domain/dates';

export const metadata: Metadata = { title: 'Empréstimos' };
export const dynamic = 'force-dynamic';

export default async function LoansPage() {
  const { db } = await getServiceCtx();
  const loans = await listLoans(db, today());
  const groups = [
    { title: 'Em andamento', items: loans.filter((l) => !l.summary.settled) },
    { title: 'Quitados', items: loans.filter((l) => l.summary.settled) },
  ].filter((g) => g.items.length > 0);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader
        title="Empréstimos"
        actions={
          <Button asChild size="sm">
            <Link href="/emprestimos/novo">
              <Plus aria-hidden /> Novo
            </Link>
          </Button>
        }
      />
      {loans.length === 0 ? (
        <div className="rounded-lg border bg-card">
          <EmptyState>
            Nenhum empréstimo cadastrado. Informe o valor que recebeu e o total a pagar com juros: o app
            divide em parcelas, mostra o que falta e calcula o desconto quando você adianta.
          </EmptyState>
        </div>
      ) : (
        groups.map((g) => (
          <ListGroup key={g.title} title={g.title} aria-label={g.title}>
            {g.items.map((l) => (
              <LoanListRow key={l.id} l={l} href={`/emprestimos/${l.id}`} />
            ))}
          </ListGroup>
        ))
      )}
    </div>
  );
}
