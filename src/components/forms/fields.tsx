'use client';

import { useMoney } from '@/components/money/hide-values';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

type FieldAria = Pick<React.ComponentProps<'input'>, 'aria-invalid' | 'aria-describedby'>;

/**
 * Campo com rótulo; `error` (em vermelho) substitui a dica. Com os valores ocultos, a dica e o erro saem com a máscara no
 * lugar do valor, só ao exibir: o texto recebido não muda. O vermelho do erro fica: diz que falhou, não quanto.
 * `children` como função recebe os `aria-*` que ligam o erro ou a dica ao campo: `{(aria) => <Input id="x" {...aria} />}`.
 * `quietError`: o mesmo erro já sai num `FormError`; aqui fica sem `role="alert"`, para não ser lido duas vezes.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  quietError = false,
  className,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string | null;
  quietError?: boolean;
  className?: string;
  children: React.ReactNode | ((aria: FieldAria) => React.ReactNode);
}) {
  const { text } = useMoney();
  const linked = typeof children === 'function';
  const messageId = linked && (error || hint) ? `${htmlFor}-message` : undefined;
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {linked
        ? children({ 'aria-invalid': error ? true : undefined, 'aria-describedby': messageId })
        : children}
      {error ? (
        <p
          id={messageId}
          role={quietError ? undefined : 'alert'}
          className="text-xs font-medium text-destructive"
        >
          {text(error)}
        </p>
      ) : (
        hint && (
          <p id={messageId} className="text-xs text-muted-foreground">
            {text(hint)}
          </p>
        )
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

/** O teclado numérico do celular não tem a tecla de menos: a caixa `negative` troca o sinal no servidor (EDU-106). */
export function NegativeBalance({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    <label className={cn('flex min-h-11 cursor-pointer items-center gap-3 text-sm', className)}>
      <input
        type="checkbox"
        name="negative"
        className="size-5 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2"
        {...props}
      />
      O saldo está negativo
    </label>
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
