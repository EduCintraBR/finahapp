import { CategoryIcon } from '@/components/categories/category-icon';
import { Amount, directionOf } from '@/components/money/amount';
import { ListRow } from '@/components/ui/list-row';
import { ShowMoreList } from '@/components/ui/show-more-list';
import { Tag } from '@/components/ui/tag';
import type { EntryRow } from '@/db/queries/entries';
import { dueHighlight } from '@/domain/account/rules';
import { formatDateBR, type ISODate } from '@/domain/dates';
import { formatDecimalBR } from '@/domain/money';
import { ConfirmPaymentDialog, type PayWithWallet } from './confirm-payment-dialog';

/**
 * Situação do vencimento na linha do pendente (DESIGN.md §8): atrasada em `Tag` vermelha cheia, "Vence hoje" em `Tag`
 * amarela cheia e o resto em texto ("Vence 10/12"). O texto diz a situação; a cor só reforça.
 */
export function DueTag({
  dueDate,
  today,
  income = false,
}: {
  dueDate: ISODate;
  today: ISODate;
  /** receita vencida é "Atrasado" (o salário); conta e fatura, "Atrasada" */
  income?: boolean;
}) {
  const h = dueHighlight(dueDate, today);
  const day = formatDateBR(dueDate).slice(0, 5);
  if (h === 'OVERDUE')
    return (
      <Tag tone="late">
        {income ? 'Atrasado' : 'Atrasada'} desde {day}
      </Tag>
    );
  if (h === 'TODAY') return <Tag tone="today">Vence hoje</Tag>;
  return <span className="whitespace-nowrap">Vence {day}</span>;
}

/**
 * Pendentes com baixa rápida (2 toques a partir da Início: "Paguei" → "Confirmar"), em `ListRow` (UX §7.1): o nome
 * usa a linha toda ao lado do botão; valor previsto (tinta 2, tracejado, com sinal) e vencimento vão embaixo. Com
 * `limit`, mostra os primeiros e abre o resto no lugar.
 */
export function PendingList({
  entries,
  today,
  wallets = [],
  limit,
}: {
  entries: EntryRow[];
  today: ISODate;
  wallets?: PayWithWallet[];
  limit?: number;
}) {
  if (entries.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-sm text-muted-foreground">
        Nenhuma conta pendente no mês. Faturas em Cartões.
      </p>
    );
  }
  const items = entries.map((e) => (
    <ListRow
      key={e.id}
      href={`/lancamentos/${e.id}`}
      icon={<CategoryIcon name={e.categoryIcon} />}
      title={e.description}
      value={<Amount cents={e.amountCents} direction={directionOf(e.kind)} pending />}
      detail={[<DueTag key="due" dueDate={e.dueDate!} today={today} income={directionOf(e.kind) === 'in'} />]}
      action={
        <ConfirmPaymentDialog
          id={e.id}
          version={e.version}
          description={e.description}
          income={e.kind === 'INCOME'}
          amountText={formatDecimalBR(e.amountCents)}
          today={today}
          wallets={e.loanId === null ? wallets : []}
        />
      }
    />
  ));
  return limit ? (
    <ShowMoreList limit={limit} noun="pendentes" className="divide-y">
      {items}
    </ShowMoreList>
  ) : (
    <ul className="divide-y">{items}</ul>
  );
}
