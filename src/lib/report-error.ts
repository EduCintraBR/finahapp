/**
 * Ponto único para registrar os erros que chegam às telas de erro (`error.tsx` e `global-error.tsx`).
 *
 * Hoje só escreve no console do navegador. O rastreio de erros (roadmap técnico #10) entra aqui, com a limpeza
 * do payload: nada de valores, nomes de lançamentos ou textos da tela.
 *
 * Em produção, erros de Server Component já chegam ao navegador sem a mensagem original (só um `digest`, que
 * casa com o log do servidor); mesmo assim, aqui só sai o mínimo: onde aconteceu, o tipo e o `digest`.
 */

export type ErrorBoundaryName = 'global' | 'root' | 'app';

/** Identificador do erro no log do servidor (Next.js), quando existe. Nunca contém dados do usuário. */
export function errorDigest(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('digest' in error)) return undefined;
  const { digest } = error as { digest: unknown };
  return typeof digest === 'string' && digest.length > 0 ? digest : undefined;
}

/** O que pode sair do navegador sobre um erro: sem mensagem nem stack (podem conter valores). */
export function safeErrorSummary(error: unknown, boundary: ErrorBoundaryName) {
  return {
    boundary,
    name: error instanceof Error ? error.name : typeof error,
    digest: errorDigest(error),
  };
}

export function reportError(error: unknown, boundary: ErrorBoundaryName): void {
  if (process.env.NODE_ENV === 'development') {
    // em desenvolvimento a mensagem e o stack ajudam a depurar e não saem da máquina
    console.error(`[erro na tela: ${boundary}]`, error);
    return;
  }
  console.error('[erro na tela]', safeErrorSummary(error, boundary));
}
