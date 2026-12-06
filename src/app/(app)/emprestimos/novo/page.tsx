import type { Metadata } from 'next';
import { FormCard } from '@/components/forms/form-card';
import { PageHeader } from '@/components/layout/page-header';
import { LoanForm } from '@/components/loans/loan-forms';
import { CardContent } from '@/components/ui/card';
import { addMonths, today } from '@/domain/dates';

export const metadata: Metadata = { title: 'Novo empréstimo' };
export const dynamic = 'force-dynamic';

export default function NewLoanPage() {
  const hoje = today();
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <PageHeader
        title="Novo empréstimo"
        description="Você informa o que recebeu e o total a pagar já com juros. O app divide em parcelas mensais."
        back={{ href: '/emprestimos', label: 'Empréstimos' }}
      />
      <FormCard>
        <CardContent>
          <LoanForm today={hoje} defaultFirstDue={addMonths(hoje, 1)} />
        </CardContent>
      </FormCard>
    </div>
  );
}
