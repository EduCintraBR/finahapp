'use client';

import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useMoney } from '@/components/money/hide-values';
import { Input } from '@/components/ui/input';
import { formatDecimalBR, maskMoneyInput, type Cents } from '@/domain/money';
import { MASK_DIGITS } from '@/lib/hide-values';
import { cn } from '@/lib/utils';

const noopSubscribe = () => () => {};

/**
 * Valor em reais com máscara de centavos primeiro (digitar 1234 mostra "12,34"), como nos apps de banco: não precisa
 * digitar a vírgula. O texto mascarado ("1.234,56") é o que vai no formulário; a conversão para centavos é feita no
 * servidor (parseBRL), nunca com float no navegador. Valor salvo ou sugerido: `defaultCents` (`defaultValue`, em texto,
 * vence).
 *
 * Com os valores ocultos, o campo preenchido e sem uso dá lugar a um botão com cara de campo. O `<input>` continua no
 * formulário, só sem aparecer: é ele que guarda e envia o valor, e a máscara nunca é enviada. Clique, toque, Enter ou
 * Espaço mostram o valor; foco (Tab, abertura de painel) e dígito não. Sair do campo ou usar o olho oculta de novo.
 *
 * `data-hydrated="true"` só aparece depois que o React assume o campo no navegador. Antes disso a máscara não roda, e o
 * campo fica somente leitura. Os testes E2E esperam por ele antes de preencher o formulário.
 */
export function MoneyInput({
  className,
  prefixClassName,
  id,
  value,
  defaultValue,
  defaultCents,
  onChange,
  onFocus,
  onBlur,
  ...props
}: Omit<React.ComponentProps<'input'>, 'type'> & { prefixClassName?: string; defaultCents?: Cents }) {
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const { hidden } = useMoney();
  const box = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const initial = defaultValue ?? (defaultCents === undefined ? undefined : formatDecimalBR(defaultCents));

  /** o que a pessoa digitou no campo não controlado; `null` = ainda vale o inicial */
  const [typed, setTyped] = useState<string | null>(null);
  useLayoutEffect(() => {
    // o que foi digitado antes de o React assumir não passou pela máscara ("9990" seria lido como R$ 9.990,00)
    const input = box.current?.querySelector('input');
    if (input && input.value !== input.defaultValue) input.value = input.defaultValue;
  }, []);

  /** a pessoa está no campo: o valor aparece mesmo com os valores ocultos */
  const [active, setActive] = useState(false);
  const [wasHidden, setWasHidden] = useState(hidden);
  if (wasHidden !== hidden) {
    setWasHidden(hidden);
    if (hidden) setActive(false); // ocultar vale também para o campo em uso
  }
  const filled = String(value ?? typed ?? initial ?? '') !== '';
  const masked = hidden && filled && !active;

  const reveal = () => {
    // síncrono, dentro do toque: o iPhone só abre o teclado se o foco vier no mesmo gesto
    flushSync(() => setActive(true));
    const input = box.current?.querySelector('input');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  };

  return (
    <div ref={box} className="relative">
      <span
        aria-hidden={masked || undefined}
        className={cn(
          'pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground',
          prefixClassName,
        )}
      >
        R$
      </span>
      {masked && (
        <>
          <button
            type="button"
            id={id}
            disabled={props.disabled}
            aria-label={props['aria-label']}
            aria-labelledby={props['aria-labelledby']}
            aria-describedby={[helpId, props['aria-describedby']].filter(Boolean).join(' ')}
            data-slot="money-masked"
            data-hydrated={hydrated ? 'true' : undefined}
            onClick={reveal}
            className={cn(
              'block h-11 w-full min-w-0 cursor-text rounded-md border border-input bg-transparent px-3 py-1 pl-9 text-left text-base tabular-nums outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 dark:bg-card pointer-fine:text-sm',
              className,
              'text-foreground',
            )}
          >
            <span aria-hidden>{MASK_DIGITS}</span>
          </button>
          <span id={helpId} hidden>
            valor oculto, ative para mostrar e editar
          </span>
        </>
      )}
      <Input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="0,00"
        {...props}
        // o React volta o formulário ao `defaultValue` depois de uma action, também quando o servidor recusa: com o digitado
        // aqui, reenviar manda o que a pessoa escreveu, e não o valor antigo escondido pela máscara
        {...(value === undefined ? { defaultValue: typed ?? initial } : { value })}
        id={masked ? undefined : id}
        // sem o React a máscara não roda e um <form action> já envia: "9990" iria como R$ 9.990,00. Até assumir, não aceita
        // digitação; o envio leva o valor inicial (o salvo, já com vírgula) ou vazio, que o servidor recusa quando é obrigatório
        readOnly={!hydrated || props.readOnly}
        className={cn('pl-9 text-base tabular-nums', className, masked && 'hidden')}
        data-hydrated={hydrated ? 'true' : undefined}
        onFocus={(e) => {
          setActive(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setActive(false);
          onBlur?.(e);
        }}
        onChange={(e) => {
          e.target.value = maskMoneyInput(e.target.value);
          setActive(true);
          setTyped(e.target.value);
          onChange?.(e);
        }}
      />
    </div>
  );
}
