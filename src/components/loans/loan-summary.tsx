import { Landmark } from 'lucide-react';
import { Amount } from '@/components/money/amount';
import { ListRow } from '@/components/ui/list-row';
import { Tag } from '@/components/ui/tag';
import type { LoanView } from '@/db/queries/loans';
import { formatDateBR } from '@/domain/dates';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Situação do empréstimo em texto (nunca só cor): quitado ou parcelas atrasadas. Em dia não é exceção, então não tem
 * tag (`null`, para o `ListRow` não deixar uma vírgula sobrando).
 */
export function loanStatusTag(s: LoanView['summary']) {
  if (s.settled)
    return (
      <Tag key="status" tone="neutral">
        Quitado
      </Tag>
    );
  if (s.overdueCount > 0)
    return (
      <Tag key="status" tone="late">
        {plural(s.overdueCount, 'parcela atrasada', 'parcelas atrasadas')}
      </Tag>
    );
  return null;
}

/** Empréstimo numa linha da lista: o que falta pagar à direita; credor, parcelas pagas e a próxima no detalhe. */
export function LoanListRow({ l, href }: { l: LoanView; href: string }) {
  const s = l.summary;
  return (
    <ListRow
      href={href}
      icon={<Landmark />}
      title={l.name}
      detail={[
        l.lender,
        `${s.paidCount} de ${l.installmentCount} parcelas pagas`,
        !s.settled && s.nextDueDate && `próxima ${formatDateBR(s.nextDueDate).slice(0, 5)}`,
        // no grupo "Quitados" o cabeçalho já diz a situação: evita repetir a tag em cada linha
        !s.settled && loanStatusTag(s),
      ]}
      value={
        <span className="flex flex-col items-end">
          <span className="text-meta leading-tight text-muted-foreground">Falta pagar</span>
          <Amount cents={s.remainingCents} className="font-semibold" />
        </span>
      }
    />
  );
}
