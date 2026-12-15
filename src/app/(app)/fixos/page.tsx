import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Repeat } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { Amount } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import { ListRow } from '@/components/ui/list-row';
import { EmptyState } from '@/components/ui/states';
import { Tag } from '@/components/ui/tag';
import { ClearLeftPerson } from '@/components/recurring/clear-left-person';
import { getPeople, getServiceCtx } from '@/server/session';
import { listTemplates, type TemplateRow } from '@/db/queries/entries';
import { compareDates, formatMonthShort, monthStart, today } from '@/domain/dates';
import { hasCouple, isLeft, personName } from '@/domain/people';
import { PAYMENT_METHOD_LABEL } from '@/lib/labels';

export const metadata: Metadata = { title: 'Fixos e recorrentes' };

function statusOf(t: TemplateRow, month: string) {
  if (!t.isActive) return { label: 'Desativado', active: false };
  if (t.endMonth && compareDates(t.endMonth, month) < 0)
    return { label: `Encerrado em ${formatMonthShort(t.endMonth)}`, active: false };
  if (compareDates(t.startMonth, month) > 0)
    return { label: `Começa em ${formatMonthShort(t.startMonth)}`, active: true };
  return { label: null, active: true };
}

export default async function TemplatesPage() {
  const ctx = await getServiceCtx();
  const [templates, people] = await Promise.all([listTemplates(ctx.db), getPeople(ctx)]);
  const month = monthStart(today());
  const sections = [
    {
      title: 'Contas a pagar',
      direction: 'EXPENSE' as const,
      items: templates.filter((t) => t.direction === 'EXPENSE'),
    },
    {
      title: 'Receitas previstas',
      direction: 'INCOME' as const,
      items: templates.filter((t) => t.direction === 'INCOME'),
    },
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader
        title="Fixos e recorrentes"
        actions={
          <Button asChild size="sm">
            <Link href="/fixos/novo">
              <Plus aria-hidden /> Novo
            </Link>
          </Button>
        }
      />
      <p className="max-w-[65ch] text-sm text-muted-foreground">
        Todo mês o app cria cada conta como a pagar no dia do vencimento. Você dá baixa quando pagar.{' '}
        <Link href="/emprestimos" className="font-medium underline decoration-rule-strong underline-offset-4">
          Empréstimos parcelados ficam em Empréstimos.
        </Link>
      </p>

      {sections.map((s) => {
        const sorted = [...s.items].sort(
          (a, b) => Number(statusOf(b, month).active) - Number(statusOf(a, month).active),
        );
        // total por mês do que vale agora (sem os encerrados nem os que ainda vão começar)
        const monthly = s.items
          .filter((t) => statusOf(t, month).active && statusOf(t, month).label === null)
          .reduce((sum, t) => sum + t.amountCents, 0);
        return (
          <section key={s.title} aria-label={s.title} className="space-y-3">
            <div className="flex min-h-11 items-baseline justify-between gap-3">
              <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">{s.title}</h2>
              {monthly > 0 && (
                <span className="text-sm" data-testid={`fixos-total-${s.direction}`}>
                  <Amount cents={monthly} className="font-semibold" />
                  <span className="text-muted-foreground"> /mês</span>
                </span>
              )}
            </div>
            <div className="overflow-hidden rounded-lg border bg-card">
              {sorted.length === 0 ? (
                <EmptyState>Nenhum cadastrado.</EmptyState>
              ) : (
                <ul className="divide-y">
                  {sorted.map((t) => {
                    const st = statusOf(t, month);
                    return (
                      <ListRow
                        key={t.id}
                        href={`/fixos/${t.id}`}
                        icon={<Repeat />}
                        title={t.description}
                        detail={[
                          `dia ${t.dayOfMonth}`,
                          t.categoryName,
                          PAYMENT_METHOD_LABEL[t.paymentMethod],
                          // as Tags vão juntas num fato só: a vírgula do ListRow fica só entre textos
                          (t.type === 'RECURRING_VARIABLE' || st.label) && (
                            <span key="tags" className="inline-flex flex-wrap items-center gap-1">
                              {t.type === 'RECURRING_VARIABLE' && <Tag tone="open">Estimado</Tag>}
                              {st.label && <Tag tone="neutral">{st.label}</Tag>}
                            </span>
                          ),
                        ]}
                        value={
                          <Amount
                            cents={t.amountCents}
                            direction={t.direction === 'INCOME' ? 'in' : 'out'}
                            className="font-medium"
                          />
                        }
                        // EDU-107: fixo ativo de quem saiu; fora do link da linha (não aninha botão em link)
                        below={
                          st.active && people.left.length > 0 ? (
                            <ClearLeftPerson
                              id={t.id}
                              title={t.description}
                              name={
                                isLeft(people, t.beneficiaryUserId)
                                  ? personName(people, t.beneficiaryUserId!)
                                  : null
                              }
                              couple={hasCouple(people)}
                            />
                          ) : undefined
                        }
                      />
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
