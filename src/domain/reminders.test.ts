import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from './dates';
import { reminderGroups, reminderItemDue, reminderWindowEnd, type ReminderItem } from './reminders';

const TODAY = '2026-12-10';

let seq = 0;
const bill = (name: string, dueDate: string, cents = 10_000): ReminderItem => ({
  id: `b${++seq}`,
  kind: 'bill',
  name,
  dueDate,
  cents,
});
const invoice = (card: string, dueDate: string, cents = 50_000): ReminderItem => ({
  id: `i${++seq}`,
  kind: 'invoice',
  name: `Fatura ${card}`,
  dueDate,
  cents,
});

const view = (items: ReminderItem[], today = TODAY) =>
  reminderGroups(items, today).map((g) => ({ key: g.key, title: g.title, tag: g.tag, total: g.totalCents }));

describe('reminderGroups: o aviso da Início (EDU-61)', () => {
  it('nada a avisar: nenhuma linha', () => {
    expect(reminderGroups([], TODAY)).toEqual([]);
    // conta que ainda vai vencer e fatura que vence daqui a 4 dias não avisam
    expect(reminderGroups([bill('Luz', '2026-12-11'), invoice('Nubank', '2026-12-14')], TODAY)).toEqual([]);
  });

  it('1 conta que vence hoje: o nome, "Vence hoje" e o valor', () => {
    expect(view([bill('Internet', TODAY, 12_990)])).toEqual([
      { key: 'today', title: 'Internet', tag: 'Vence hoje', total: 12_990 },
    ]);
  });

  it('1 atrasada: "Atrasada desde dd/mm"; fatura atrasada também entra', () => {
    expect(view([bill('Internet', '2026-12-05')])).toEqual([
      { key: 'late', title: 'Internet', tag: 'Atrasada desde 05/12', total: 10_000 },
    ]);
    expect(view([invoice('Nubank', '2026-11-28', 7_000)])).toEqual([
      { key: 'late', title: 'Fatura Nubank', tag: 'Atrasada desde 28/11', total: 7_000 },
    ]);
  });

  it('faturas em breve: com 3 dias aparece, com 4 não; amanhã diz "Vence amanhã"', () => {
    expect(view([invoice('Nubank', '2026-12-13')])).toEqual([
      { key: 'soon', title: 'Fatura Nubank', tag: 'Vence 13/12', total: 50_000 },
    ]);
    expect(view([invoice('Nubank', '2026-12-14')])).toEqual([]);
    expect(view([invoice('Nubank', '2026-12-11')])[0]!.tag).toBe('Vence amanhã');
    expect(reminderWindowEnd(TODAY)).toBe('2026-12-13');
  });

  it('vários: contagem, soma, "Atrasadas"/"Vencem hoje"/"Vencem até", na ordem atrasadas, hoje, em breve', () => {
    const items = [
      invoice('Inter', '2026-12-12', 30_000),
      bill('Água', TODAY, 8_000),
      invoice('Nubank', '2026-11-28', 7_000),
      bill('Internet', '2026-12-05', 12_000),
      bill('Luz', TODAY, 15_000),
      invoice('Bradesco', '2026-12-13', 20_000),
      bill('Escola', '2026-12-02', 90_000),
    ];
    expect(view(items)).toEqual([
      { key: 'late', title: '2 contas e 1 fatura', tag: 'Atrasadas', total: 109_000 },
      { key: 'today', title: '2 contas', tag: 'Vencem hoje', total: 23_000 },
      { key: 'soon', title: '2 faturas', tag: 'Vencem até 13/12', total: 50_000 },
    ]);
    const [late, today] = reminderGroups(items, TODAY);
    // vencimento mais antigo primeiro; no mesmo dia, pelo nome
    expect(late!.items.map((i) => i.name)).toEqual(['Fatura Nubank', 'Escola', 'Internet']);
    expect(today!.items.map((i) => i.name)).toEqual(['Água', 'Luz']);
  });

  it('fatura que vence hoje fica só em "vence hoje" (cada item numa linha só)', () => {
    expect(view([invoice('Nubank', TODAY), bill('Luz', TODAY)])).toEqual([
      { key: 'today', title: '1 conta e 1 fatura', tag: 'Vencem hoje', total: 60_000 },
    ]);
  });

  it('fatura quitada (nada a pagar) não entra; paga em parte entra com o que falta', () => {
    expect(view([invoice('Nubank', TODAY, 0)])).toEqual([]);
    expect(view([invoice('Nubank', TODAY, 3_500)])).toEqual([
      { key: 'today', title: 'Fatura Nubank', tag: 'Vence hoje', total: 3_500 },
    ]);
  });

  it('virada de mês: hoje 30/11, fatura de 03/12 entra e a de 04/12 não', () => {
    const today = '2026-11-30';
    expect(view([invoice('Nubank', '2026-12-03'), invoice('Inter', '2026-12-04')], today)).toEqual([
      { key: 'soon', title: 'Fatura Nubank', tag: 'Vence 03/12', total: 50_000 },
    ]);
    expect(view([invoice('Nubank', '2026-12-01')], today)[0]!.tag).toBe('Vence amanhã');
  });

  it('virada de ano: hoje 30/12, fatura de 02/01 entra e a de 03/01; atrasada de dezembro também', () => {
    const today = '2026-12-30';
    expect(
      view(
        [invoice('Nubank', '2027-01-02'), invoice('Inter', '2027-01-03'), bill('Luz', '2026-12-28')],
        today,
      ),
    ).toEqual([
      { key: 'late', title: 'Luz', tag: 'Atrasada desde 28/12', total: 10_000 },
      { key: 'soon', title: 'Fatura Nubank', tag: 'Vence 02/01', total: 50_000 },
    ]);
    expect(reminderWindowEnd(today)).toBe('2027-01-02');
    // 31/12 → 01/01 é "amanhã"
    expect(view([invoice('Nubank', '2027-01-01')], '2026-12-31')[0]!.tag).toBe('Vence amanhã');
  });

  it('a soma de cada linha é a soma exata dos seus itens, e nenhum item com valor some ou repete', () => {
    const item = fc.record({
      kind: fc.constantFrom<'bill' | 'invoice'>('bill', 'invoice'),
      offset: fc.integer({ min: -60, max: 10 }),
      cents: fc.integer({ min: 0, max: 10_000_000 }),
    });
    fc.assert(
      fc.property(fc.array(item, { maxLength: 30 }), (raw) => {
        const items: ReminderItem[] = raw.map((r, i) => ({
          id: `x${i}`,
          kind: r.kind,
          name: `Item ${i}`,
          dueDate: addDays(TODAY, r.offset),
          cents: r.cents,
        }));
        const groups = reminderGroups(items, TODAY);
        for (const g of groups) expect(g.totalCents).toBe(g.items.reduce((s, i) => s + i.cents, 0));
        const shown = groups.flatMap((g) => g.items.map((i) => i.id)).sort();
        const expected = items
          .filter(
            (i) =>
              i.cents > 0 && (i.dueDate <= TODAY || (i.kind === 'invoice' && i.dueDate <= addDays(TODAY, 3))),
          )
          .map((i) => i.id)
          .sort();
        expect(shown).toEqual(expected);
      }),
    );
  });
});

describe('reminderItemDue', () => {
  it('"venceu" no passado, "vence" hoje e depois', () => {
    expect(reminderItemDue(bill('Luz', '2026-12-05'), TODAY)).toBe('venceu 05/12');
    expect(reminderItemDue(bill('Luz', TODAY), TODAY)).toBe('vence 10/12');
    expect(reminderItemDue(invoice('Nubank', '2026-12-13'), TODAY)).toBe('vence 13/12');
  });
});
