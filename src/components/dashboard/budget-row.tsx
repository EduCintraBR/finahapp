'use client';

import Link from 'next/link';
import { LEVEL_LABEL } from '@/components/budgets/budget-bar';
import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';
import { Meter } from '@/components/ui/meter';
import { Tag } from '@/components/ui/tag';
import type { BudgetLine } from '@/db/queries/budgets';
import { cn } from '@/lib/utils';

/**
 * Um orçamento na Início (D79): nome, a situação em `Tag` quando foge do normal ("Perto do limite" sem amarelo; o
 * "Passou" em vermelho, como a barra), o gasto e o limite com centavos, quanto falta ou passou e o `Meter` quadrado.
 * Com os valores ocultos ficam a situação, a barra e, para leitor de tela, a porcentagem.
 */
export function BudgetRow({ line, href }: { line: BudgetLine; href: string }) {
  const { hidden, brl } = useMoney();
  const over = line.level === 'over';
  return (
    <li>
      <Link
        href={href}
        className="flex flex-col gap-2 px-4 py-3 transition-[background-color] duration-120 ease-concreto hover:bg-accent focus-visible:outline-offset-[-2px]"
      >
        <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-[550]">{line.name}</span>
            {line.level !== 'ok' && <Tag tone={over ? 'late' : 'neutral'}>{LEVEL_LABEL[line.level]}</Tag>}
          </span>
          <span className="text-meta text-muted-foreground">
            <Amount cents={line.spentCents} className="text-foreground" /> de{' '}
            <Amount cents={line.limitCents} />,{' '}
            {over ? (
              <span className={cn('font-medium', !hidden && 'text-destructive')}>
                passou <Amount cents={-line.remainingCents} />
              </span>
            ) : (
              <>
                falta <Amount cents={line.remainingCents} className="text-foreground" />
              </>
            )}
          </span>
        </span>
        <Meter
          value={line.spentCents}
          max={line.limitCents}
          over={over}
          label={`${hidden ? '' : `${brl(line.spentCents)} de ${brl(line.limitCents)}, `}${line.percent}%`}
        />
      </Link>
    </li>
  );
}
