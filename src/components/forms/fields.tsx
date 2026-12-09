'use client';

import { useMoney } from '@/components/money/hide-values';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

/**
 * Campo com rótulo; `error` (em vermelho) substitui a dica. Com os valores ocultos, a dica e o erro saem com a máscara no
 * lugar do valor, só ao exibir: o texto recebido não muda. O vermelho do erro fica: diz que falhou, não quanto.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  className,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string | null;
  className?: string;
  children: React.ReactNode;
}) {
  const { text } = useMoney();
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {text(error)}
        </p>
      ) : (
        hint && <p className="text-xs text-muted-foreground">{text(hint)}</p>
      )}
    </div>
  );
}

export { MoneyInput } from './money-input';

/** Select nativo (no celular abre o seletor do sistema, que é mais rápido). */
export function NativeSelect({ className, ...props }: React.ComponentProps<'select'>) {
  return (
    <select
      className={cn(
        'h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base outline-none',
        'focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring dark:bg-card pointer-fine:text-sm',
        className,
      )}
      {...props}
    />
  );
}

/** Erro do formulário. Com os valores ocultos, vale a mesma regra do `Field`. */
export function FormError({ message }: { message?: string | null }) {
  const { text } = useMoney();
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {text(message)}
    </p>
  );
}
