'use client';

import { Eye, EyeOff } from 'lucide-react';
import { createContext, use, useMemo, useState, useSyncExternalStore } from 'react';
import { compactBRL } from '@/components/charts/compact';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toaster';
import { formatBRL, type Cents } from '@/domain/money';
import {
  hideValuesSnapshot,
  MASK,
  MASK_DIGITS,
  maskMoneyText,
  setHideValues,
  subscribeHideValues,
} from '@/lib/hide-values';
import { cn } from '@/lib/utils';

const HideValuesContext = createContext(false);

/**
 * Guarda se os valores estão ocultos, para o app inteiro. `initialHidden` é o cookie lido no servidor: o primeiro HTML já
 * sai mascarado. Depois disso vale o aparelho, sem rede. A troca é dita ao leitor de tela, também quando vem de outra aba.
 */
export function HideValuesProvider({
  initialHidden,
  children,
}: {
  initialHidden: boolean;
  children: React.ReactNode;
}) {
  const hidden = useSyncExternalStore(subscribeHideValues, hideValuesSnapshot, () => initialHidden);
  // a região começa vazia: abrir uma tela não é uma troca
  const [announced, setAnnounced] = useState({ hidden, text: '' });
  if (announced.hidden !== hidden)
    setAnnounced({ hidden, text: hidden ? 'Valores ocultos.' : 'Valores visíveis.' });
  return (
    <HideValuesContext value={hidden}>
      {children}
      <span aria-live="polite" className="sr-only" data-testid="hide-values-status">
        {announced.text}
      </span>
    </HideValuesContext>
  );
}

/**
 * Como escrever dinheiro em texto (o número na tela é do `<Amount>`): `brl` no lugar de `formatBRL`, `compact` no lugar de
 * `compactBRL` e `text` para uma frase pronta que pode trazer valores. Fora do provider, os valores ficam visíveis.
 */
export function useMoney() {
  const hidden = use(HideValuesContext);
  return useMemo(
    () => ({
      hidden,
      brl: (cents: Cents) => (hidden ? MASK : formatBRL(cents)),
      compact: (cents: Cents) => (hidden ? MASK_DIGITS : compactBRL(cents)),
      text: (str: string) => (hidden ? maskMoneyText(str) : str),
    }),
    [hidden],
  );
}

/** Liga ou desliga o olho. Se o navegador não guardar a escolha de ocultar, avisa que ela vale só até recarregar. */
export function changeHideValues(hide: boolean) {
  if (!setHideValues(hide) && hide)
    toast('Valores ocultos só até recarregar. Este navegador não guardou a escolha.');
}

/**
 * O olho. O ícone mostra o estado e o rótulo diz a ação. No cabeçalho, o atalho `V` clica aqui pelo `data-shortcut`; dentro
 * de uma janela (`inDialog`) os atalhos estão desligados, então o botão não anuncia nenhum.
 */
export function HideValuesToggle({
  inDialog = false,
  className,
}: {
  inDialog?: boolean;
  className?: string;
}) {
  const { hidden } = useMoney();
  const label = hidden ? 'Mostrar valores' : 'Ocultar valores';
  const Icon = hidden ? EyeOff : Eye;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-keyshortcuts={inDialog ? undefined : 'V'}
      title={inDialog ? label : `${label} (V)`}
      data-shortcut={inDialog ? undefined : 'hide-values'}
      className={cn(
        'border border-transparent text-foreground',
        hidden && 'border-rule-strong bg-card',
        className,
      )}
      onClick={() => changeHideValues(!hidden)}
    >
      <Icon className="size-5" aria-hidden />
    </Button>
  );
}
