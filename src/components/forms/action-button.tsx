'use client';

import { useActionState, useState } from 'react';
import { HideValuesToggle } from '@/components/money/hide-values';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import type { ActionResult } from '@/lib/action-result';
import { useActionDone } from '@/components/ui/sheet-action';
import { cn } from '@/lib/utils';
import { FormError } from './fields';

type Action = (prev: ActionResult<null> | null, fd: FormData) => Promise<ActionResult<null>>;

/**
 * Botão que dispara uma Server Action com campos ocultos. Com `confirm`, pede confirmação
 * num diálogo antes (ações destrutivas: excluir, estornar, encerrar).
 */
export function ActionButton({
  action,
  fields,
  label,
  pendingLabel,
  variant = 'outline',
  confirm,
  icon,
  showLabel = false,
}: {
  action: Action;
  fields: Record<string, string | number>;
  label: string;
  pendingLabel?: string;
  variant?: 'outline' | 'destructive' | 'default' | 'secondary';
  confirm?: {
    title: string;
    description: React.ReactNode;
    confirmLabel: string;
    /** a descrição mostra dinheiro: põe o olho na janela, porque ela cobre o do cabeçalho */
    money?: boolean;
  };
  /** com confirmação: o gatilho vira um botão só de ícone (ex.: lixeira numa linha); o rótulo é o nome acessível */
  icon?: React.ReactNode;
  /** com `icon`: mostra o rótulo ao lado do ícone (ex.: "Desfazer" numa linha, UX-12), com alvo de 44px */
  showLabel?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(
    async (prev: ActionResult<null> | null, fd: FormData) => {
      const r = await action(prev, fd);
      if (r.ok) setOpen(false);
      return r;
    },
    null,
  );
  // dentro de um painel (ex.: menu "⋯"), fecha o painel também quando a ação dá certo
  useActionDone(state);

  const form = (submitLabel: string, submitVariant: typeof variant) => (
    <form action={formAction} className="contents">
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <Button type="submit" variant={submitVariant} disabled={pending} className="w-full sm:w-auto">
        {pending ? (pendingLabel ?? 'Aguarde…') : submitLabel}
      </Button>
    </form>
  );

  const error = <FormError message={state && !state.ok ? state.error : null} />;

  if (!confirm) {
    return (
      <div className="space-y-2">
        {form(label, variant)}
        {error}
      </div>
    );
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      {/* o vermelho cheio fica só no botão de dentro da confirmação; fora dela, contorno com texto vermelho */}
      <AlertDialogTrigger asChild>
        {icon && showLabel ? (
          <Button
            variant="ghost"
            className={cn(
              'h-11 px-3 text-muted-foreground hover:text-foreground focus-visible:text-foreground',
              variant === 'destructive' && 'text-destructive hover:bg-destructive/10 hover:text-destructive',
            )}
          >
            {icon}
            {label}
          </Button>
        ) : icon ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            className={cn(
              // numa lista a lixeira se repete em toda linha: em tinta 2, e o vermelho só ao apontar ou focar
              variant === 'destructive' &&
                'text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive',
            )}
          >
            {icon}
          </Button>
        ) : (
          <Button
            variant={variant === 'destructive' ? 'outline' : variant}
            className={cn(
              'w-full sm:w-auto',
              variant === 'destructive' &&
                'border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive',
            )}
          >
            {label}
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
          <AlertDialogDescription>{confirm.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error}
        <AlertDialogFooter>
          <AlertDialogCancel>Voltar</AlertDialogCancel>
          {form(confirm.confirmLabel, variant === 'destructive' ? 'destructive' : 'default')}
        </AlertDialogFooter>
        {confirm.money && <HideValuesToggle inDialog className="absolute top-2 right-2" />}
      </AlertDialogContent>
    </AlertDialog>
  );
}
