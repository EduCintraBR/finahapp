import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { OnboardingForm } from '@/components/cards/onboarding-form';
import { FormCard } from '@/components/forms/form-card';
import { PageHeader } from '@/components/layout/page-header';
import { CardContent } from '@/components/ui/card';
import { getPeople, getServiceCtx } from '@/server/session';
import { listCardSummaries } from '@/db/queries/cards';
import { listCategories } from '@/db/queries/lookups';
import { today, toMonthParam } from '@/domain/dates';

export const metadata: Metadata = { title: 'Registrar parcelamento antigo' };

export default async function OnboardingPage({ params }: PageProps<'/cartoes/[id]/em-andamento'>) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await getServiceCtx();
  const { db } = ctx;
  const [[s], categories, people] = await Promise.all([
    listCardSummaries(db, today(), { cardId: id }),
    listCategories(db),
    getPeople(ctx),
  ]);
  if (!s) notFound();
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader
        title="Registrar parcelamento antigo"
        description="Para compras parceladas feitas antes de começar a usar o Finah. Ex.: geladeira em 10x, já na parcela 9."
        back={{ href: `/cartoes/${id}`, label: s.card.name }}
      />
      <FormCard>
        <CardContent>
          <OnboardingForm
            cardId={id}
            categories={categories}
            people={people}
            currentMonth={toMonthParam(s.currentInvoice.referenceMonth)}
            storeCreditDue={s.card.kind === 'STORE_CREDIT' ? s.currentInvoice.dueDate : undefined}
          />
        </CardContent>
      </FormCard>
    </div>
  );
}
