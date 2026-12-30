import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { FileUp } from 'lucide-react';
import { UploadStatementForm } from '@/components/imports/import-forms';
import { PageHeader } from '@/components/layout/page-header';
import { ListRow } from '@/components/ui/list-row';
import { Tag } from '@/components/ui/tag';
import { getServiceCtx } from '@/server/session';
import { listCardSummaries } from '@/db/queries/cards';
import { listCardImports } from '@/db/queries/imports';
import { formatMonthLabel, today, toMonthParam } from '@/domain/dates';

export const metadata: Metadata = { title: 'Importar fatura' };

export default async function ImportPage({ params }: PageProps<'/cartoes/[id]/importar'>) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { db } = await getServiceCtx();
  const [[s], imports] = await Promise.all([
    listCardSummaries(db, today(), { cardId: id }),
    listCardImports(db, id),
  ]);
  if (!s) notFound();
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader
        title="Importar fatura (OFX ou CSV)"
        description="O app compara cada linha com o que já está lançado e mostra tudo para você revisar. Nada entra sem a sua confirmação. Pode importar a mesma fatura de novo mais tarde: só as linhas novas entram."
        back={{ href: `/cartoes/${id}`, label: s.card.name }}
      />
      <section aria-label="Enviar arquivo" className="rounded-lg border bg-card p-4 sm:p-5">
        <UploadStatementForm cardId={id} currentMonth={toMonthParam(today())} />
      </section>
      {imports.length > 0 && (
        <section aria-label="Importações anteriores" className="overflow-hidden rounded-lg border bg-card">
          <header className="flex min-h-12 items-center border-b px-4">
            <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Importações anteriores</h2>
          </header>
          <ul className="divide-y">
            {imports.map((i) => (
              <ListRow
                key={i.id}
                href={`/importacoes/${i.id}`}
                icon={<FileUp />}
                title={i.fileName}
                detail={[`Fatura de ${formatMonthLabel(i.referenceMonth)}`]}
                value={
                  i.pending > 0 ? (
                    <Tag tone="open">{i.pending} a revisar</Tag>
                  ) : (
                    <Tag tone="paid">Concluída</Tag>
                  )
                }
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
