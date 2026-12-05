'use client';

import { useEffect } from 'react';
import { ErrorState } from '@/components/errors/error-state';
import { applyTheme, readThemePreference } from '@/lib/theme';
import { archivo } from './fonts';
import './globals.css';

/**
 * Último recurso: erro no layout raiz. Substitui o documento inteiro, então traz o próprio <html>/<body>, o CSS
 * global e aplica o tema escolhido no aparelho (o script inline do layout não roda aqui).
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    applyTheme(readThemePreference());
  }, []);

  return (
    <html lang="pt-BR" data-theme="dark" className={archivo.variable} suppressHydrationWarning>
      <body className="min-h-dvh bg-background text-foreground">
        <title>Algo deu errado · Finah</title>
        <main className="flex min-h-dvh items-center justify-center px-4 pt-safe">
          <ErrorState error={error} retry={retry} boundary="global" />
        </main>
      </body>
    </html>
  );
}
