import type { Metadata } from 'next';
import { TemplateForm } from '@/components/recurring/template-form';
import { CardContent } from '@/components/ui/card';
import { FormCard } from '@/components/forms/form-card';
import { PageHeader } from '@/components/layout/page-header';
import { getPeople, getServiceCtx } from '@/server/session';
import { listActiveCards } from '@/db/queries/cards';
import { listCategories } from '@/db/queries/lookups';
import { today, toMonthParam } from '@/domain/dates';

export const metadata: Metadata = { title: 'Novo fixo' };

export default async function NewTemplatePage() {
  const ctx = await getServiceCtx();
  const { db } = ctx;
  const [categories, people, cards] = await Promise.all([
    listCategories(db),
    getPeople(ctx),
    listActiveCards(db),
  ]);
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <PageHeader title="Novo fixo ou recorrente" back={{ href: '/fixos', label: 'Fixos' }} />
      <FormCard>
        <CardContent>
          <TemplateForm
            categories={categories}
            people={people}
            currentMonth={toMonthParam(today())}
            cards={cards.filter((c) => c.kind === 'CARD').map((c) => ({ id: c.id, name: c.name }))}
          />
        </CardContent>
      </FormCard>
      <p className="text-center text-xs text-muted-foreground">
        Assinatura no cartão (Netflix, Spotify…): escolha “Cartão de crédito” como meio.
      </p>
    </div>
  );
}
