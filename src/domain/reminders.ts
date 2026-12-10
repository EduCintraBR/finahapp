import { DUE_SOON_DAYS, dueHighlight } from './account/rules';
import { addDays, compareDates, formatDateBR, type ISODate } from './dates';
import type { Cents } from './money';

/**
 * Lembretes da Início (EDU-61/EDU-63): o que vence hoje, o que atrasou e as faturas que vencem em breve. Só leitura;
 * a referência é sempre hoje (São Paulo), não o mês escolhido na tela. Igual para as duas pessoas do casal.
 */

/** Conta pendente da conta principal (despesa, inclui parcela de empréstimo) ou fatura com saldo a pagar. */
export type ReminderItem = {
  id: string;
  kind: 'bill' | 'invoice';
  /** nome da conta ("Internet") ou "Fatura Nubank" */
  name: string;
  dueDate: ISODate;
  /** o que falta pagar */
  cents: Cents;
};

export type ReminderGroupKey = 'late' | 'today' | 'soon';

export type ReminderGroup = {
  key: ReminderGroupKey;
  /** vencimento mais antigo primeiro */
  items: ReminderItem[];
  totalCents: Cents;
  /** 1 item: o nome; vários: a contagem ("2 contas e 1 fatura") */
  title: string;
  /** texto da Tag ("Atrasada desde 05/12", "Vencem hoje", "Vence amanhã"...) */
  tag: string;
};

/** Último dia que a consulta precisa olhar: as faturas "em breve" vencem até hoje + 3 dias. */
export const reminderWindowEnd = (today: ISODate): ISODate => addDays(today, DUE_SOON_DAYS);

const dayMonth = (d: ISODate) => formatDateBR(d).slice(0, 5);

function countLabel(items: ReminderItem[]): string {
  const bills = items.filter((i) => i.kind === 'bill').length;
  const invoices = items.length - bills;
  const parts: string[] = [];
  if (bills > 0) parts.push(`${bills} ${bills === 1 ? 'conta' : 'contas'}`);
  if (invoices > 0) parts.push(`${invoices} ${invoices === 1 ? 'fatura' : 'faturas'}`);
  return parts.join(' e ');
}

function groupOf(item: ReminderItem, today: ISODate): ReminderGroupKey | null {
  const h = dueHighlight(item.dueDate, today);
  if (h === 'OVERDUE') return 'late';
  if (h === 'TODAY') return 'today';
  // conta que ainda vai vencer não entra: só a fatura avisa antes
  return h === 'SOON' && item.kind === 'invoice' ? 'soon' : null;
}

function tagOf(key: ReminderGroupKey, items: ReminderItem[], today: ISODate): string {
  const one = items.length === 1;
  const first = items[0]!;
  if (key === 'late') return one ? `Atrasada desde ${dayMonth(first.dueDate)}` : 'Atrasadas';
  if (key === 'today') return one ? 'Vence hoje' : 'Vencem hoje';
  if (!one) return `Vencem até ${dayMonth(items.at(-1)!.dueDate)}`;
  return first.dueDate === addDays(today, 1) ? 'Vence amanhã' : `Vence ${dayMonth(first.dueDate)}`;
}

/**
 * Monta as até 3 linhas do aviso, nesta ordem: atrasadas, vencem hoje e faturas que vencem em até 3 dias. Cada item
 * entra numa linha só; item sem nada a pagar (fatura quitada) fica de fora. Sem nada a avisar, devolve [].
 */
export function reminderGroups(items: ReminderItem[], today: ISODate): ReminderGroup[] {
  const sorted = items
    .filter((i) => i.cents > 0)
    .sort(
      (a, b) =>
        compareDates(a.dueDate, b.dueDate) ||
        a.name.localeCompare(b.name, 'pt-BR') ||
        a.id.localeCompare(b.id),
    );
  const keys: ReminderGroupKey[] = ['late', 'today', 'soon'];
  return keys.flatMap((key) => {
    const list = sorted.filter((i) => groupOf(i, today) === key);
    if (list.length === 0) return [];
    return [
      {
        key,
        items: list,
        totalCents: list.reduce((s, i) => s + i.cents, 0),
        title: list.length === 1 ? list[0]!.name : countLabel(list),
        tag: tagOf(key, list, today),
      },
    ];
  });
}

/** Vencimento de um item na lista aberta de um grupo: "venceu 05/12" ou "vence 13/12". */
export function reminderItemDue(item: ReminderItem, today: ISODate): string {
  return `${compareDates(item.dueDate, today) < 0 ? 'venceu' : 'vence'} ${dayMonth(item.dueDate)}`;
}
