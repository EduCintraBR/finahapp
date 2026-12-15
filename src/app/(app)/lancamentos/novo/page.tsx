import type { Metadata } from 'next';
import { EntryForm } from '@/components/entries/entry-form';
import { PageHeader } from '@/components/layout/page-header';
import { FormCard } from '@/components/forms/form-card';
import { CardContent } from '@/components/ui/card';
import { getPeople, getServiceCtx } from '@/server/session';
import { listBenefitCards } from '@/db/queries/benefits';
import { getPrimaryAccount } from '@/db/queries/accounts';
import { getPurchaseTarget, listActiveCards, listCardSummaries } from '@/db/queries/cards';
import { listCategories } from '@/db/queries/lookups';
import { formatMonthLabel, monthStart, today } from '@/domain/dates';

export const metadata: Metadata = { title: 'Novo lançamento' };

export default async function NewEntryPage({ searchParams }: PageProps<'/lancamentos/novo'>) {
  const { tipo, cartao, carteira, fatura } = await searchParams;
  const ctx = await getServiceCtx();
  const { db } = ctx;
  const hoje = today();
  const [categories, people, cards, benefitCards, account] = await Promise.all([
    listCategories(db),
    getPeople(ctx),
    listActiveCards(db),
    listBenefitCards(db, hoje, monthStart(hoje)),
    getPrimaryAccount(db),
  ]);
  // D99: "Lançar compra" na fatura atual em aberto. Fatura que não é mais a atual (ou de outro cartão) é
  // ignorada e o formulário segue o fluxo normal; o servidor confere de novo ao gravar.
  const target =
    typeof fatura === 'string' && typeof cartao === 'string' && account && isUuid(fatura) && isUuid(cartao)
      ? await getPurchaseTarget(db, cartao, fatura, hoje, account.openingBalanceDate)
      : null;
  // crediário (D73): quando vence a fatura de uma compra feita hoje, para a prévia dos juros
  const nextDue = cards.some((c) => c.kind === 'STORE_CREDIT')
    ? new Map((await listCardSummaries(db, hoje)).map((s) => [s.card.id, s.currentInvoice.dueDate]))
    : new Map<string, string>();
  // carteiras de cartões de benefícios (inclusive encerrados: o saldo que sobrou ainda pode ser gasto)
  const wallets = benefitCards.flatMap((c) =>
    c.wallets.map((w) => ({ id: w.id, label: `${c.name}, ${w.name}`, balanceCents: w.balanceCents })),
  );
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <PageHeader
        title={target ? 'Lançar compra' : 'Novo lançamento'}
        back={
          target
            ? {
                href: `/cartoes/faturas/${target.invoiceId}`,
                label: `Fatura de ${formatMonthLabel(target.referenceMonth)}`,
              }
            : undefined
        }
      />
      <FormCard>
        <CardContent>
          <EntryForm
            // escolher outro tipo no (+) já estando aqui muda só a URL: a key recria o formulário no tipo novo
            key={`${tipo ?? ''}:${cartao ?? ''}:${carteira ?? ''}:${target?.invoiceId ?? ''}`}
            categories={categories}
            people={people}
            today={hoje}
            returnTo="/lancamentos"
            cards={cards.map((c) => ({
              id: c.id,
              name: c.name,
              kind: c.kind,
              nextDueDate: nextDue.get(c.id),
            }))}
            wallets={wallets}
            initialMode={
              tipo === 'cartao'
                ? 'CARD'
                : tipo === 'beneficio'
                  ? 'BENEFIT'
                  : tipo === 'receita'
                    ? 'INCOME'
                    : undefined
            }
            initialWalletId={wallets.find((w) => w.id === carteira)?.id}
            // vindo da tela de um cartão, a compra já vem nesse cartão (e não no primeiro da lista)
            initialCardId={cards.find((c) => c.id === cartao)?.id}
            invoiceTarget={target ?? undefined}
          />
        </CardContent>
      </FormCard>
      <p className="text-center text-xs text-muted-foreground">
        Contas que se repetem todo mês (inclusive assinaturas no cartão): cadastre em Fixos.
      </p>
    </div>
  );
}

const isUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);
