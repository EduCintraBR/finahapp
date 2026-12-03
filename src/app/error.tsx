'use client';

import { ErrorState } from '@/components/errors/error-state';

/**
 * Erro fora das telas do app (login) ou no próprio layout do app (ex.: banco fora do ar ao conferir a sessão).
 * Sem o cabeçalho e a navegação, que também dependem do layout que falhou.
 */
export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 pt-safe">
      <ErrorState error={error} retry={retry} boundary="root" />
    </main>
  );
}
