import type { Preparation as ResponseState } from '@/server/auth/preparation';

// O botão de nova tentativa só existe no estado de falha.
export type Preparation =
  | { situacao: Exclude<ResponseState['situacao'], 'aguarde' | 'falhou' | 'codigos-pendentes'> }
  | { situacao: 'falhou' }
  | { situacao: 'codigos-pendentes' }
  | Extract<ResponseState, { situacao: 'aguarde' }>;

export type Action = 'entrar' | 'tentar' | 'guardei' | 'novos-codigos';

// Só a resposta de "novos-codigos" traz códigos. Eles ficam no componente, nunca no estado de consulta.
export type Answer = Preparation & { codigos?: string[] };
// 429: a tela espera o tempo pedido pelo servidor e não perde o tíquete.
export type Limited = { limitado: number };

type Result = Answer | Limited | 'unauthorized' | 'offline' | 'unknown';

const DEFAULT_WAIT = 15;
const MAX_WAIT = 600;

function retryAfter(response: Response) {
  const value = response.headers.get('Retry-After')?.trim();
  if (!value || !/^\d+$/.test(value)) return DEFAULT_WAIT;
  const seconds = Number(value);
  // Fora de 1 a 600 s, o valor não é confiável: use a espera padrão.
  return seconds >= 1 && seconds <= MAX_WAIT ? seconds : DEFAULT_WAIT;
}

function isCodes(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length === 10 &&
    value.every((code) => typeof code === 'string' && code.length > 0 && code.length <= 32)
  );
}

function parse(value: unknown): Answer | 'unknown' {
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
    case 'codigos-pendentes': {
      if (!('codigos' in value)) return { situacao };
      return isCodes(value.codigos) ? { situacao, codigos: value.codigos } : 'unknown';
    }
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

export function isLimited(result: unknown): result is Limited {
  return typeof result === 'object' && result !== null && 'limitado' in result;
}

export async function requestPreparation(acao?: Action): Promise<Result> {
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
    if (response.status === 429) return { limitado: retryAfter(response) };
    if (!response.ok) return 'offline';
    return parse(await response.json());
  } catch {
    return 'offline';
  }
}

export function pollDelay(state: Preparation | null) {
  return !state || state.situacao === 'preparando' || state.situacao === 'demorando' ? 2500 : 15000;
}
