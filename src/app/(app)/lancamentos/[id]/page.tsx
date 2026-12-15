import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { EntryDetailView, isEntryId, loadEntryDetail } from '@/components/entries/entry-detail';
import { getPeople, getServiceCtx } from '@/server/session';

export const metadata: Metadata = { title: 'Lançamento' };

/** Detalhe em tela inteira (celular, iPad em pé, link direto). O mesmo miolo vira painel em `/lancamentos?detalhe=`. */
export default async function EntryPage({ params, searchParams }: PageProps<'/lancamentos/[id]'>) {
  const { id } = await params;
  const { voltar } = await searchParams;
  if (!isEntryId(id)) notFound();
  const ctx = await getServiceCtx();
  const detail = await loadEntryDetail(ctx.db, id, await getPeople(ctx));
  if (detail.kind === 'missing') notFound();
  if (detail.kind === 'plan') redirect(`/cartoes/compras/${detail.planId}`);

  const { entry, benefitCards } = detail;
  const benefitCard = benefitCards.find((c) => c.wallets.some((w) => w.id === entry.benefitWalletId));
  const back =
    typeof voltar === 'string' && voltar.startsWith('/') && !voltar.startsWith('//')
      ? voltar
      : benefitCard
        ? `/beneficios/${benefitCard.id}`
        : '/lancamentos';
  return <EntryDetailView detail={detail} variant="page" back={back} />;
}
