'use client';

import { createContext, useCallback, useContext, useEffect, useEffectEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/toaster';
import { cn } from '@/lib/utils';

const CloseSheet = createContext<(() => void) | null>(null);

/**
 * Para formulários dentro de um SheetAction: quando a Server Action dá certo, fecha o painel e mostra o aviso.
 * Fora de um painel, só mostra o aviso.
 */
export function useActionDone(state: { ok: boolean } | null, message?: string) {
  const close = useContext(CloseSheet);
  // só a resposta nova conta: a mensagem pode mudar sozinha (o valor vira máscara ao ocultar) e não é outro aviso
  const done = useEffectEvent(() => {
    close?.();
    if (message) toast(message);
  });
  useEffect(() => {
    if (state?.ok) done();
  }, [state]);
}

/**
 * Ação secundária de uma tela (Antecipar, Estorno, Editar, Datas da fatura…): um botão que abre o formulário num
 * painel inferior, no lugar dos blocos `<details>` com triângulo. O painel fecha sozinho quando a ação dá certo.
 */
export function SheetAction({
  label,
  title,
  description,
  variant = 'outline',
  icon,
  iconOnly = false,
  triggerContent,
  className,
  money,
  children,
}: {
  label: string;
  /** conteúdo do botão no lugar do rótulo (ex.: "Filtros(2)"); o rótulo continua sendo o título do painel */
  triggerContent?: React.ReactNode;
  /** só o ícone no botão (ex.: "⋯"); o rótulo vira o nome acessível */
  iconOnly?: boolean;
  title?: string;
  description?: React.ReactNode;
  variant?: 'outline' | 'default' | 'secondary' | 'ghost';
  icon?: React.ReactNode;
  className?: string;
  /** o painel mostra ou pede dinheiro: leva o olho ao lado do X */
  money?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {iconOnly ? (
          <Button variant={variant} size="icon" aria-label={label} className={className}>
            {icon}
          </Button>
        ) : (
          <Button variant={variant} className={cn('w-full sm:w-auto', className)}>
            {icon}
            {triggerContent ?? label}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent money={money}>
        <DialogHeader>
          <DialogTitle>{title ?? label}</DialogTitle>
          <DialogDescription className={description ? undefined : 'sr-only'}>
            {description ?? title ?? label}
          </DialogDescription>
        </DialogHeader>
        <CloseSheet.Provider value={close}>{children}</CloseSheet.Provider>
      </DialogContent>
    </Dialog>
  );
}
