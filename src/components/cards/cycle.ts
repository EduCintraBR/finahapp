import type { InvoiceState } from '@/domain/card/invoices';
import { compareDates, diffDays, formatDateBR, type ISODate } from '@/domain/dates';

/** Marca na barra que o rótulo repete na legenda (o mesmo traço, para ler sem precisar alinhar texto e marca). */
export type CycleMarkKind = 'today' | 'closing' | null;

export type CycleLabel = {
  text: string;
  mark: CycleMarkKind;
  /** o que importa agora: "fecha" com a fatura aberta, "vence" depois de fechada */
  strong: boolean;
  late: boolean;
};

export type Cycle = {
  /** quanto do ciclo já passou (0–100) */
  filledPct: number;
  todayPct: number | null;
  closingPct: number | null;
  labels: CycleLabel[];
  aria: string;
};

const day = (d: ISODate) => formatDateBR(d).slice(0, 5);
const label = (text: string, mark: CycleMarkKind, strong = false, late = false): CycleLabel => ({
  text,
  mark,
  strong,
  late,
});

/**
 * Régua do ciclo da fatura (DIRECAO-REDESIGN, R3; protótipo `fatura.html`/`fatura-fechada.html`):
 * - aberta: do fechamento anterior (`previousClosingDate`) ao vencimento, com "hoje", "fecha" e "vence";
 *   fatura futura (o ciclo ainda não começou): "abre", "fecha" e "vence", sem "hoje";
 * - fechada (ou paga) até o vencimento: do fechamento ao vencimento, com "fechou", "hoje" e "vence";
 * - depois do vencimento: barra cheia, "fechou" e "venceu" (em vermelho se atrasada).
 * Os rótulos vêm em ordem de data, como as marcas na barra. Só apresentação: as datas vêm da fatura.
 */
export function buildCycle({
  state,
  previousClosingDate,
  closingDate,
  dueDate,
  today,
}: {
  state: InvoiceState;
  previousClosingDate: ISODate | null;
  closingDate: ISODate;
  dueDate: ISODate;
  today: ISODate;
}): Cycle {
  const pctFrom = (start: ISODate) => (d: ISODate) => {
    const span = diffDays(dueDate, start);
    if (span <= 0) return 100;
    return Math.min(100, Math.max(0, Math.round((diffDays(d, start) / span) * 100)));
  };
  let cycle: Omit<Cycle, 'aria'>;

  if (compareDates(today, closingDate) < 0) {
    const start = previousClosingDate;
    if (start && compareDates(today, start) < 0) {
      const pct = pctFrom(start);
      cycle = {
        filledPct: 0,
        todayPct: null,
        closingPct: pct(closingDate),
        labels: [
          label(`abre ${day(start)}`, null),
          label(`fecha ${day(closingDate)}`, 'closing', true),
          label(`vence ${day(dueDate)}`, null),
        ],
      };
    } else {
      const pct = pctFrom(start ?? today);
      cycle = {
        filledPct: pct(today),
        todayPct: pct(today),
        closingPct: pct(closingDate),
        labels: [
          label(`hoje ${day(today)}`, 'today'),
          label(`fecha ${day(closingDate)}`, 'closing', true),
          label(`vence ${day(dueDate)}`, null),
        ],
      };
    }
  } else if (compareDates(today, dueDate) <= 0) {
    const pct = pctFrom(closingDate);
    const paid = state === 'PAID';
    const dueToday = today === dueDate;
    cycle = {
      filledPct: pct(today),
      todayPct: pct(today),
      closingPct: 0,
      labels: [
        label(`fechou ${day(closingDate)}`, 'closing'),
        ...(dueToday ? [] : [label(`hoje ${day(today)}`, 'today')]),
        label(dueToday ? 'vence hoje' : `vence ${day(dueDate)}`, dueToday ? 'today' : null, !paid),
      ],
    };
  } else {
    const late = state === 'OVERDUE';
    cycle = {
      filledPct: 100,
      todayPct: null,
      closingPct: 0,
      labels: [
        label(`fechou ${day(closingDate)}`, 'closing'),
        label(`venceu ${day(dueDate)}`, null, late, late),
      ],
    };
  }

  return { ...cycle, aria: `Ciclo da fatura: ${cycle.labels.map((l) => l.text).join(', ')}` };
}
