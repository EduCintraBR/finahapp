'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { XIcon } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';

import { HideValuesToggle } from '@/components/money/hide-values';
import { Button } from '@/components/ui/button';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-black/50 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  money = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  /** a janela mostra ou pede dinheiro: põe o olho ao lado do X, porque ela cobre o do cabeçalho */
  money?: boolean;
}) {
  // iPhone: o teclado não encolhe a página; o painel sobe junto para o botão de confirmar não ficar coberto
  const kb = useKeyboardInset();
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          // celular: painel que sobe de baixo (alcançável com o polegar, acima do indicador do iPhone)
          'fixed inset-x-0 bottom-(--kb) z-50 grid max-h-[calc(90dvh-var(--kb))] w-full gap-4 overflow-y-auto rounded-t-lg border-t bg-background p-6 pt-8 pb-[calc(1.5rem+env(safe-area-inset-bottom))] shadow-overlay duration-200 outline-none data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom',
          // tablet e desktop com altura de sobra (UX-10, 768×600): janela no centro
          'dialog-wide:inset-x-auto dialog-wide:top-[50%] dialog-wide:bottom-auto dialog-wide:left-[50%] dialog-wide:max-w-lg dialog-wide:translate-x-[-50%] dialog-wide:translate-y-[-50%] dialog-wide:rounded-lg dialog-wide:border dialog-wide:pt-6 dialog-wide:pb-6 dialog-wide:data-[state=closed]:fade-out-0 dialog-wide:data-[state=closed]:slide-out-to-bottom-2 dialog-wide:data-[state=open]:fade-in-0 dialog-wide:data-[state=open]:slide-in-from-bottom-2',
          // o título não passa por baixo do olho e do X
          money && '**:data-[slot=dialog-header]:text-left **:data-[slot=dialog-title]:pr-20',
          className,
        )}
        {...props}
        style={{ '--kb': `${kb}px`, ...props.style } as React.CSSProperties}
      >
        <div
          aria-hidden
          className="absolute top-2.5 left-1/2 h-1 w-10 -translate-x-1/2 rounded-full bg-muted dialog-wide:hidden"
        />
        {children}
        {money && <HideValuesToggle inDialog className="absolute top-2 right-14" />}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="absolute top-2 right-2 inline-flex size-11 items-center justify-center rounded-md text-muted-foreground transition-[background-color,color] duration-120 ease-concreto hover:bg-accent hover:text-foreground active:bg-accent/60 disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5"
          >
            <XIcon />
            <span className="sr-only">Fechar</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2 text-center dialog-wide:text-left', className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('flex flex-col-reverse gap-2 dialog-wide:flex-row dialog-wide:justify-end', className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Fechar</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-lg leading-none font-semibold', className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
