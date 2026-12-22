'use client';

import { useId, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { hideValuesSnapshot } from '@/lib/hide-values';
import { cn } from '@/lib/utils';

/** Entrega o arquivo ao navegador só se a resposta for mesmo um CSV (sessão vencida e erro voltam em JSON). */
async function saveCsv(href: string) {
  const res = await fetch(href, { cache: 'no-store' });
  if (!res.ok || !res.headers.get('content-type')?.startsWith('text/csv'))
    throw new Error('a resposta não é um CSV');
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'finah.csv';
  document.body.append(link);
  link.click();
  link.remove();
  // o Safari ainda lê o endereço depois do clique: solta com folga
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * "Baixar CSV" (EDU-30). Com os valores ocultos, pergunta antes: o arquivo vai com todos os valores. Use
 * `key={href}` para o erro de um filtro não sobrar no outro.
 */
export function CsvDownload({
  href,
  of,
  emptyReason,
  className,
}: {
  href: string;
  /** de que é o arquivo, para o leitor de tela ("dos lançamentos"): a mesma tela pode ter mais de um botão */
  of: string;
  /** nada para baixar: desliga o botão e diz por quê */
  emptyReason?: string | undefined;
  className?: string;
}) {
  const [asking, setAsking] = useState(false);
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle');
  const button = useRef<HTMLButtonElement>(null);
  const noteId = useId();
  const pending = state === 'pending';
  const note =
    emptyReason ?? (state === 'failed' ? 'Não foi possível gerar o arquivo. Tente de novo.' : null);

  const download = async () => {
    setState('pending');
    try {
      await saveCsv(href);
      setState('idle');
    } catch {
      setState('failed');
    }
  };

  return (
    <div className={cn('flex max-w-48 flex-col items-end gap-1 text-right', className)}>
      <Button
        ref={button}
        variant="outline"
        disabled={emptyReason !== undefined}
        aria-busy={pending}
        aria-describedby={note ? noteId : undefined}
        // preparando, o botão segue ligado (desligar tiraria o foco), mas o toque repetido não vale
        onClick={() => {
          if (pending) return;
          if (hideValuesSnapshot()) setAsking(true);
          else void download();
        }}
      >
        <Download aria-hidden />
        {pending ? 'Preparando…' : 'Baixar CSV'}
        <span className="sr-only"> {of}</span>
      </Button>
      <span aria-live="polite" className="sr-only">
        {pending && 'Preparando…'}
      </span>
      {note && (
        <p
          id={noteId}
          role={emptyReason ? undefined : 'alert'}
          className={cn('text-meta', emptyReason ? 'text-muted-foreground' : 'text-destructive')}
        >
          {note}
        </p>
      )}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(e) => {
            e.preventDefault(); // sem gatilho próprio, o foco se perderia
            button.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Baixar CSV</AlertDialogTitle>
            <AlertDialogDescription>
              Os valores estão ocultos na tela, mas o arquivo vai com todos os valores. Baixar mesmo assim?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => void download()}>Baixar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
