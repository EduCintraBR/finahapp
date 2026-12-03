'use client';

import { usePathname } from 'next/navigation';
import { ErrorState } from '@/components/errors/error-state';

/**
 * Erro numa tela do app: aparece dentro do layout (cabeçalho, menu lateral e barra inferior continuam), então dá
 * para tentar de novo ou ir para outra tela sem recarregar tudo.
 */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  const pathname = usePathname();
  return <ErrorState error={error} retry={retry} boundary="app" showHome={pathname !== '/'} />;
}
