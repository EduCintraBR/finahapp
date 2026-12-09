'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { BarList, type BarListItem } from '@/components/charts/bar-list';
import { ColumnChart, type ColumnBar } from '@/components/charts/column-chart';
import { ViewSwitch } from '@/components/charts/view-switch';
import { openNewEntry } from '@/components/layout/new-entry-sheet';
import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';
import { Button } from '@/components/ui/button';

export type SpendView = {
  totalCents: number;
  /** as 5 maiores categorias + "Outras", na ordem do ranking (`buildSlices`) */
  items: BarListItem[];
  /** relatório do mês nesta visão */
  reportHref: string;
};

type ViewKey = 'mensal' | 'bruto';

const VIEW: Record<ViewKey, { label: string; hint: string; empty: string }> = {
  mensal: { label: 'Mensal', hint: 'saiu da conta', empty: 'Nada saiu da conta' },
  bruto: { label: 'Bruto', hint: 'comprado no mês', empty: 'Nada comprado' },
};

/**
 * Painel "Gastos do mês" da Início (DESIGN.md §6, painel "Gastos do mês"): as duas visões (Mensal, padrão, e Bruto) à
 * vista no `ViewSwitch`, as maiores categorias da visão escolhida no `BarList` e as saídas dos últimos 6 meses no
 * `ColumnChart`. Tudo vem pronto do servidor (as duas listas): a troca de visão é só no cliente, sem chamada nova.
 * Quando o painel passa de 36rem (container query), lista e colunas ficam lado a lado.
 */
export function SpendPanel({
  monthly,
  gross,
  bars,
  averageCents,
  savingsCents,
  monthName,
}: {
  monthly: SpendView;
  gross: SpendView;
  bars: ColumnBar[];
  averageCents?: number;
  savingsCents: number;
  /** "dezembro" (para o estado vazio) */
  monthName: string;
}) {
  const [view, setView] = useState<ViewKey>('mensal');
  const { hidden, brl } = useMoney();
  const [said, setSaid] = useState({ hidden, text: '' });
  const titleId = useId();
  const views: Record<ViewKey, SpendView> = { mensal: monthly, bruto: gross };
  const shown = views[view];
  const maxCents = Math.max(0, ...shown.items.map((i) => i.cents));

  const change = (next: ViewKey) => {
    setView(next);
    const top = views[next].items[0];
    // resumo para leitor de tela: a troca de visão muda a lista inteira
    const value = (cents: number, before: string) => (hidden ? '' : `${before}${brl(cents)}`);
    setSaid({
      hidden,
      text:
        `${VIEW[next].label}${value(views[next].totalCents, ': ')}.` +
        (top ? ` Maior categoria: ${top.label}${value(top.cents, ', ')}.` : ''),
    });
  };

  const empty = monthly.items.length === 0 && gross.items.length === 0;

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3">
      {/* mesma caixa de título das outras seções (HomeSection): os painéis lado a lado começam alinhados */}
      <div className="flex min-h-11 items-center">
        <h2 id={titleId} className="text-[1.1875rem] font-semibold tracking-[-0.01em]">
          Gastos do mês
        </h2>
      </div>
      {empty ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">Nenhum gasto lançado em {monthName}.</p>
          <Button variant="outline" onClick={(e) => openNewEntry(e.currentTarget)}>
            <Plus aria-hidden /> Lançar despesa
          </Button>
        </div>
      ) : (
        <div className="@container overflow-hidden rounded-lg border bg-card">
          <ViewSwitch
            label="Visão dos gastos"
            value={view}
            onChange={change}
            className="gap-0 border-b px-3"
            options={(['mensal', 'bruto'] as const).map((key) => ({
              value: key,
              label: VIEW[key].label,
              hint: VIEW[key].hint,
              amount: <Amount cents={views[key].totalCents} />,
              'data-testid': key === 'mensal' ? 'spend-monthly' : 'spend-gross',
            }))}
          />
          {savingsCents > 0 && (
            <p className="border-b px-4 py-2 text-meta text-muted-foreground">
              Economia com antecipação: <Amount cents={savingsCents} direction="in" className="font-medium" />
            </p>
          )}
          <div className="grid divide-y @xl:grid-cols-2 @xl:divide-x @xl:divide-y-0">
            <div className="min-w-0 px-4 py-2">
              {shown.items.length > 0 ? (
                <BarList items={shown.items} maxCents={maxCents} label="Gastos por categoria" />
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {VIEW[view].empty} em {monthName}.
                </p>
              )}
              <p aria-live="polite" className="sr-only">
                {/* o resumo dito com os valores à vista sai da tela quando eles são ocultos */}
                {said.hidden === hidden && said.text}
              </p>
            </div>
            <ColumnChart
              bars={bars}
              averageCents={averageCents}
              caption="Saídas por mês"
              className="min-w-0 px-4 py-4"
            />
          </div>
          <Link
            href={shown.reportHref}
            className="flex min-h-12 items-center justify-center border-t px-4 text-sm font-semibold transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
          >
            Ver relatório do mês
          </Link>
        </div>
      )}
    </section>
  );
}
