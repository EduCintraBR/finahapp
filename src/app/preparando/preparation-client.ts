import type { Preparation as ResponseState } from '@/server/auth/preparation';

// O botão de nova tentativa só existe no estado de falha.
export type Preparation =
  | { situacao: Exclude<ResponseState['situacao'], 'aguarde' | 'falhou'> }
  | { situacao: 'falhou' }
  | Extract<ResponseState, { situacao: 'aguarde' }>;

type Result = Preparation | 'unauthorized' | 'offline' | 'unknown';

function parse(value: unknown): Result {
  if (!value || typeof value !== 'object' || !('situacao' in value)) return 'unknown';
  const { situacao } = value;
  switch (situacao) {
    case 'preparando':
    case 'demorando':
    case 'pronta':
    case 'limite-do-dia':
      return { situacao };
    case 'falhou':
      return { situacao };
    case 'aguarde': {
      const minutos = 'minutos' in value ? value.minutos : null;
      if (typeof minutos === 'number' && Number.isInteger(minutos) && minutos >= 1 && minutos <= 10)
        return { situacao, minutos };
      return 'unknown';
    }
    default:
      return 'unknown';
  }
}

export async function requestPreparation(acao?: 'entrar' | 'tentar'): Promise<Result> {
  try {
    const response = await fetch('/api/preparo', {
      cache: 'no-store',
      mode: 'same-origin',
      signal: AbortSignal.timeout(15000),
      ...(acao && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acao }),
      }),
    });
    if (response.status === 401) return 'unauthorized';
    if (!response.ok) return 'offline';
    return parse(await response.json());
  } catch {
    return 'offline';
  }
}

export function pollDelay(state: Preparation | null) {
  return !state || state.situacao === 'preparando' || state.situacao === 'demorando' ? 2500 : 15000;
}
