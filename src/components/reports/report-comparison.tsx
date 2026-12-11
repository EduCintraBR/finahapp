'use client';

import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';
import type { Cents } from '@/domain/money';
import { cn } from '@/lib/utils';

/*
 * Comparações de Relatórios. Com os valores ocultos nenhuma diz a direção (seta, cor, "mais", "acima"), nem quando é
 * igual: senão o texto ao lado entregaria o que a máscara esconde.
 */

/** Variação contra o mês anterior. Gastar mais é ruim (cor de saída); gastar menos, bom (cor de entrada). */
export function Delta({ cents }: { cents: Cents }) {
  const { hidden } = useMoney();
  if (hidden) return <Amount cents={cents} />;
  if (cents === 0) return <span className="text-muted-foreground">igual</span>;
  const up = cents > 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn('inline-flex items-center gap-0.5', up ? 'text-expense' : 'text-income')}>
      <Icon className="size-3.5" aria-hidden />
      <span className="sr-only">{up ? 'mais' : 'menos'} </span>
      <Amount cents={Math.abs(cents)} />
    </span>
  );
}

/** Apoio do "vs mês anterior". O percentual vai aqui: ao lado do valor, era cortado em 375px. */
export function PreviousMonthHint({ cents, prevCents }: { cents: Cents; prevCents: Cents }) {
  const { hidden } = useMoney();
  if (hidden || prevCents <= 0 || cents === prevCents)
    return (
      <>
        <Amount cents={prevCents} /> no mês anterior
      </>
    );
  return (
    <>
      {Math.round((Math.abs(cents - prevCents) * 100) / prevCents)}% a {cents > prevCents ? 'mais' : 'menos'}{' '}
      que <Amount cents={prevCents} />
    </>
  );
}

export function AverageHint({ cents, averageCents }: { cents: Cents; averageCents: Cents }) {
  const { hidden } = useMoney();
  if (hidden) return null;
  return <>{cents > averageCents ? 'acima da' : cents < averageCents ? 'abaixo da' : 'igual à'} média</>;
}

/**
 * Valor de um número do resumo (EDU-53). A fonte é a menor entre a de sempre (20 px) e a que cabe na largura do cartão
 * (o `Figure` leva `@container`), com piso legível de 14 px: o valor sai inteiro, sem reticências. A conta usa o número
 * de caracteres do valor (0,52 a 0,54 em cada no Archivo semibold a 105% com números tabulares, medido pela UI e pela
 * UX; 0,55 dá folga e cabe até R$ 99.999.999,99 a 375 px), conta o sinal de menos e desconta a seta do `Delta` (`icon`:
 * 14 px + 2 px de vão; o `Delta` mostra o valor sem sinal). A 375 px os 20 px valem até ~R$ 9.999,99 (medido pelo QA);
 * acima disso a fonte diminui. Com `icon`, quando nem o piso cabe ao lado da seta (a 360 px, a partir de ~R$ 10 milhões),
 * a seta sobe para cima do valor (`flex-wrap`, EDU-65, decisão da UI) e o valor fica com a largura toda. Oculto, a
 * máscara fica no tamanho de sempre e sem `style`, para o tamanho não entregar que o valor é grande.
 */
export function FitFigure({
  cents,
  icon = false,
  children,
}: {
  cents: Cents;
  icon?: boolean;
  children: React.ReactNode;
}) {
  const { hidden } = useMoney();
  if (hidden) return <>{children}</>;
  const digits = String(Math.trunc(Math.abs(cents) / 100)).length;
  const sign = cents < 0 && !icon ? 1 : 0;
  const chars = sign + 6 + digits + Math.floor((digits - 1) / 3); // "-" + "R$ " + inteiros + pontos de milhar + ",00"
  const fontSize = `clamp(0.875rem, calc((100cqi - ${icon ? 16 : 0}px) / ${(chars * 0.55).toFixed(2)}), 1.25rem)`;
  return (
    <span className={icon ? '*:flex-wrap' : undefined} style={{ fontSize }}>
      {children}
    </span>
  );
}

/** Legenda das setas da lista por categoria; sem setas na tela, volta o texto geral. */
export function CategoryListHint({ previousMonth }: { previousMonth: string | null }) {
  const { hidden } = useMoney();
  return (
    <>
      {previousMonth && !hidden ? `Setas: diferença para ${previousMonth}.` : 'Onde foi o dinheiro no mês.'}
    </>
  );
}

/**
 * Parte de cada categoria no total do mês. Com os valores ocultos, uma categoria com total negativo (estorno maior que o
 * gasto) mostra 0%: o sinal diria que ela devolveu mais do que gastou.
 */
export function CategoryShare({ percent }: { percent: number }) {
  const { hidden } = useMoney();
  return <>{hidden ? Math.max(0, percent) : percent}%</>;
}

/** Marcador da categoria. Visível, fica cinza sem gasto no mês; oculto, tem sempre a cor da fatia, que não depende do valor. */
export function CategoryDot({ color, spent }: { color: string; spent: boolean }) {
  const { hidden } = useMoney();
  return (
    <span
      className="size-2.5 shrink-0 rounded-[2px]"
      style={{ background: spent || hidden ? color : 'var(--muted-foreground)' }}
      aria-hidden
      data-testid="category-dot"
    />
  );
}
