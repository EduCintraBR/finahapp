import { directionOf } from '@/components/money/amount';
import type { EntryRow } from '@/db/queries/entries';
import { isScheduled } from '@/domain/account/rules';
import type { ISODate } from '@/domain/dates';

const signed = (e: EntryRow) => (directionOf(e.kind) === 'in' ? e.amountCents : -e.amountCents);

/**
 * Totais do dia no cabeçalho (UX §7.2, decisão do PM no #117; cheio = aconteceu, tracejado = previsto):
 * - `realized`: soma só o que aconteceu (pago/recebido, sem agendamento);
 * - `planned`: quando o dia tem pendente ou agendado, o total com eles (o que vai dar o dia), marcado "previsto".
 * Dia só com pendentes tem só `planned`. Mostra com ≥ 2 itens ativos; cancelados e substituídos ficam fora.
 * O sinal vem de `directionOf`: ajuste e transferência de entrada somam, como na linha.
 */
export function dayTotal(
  items: EntryRow[],
  today: ISODate,
): { realized: number | null; planned: number | null } | null {
  const active = items.filter((e) => e.status !== 'CANCELLED' && e.status !== 'ANTICIPATED');
  if (active.length < 2) return null;
  const happened = active.filter((e) => e.status === 'POSTED' && !isScheduled(e, today));
  const sum = (list: EntryRow[]) => list.reduce((acc, e) => acc + signed(e), 0);
  return {
    realized: happened.length > 0 ? sum(happened) : null,
    planned: happened.length < active.length ? sum(active) : null,
  };
}
