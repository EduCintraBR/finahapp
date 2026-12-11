import type { z } from 'zod';

/** Primeira mensagem de erro do Zod, para devolver ao usuário. */
export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Dados inválidos.';
}
