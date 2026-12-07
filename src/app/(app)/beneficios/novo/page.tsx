import type { Metadata } from 'next';
import { BenefitCardForm } from '@/components/benefits/benefit-forms';
import { FormCard } from '@/components/forms/form-card';
import { PageHeader } from '@/components/layout/page-header';
import { CardContent } from '@/components/ui/card';
import { creditDateFor } from '@/domain/benefits/credits';
import { addMonths, compareDates, monthStart, today, toMonthParam } from '@/domain/dates';

export const metadata: Metadata = { title: 'Novo cartão de benefícios' };
export const dynamic = 'force-dynamic';

export default function NewBenefitCardPage() {
  const hoje = today();
  // primeiro mês cujo crédito (no último dia útil) ainda não caiu
  let first = monthStart(hoje);
  while (compareDates(creditDateFor({ rule: 'LAST_BUSINESS_DAY', day: null }, first), hoje) <= 0) {
    first = addMonths(first, 1);
  }
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader
        title="Novo cartão de benefícios"
        description="Cartão pré-pago da empresa (multibenefícios, refeição e alimentação). Todo mês o app credita o valor de cada carteira, como uma receita, sem mexer no saldo da conta."
        back={{ href: '/cartoes', label: 'Cartões' }}
      />
      <FormCard>
        <CardContent>
          <BenefitCardForm defaultStartMonth={toMonthParam(first)} />
        </CardContent>
      </FormCard>
    </div>
  );
}
