import type { Metadata } from 'next';
import { FileUp } from 'lucide-react';
import { UploadAccountStatementForm } from '@/components/imports/account-import-forms';
import { PageHeader } from '@/components/layout/page-header';
import { ListGroup, ListRow } from '@/components/ui/list-row';
import { Tag } from '@/components/ui/tag';
import { getServiceCtx } from '@/server/session';
import { listBankImports } from '@/db/queries/imports';
import { formatDateBR } from '@/domain/dates';

export const metadata: Metadata = { title: 'Importar extrato' };
export const dynamic = 'force-dynamic';

export default async function ImportAccountPage() {
  const { db } = await getServiceCtx();
  const imports = await listBankImports(db);
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader
        title="Importar extrato da conta (OFX ou CSV)"
        description="O app compara cada linha com o que já está lançado (inclusive contas pendentes, que recebem a baixa) e mostra tudo para você revisar. Nada entra sem a sua confirmação."
        back={{ href: '/lancamentos', label: 'Lançamentos' }}
      />
      <section aria-label="Enviar arquivo" className="rounded-lg border bg-card p-4 sm:p-5">
        <UploadAccountStatementForm />
      </section>
      {imports.length > 0 && (
        <ListGroup title="Importações anteriores" aria-label="Importações anteriores">
          {imports.map((i) => (
            <ListRow
              key={i.id}
              href={`/importacoes/${i.id}`}
              icon={<FileUp />}
              title={i.fileName}
              detail={[
                i.periodStart && i.periodEnd
                  ? `${formatDateBR(i.periodStart)} a ${formatDateBR(i.periodEnd)}`
                  : null,
              ]}
              value={
                i.pending > 0 ? (
                  <Tag tone="open">{i.pending} a revisar</Tag>
                ) : (
                  <Tag tone="paid">Concluída</Tag>
                )
              }
            />
          ))}
        </ListGroup>
      )}
    </div>
  );
}
