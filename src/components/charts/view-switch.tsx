'use client';

import { useRef } from 'react';
import { cn } from '@/lib/utils';

export type ViewOption<T extends string> = {
  value: T;
  label: string;
  /** dica curta sob o total, ex.: "saiu da conta" */
  hint?: string;
  /** o total da visão, já formatado (normalmente um `<Amount>`) */
  amount: React.ReactNode;
  'data-testid'?: string;
};

/**
 * Seletor de visão em abas-número (DESIGN.md, painel "Gastos do mês"): os totais das opções ficam à vista; a escolhida
 * tem fio de 3px em tinta embaixo e total em peso 600; a outra, rótulo em tinta 2 e total em tinta, peso 400 (tinta 2
 * em valor quer dizer previsto). `radiogroup` com setas do teclado, alvo ≥ 72px, sem amarelo.
 */
export function ViewSwitch<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
}: {
  options: ViewOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** nome do grupo para leitor de tela, ex.: "Visão dos gastos" */
  label: string;
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (from: number, step: number) => {
    const next = (from + step + options.length) % options.length;
    onChange(options[next]!.value);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-slot="view-switch"
      className={cn('grid auto-cols-fr grid-flow-col gap-2', className)}
    >
      {options.map((o, i) => {
        const checked = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            data-testid={o['data-testid']}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                move(i, 1);
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(i, -1);
              }
            }}
            className={cn(
              'flex min-h-[72px] min-w-0 cursor-pointer flex-col items-start gap-0.5 border-b-[3px] px-1 pt-2 pb-2 text-left transition-[border-color,color] duration-120 ease-concreto focus-visible:outline-offset-[-2px]',
              checked ? 'border-foreground' : 'border-transparent hover:border-rule-strong',
            )}
          >
            <span className={cn('text-sm', checked ? 'text-foreground' : 'text-muted-foreground')}>
              {o.label}
            </span>
            <span
              className={cn(
                'text-figure-m tracking-[-0.01em] text-foreground [font-stretch:105%]',
                checked ? 'font-semibold' : 'font-normal',
              )}
            >
              {o.amount}
            </span>
            {o.hint && <span className="text-[0.8125rem] text-muted-foreground">{o.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}
