'use client';

import { useEffect, useTransition } from 'react';
import { AlertTriangle, House, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { errorDigest, reportError, type ErrorBoundaryName } from '@/lib/report-error';

/**
 * Conteúdo das telas de erro (`error.tsx` e `global-error.tsx`): causa em linguagem simples, "Tentar de novo" e volta ao
 * Início. Nunca mostra a mensagem nem o stack do erro (podem trazer valores ou detalhes do banco); só o código
 * curto que o Next.js gera para casar com o log do servidor.
 *
 * "Voltar ao início" é um <a> comum (recarrega a página inteira) de propósito: limpa qualquer estado quebrado.
 */
export function ErrorState({
  error,
  retry,
  boundary,
  title = 'Algo deu errado',
  description = 'Não conseguimos carregar esta tela. Seus dados estão seguros: nada foi alterado. Tente de novo em instantes.',
  showHome = true,
  className,
}: {
  error: unknown;
  retry: () => void;
  boundary: ErrorBoundaryName;
  title?: string;
  description?: string;
  showHome?: boolean;
  className?: string;
}) {
  const [pending, startTransition] = useTransition();
  const digest = errorDigest(error);

  useEffect(() => {
    reportError(error, boundary);
  }, [error, boundary]);

  return (
    <section
      role="alert"
      aria-labelledby="error-state-title"
      className={cn(
        'mx-auto flex w-full max-w-md flex-col items-center gap-4 px-2 py-10 text-center',
        className,
      )}
      data-testid="error-state"
    >
      <div className="flex size-12 items-center justify-center rounded-md border border-rule-strong text-foreground">
        <AlertTriangle className="size-6" aria-hidden />
      </div>
      <div className="space-y-1.5">
        <h1
          id="error-state-title"
          className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em]"
        >
          {title}
        </h1>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
        <Button
          type="button"
          size="lg"
          className="w-full sm:w-auto"
          disabled={pending}
          onClick={() => startTransition(() => retry())}
        >
          <RefreshCw className={cn(pending && 'motion-safe:animate-spin')} aria-hidden />
          {pending ? 'Tentando…' : 'Tentar de novo'}
        </Button>
        {showHome && (
          <Button asChild variant="outline" size="lg" className="w-full sm:w-auto">
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- recarregar tudo é proposital (ver acima) */}
            <a href="/">
              <House aria-hidden /> Voltar ao início
            </a>
          </Button>
        )}
      </div>
      {digest && (
        <p className="text-meta text-muted-foreground">
          Se continuar, informe o código <span className="font-mono select-all">{digest}</span>
        </p>
      )}
    </section>
  );
}
