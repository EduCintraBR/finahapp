import { Tag } from '@/components/ui/tag';
import type { EntryRow } from '@/db/queries/entries';
import { isScheduled } from '@/domain/account/rules';
import { formatDateBR, type ISODate } from '@/domain/dates';

/**
 * O que a linha de um lançamento diz além da data e da categoria (o mesmo do `EntryList`): de quem é o gasto, se
 * veio de um fixo, "Agendado para dd/mm" (marcado como pago com data depois de hoje: o dinheiro ainda não saiu) e
 * "Paga antes do vencimento" (UX-8: conta paga antes do vencimento; parcelas seguem com "Antecipar"). Vai no
 * `detail` da `ListRow`; itens falsos são ignorados.
 */
export function entryMarks(
  e: Pick<EntryRow, 'status' | 'postedDate' | 'beneficiaryName' | 'recurringTemplateId' | 'anticipatesId'>,
  today: ISODate,
): React.ReactNode[] {
  const scheduled = isScheduled(e, today);
  return [
    e.beneficiaryName && `de ${e.beneficiaryName}`,
    e.recurringTemplateId && 'fixo',
    scheduled && (
      <Tag key="scheduled" tone="open">
        Agendado para {formatDateBR(e.postedDate!).slice(0, 5)}
      </Tag>
    ),
    e.anticipatesId && !scheduled && (
      <Tag key="anticipated" tone="paid">
        Paga antes do vencimento
      </Tag>
    ),
  ];
}
