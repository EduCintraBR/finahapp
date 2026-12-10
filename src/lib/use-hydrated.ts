import { useSyncExternalStore } from 'react';

const noopSubscribe = () => () => {};

/**
 * `false` no HTML do servidor e até o React assumir a página no navegador; `true` depois. Serve para travar o que só
 * funciona com o React: a máscara do campo de valor e o envio de formulário feito por `onSubmit`.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}
