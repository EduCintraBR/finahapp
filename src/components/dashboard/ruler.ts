import { addDays, compareDates, monthEnd, monthStart, parseISODate, type ISODate } from '@/domain/dates';

/** Marca sob o dia: conta atrasada, receita atrasada, conta a pagar ou valor a receber (uma por dia, nessa
 * prioridade). */
export type RulerMark = 'late' | 'lateReceive' | 'pay' | 'receive';

export type RulerDay = {
  date: ISODate;
  day: number;
  /** passado = cheio, hoje = amarelo, futuro = contorno */
  state: 'past' | 'today' | 'future';
  mark: RulerMark | null;
};

export type RulerCounts = {
  /** contas e faturas a pagar no prazo */
  pay: number;
  /** contas e faturas a pagar atrasadas (bate com a nota sob "A pagar") */
  late: number;
  /** receitas a receber com previsão vencida (separadas na legenda para não contradizer "A pagar") */
  lateReceive: number;
  /** receitas a receber no prazo */
  receive: number;
};

export type Ruler = {
  days: RulerDay[];
  /** atrasados de meses anteriores ainda sem baixa: quantidade */
  earlierLate: number;
  /** marcador antes do dia 1: conta atrasada vence receita atrasada (mesmo RANK dos dias) */
  earlierMark: 'late' | 'lateReceive' | null;
  counts: RulerCounts;
};

/** O que a régua precisa de um pendente: o vencimento e se é entrada. */
export type RulerItem = { dueDate: ISODate | null; income: boolean };

const RANK: Record<RulerMark, number> = { late: 4, lateReceive: 3, pay: 2, receive: 1 };

/**
 * Régua do mês da Início (D-UI-4): um quadrado por dia e uma marca por dia com pendência. Só apresentação, a partir
 * dos pendentes (`listPending`) e das faturas a pagar (`listInvoicesDue`) carregados pela tela: nenhuma conta de
 * dinheiro. Conta ou fatura vencida antes de hoje vira "atrasada" (quadrado); receita vencida usa marca própria
 * ("a receber atrasado", círculo), inclusive no marcador antes do dia 1. Em mês passado ou futuro não há "hoje".
 */
export function buildRuler(month: ISODate, today: ISODate, pending: RulerItem[]): Ruler {
  const first = monthStart(month);
  const last = monthEnd(month);
  const counts: RulerCounts = { late: 0, lateReceive: 0, pay: 0, receive: 0 };
  const marks = new Map<ISODate, RulerMark>();
  let earlierLate = 0;
  let earlierMark: 'late' | 'lateReceive' | null = null;

  for (const p of pending) {
    if (!p.dueDate) continue;
    const isLate = compareDates(p.dueDate, today) < 0;
    const mark: RulerMark = isLate ? (p.income ? 'lateReceive' : 'late') : p.income ? 'receive' : 'pay';
    counts[mark] += 1;
    if (compareDates(p.dueDate, first) < 0) {
      if (isLate) {
        earlierLate += 1;
        const m: 'late' | 'lateReceive' = p.income ? 'lateReceive' : 'late';
        if (!earlierMark || RANK[m] > RANK[earlierMark]) earlierMark = m;
      }
      continue;
    }
    if (compareDates(p.dueDate, last) > 0) continue;
    const prev = marks.get(p.dueDate);
    if (!prev || RANK[mark] > RANK[prev]) marks.set(p.dueDate, mark);
  }

  const days: RulerDay[] = [];
  for (let d = first; compareDates(d, last) <= 0; d = addDays(d, 1)) {
    const cmp = compareDates(d, today);
    days.push({
      date: d,
      day: parseISODate(d).day,
      state: cmp < 0 ? 'past' : cmp === 0 ? 'today' : 'future',
      mark: marks.get(d) ?? null,
    });
  }
  return { days, earlierLate, earlierMark, counts };
}
