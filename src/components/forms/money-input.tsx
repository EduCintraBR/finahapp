'use client';

import { useSyncExternalStore } from 'react';
import { Input } from '@/components/ui/input';
import { maskMoneyInput } from '@/domain/money';
import { cn } from '@/lib/utils';

const noopSubscribe = () => () => {};

/**
 * Valor em reais com máscara de centavos primeiro (digitar 1234 mostra "12,34"), como nos apps de banco: não precisa
 * digitar a vírgula. O texto mascarado ("1.234,56") é o que vai no formulário; a conversão para centavos é feita no
 * servidor (parseBRL), nunca com float no navegador.
 *
 * `data-hydrated="true"` só aparece depois que o React assume o campo no navegador (antes disso a máscara não roda
 * e o que for digitado pode se perder). Os testes E2E esperam por ele antes de preencher o formulário.
 */
export function MoneyInput({
  className,
  prefixClassName,
  onChange,
  ...props
}: Omit<React.ComponentProps<'input'>, 'type'> & { prefixClassName?: string }) {
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  return (
    <div className="relative">
      <span
        className={cn(
          'pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground',
          prefixClassName,
        )}
      >
        R$
      </span>
      <Input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="0,00"
        className={cn('pl-9 text-base tabular-nums', className)}
        {...props}
        data-hydrated={hydrated ? 'true' : undefined}
        onChange={(e) => {
          e.target.value = maskMoneyInput(e.target.value);
          onChange?.(e);
        }}
      />
    </div>
  );
}
