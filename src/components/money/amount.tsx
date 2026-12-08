/**
 * Porta de entrada do `<Amount>`. Sem 'use client' de propósito: o componente é do cliente (amount-view.tsx), mas
 * `directionOf` é chamado por Server Components, e uma função exportada de arquivo 'use client' não roda no servidor.
 */
export { Amount } from './amount-view';

const INFLOW = new Set(['INCOME', 'TRANSFER_IN', 'ADJUSTMENT_IN']);
export const directionOf = (kind: string): 'in' | 'out' => (INFLOW.has(kind) ? 'in' : 'out');
