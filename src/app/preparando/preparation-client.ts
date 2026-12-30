import type { Preparation as ResponseState } from '@/server/auth/preparation';

// O botão de nova tentativa só existe no estado de falha.
export type Preparation =
  | { situacao: Exclude<ResponseState['situacao'], 'aguarde' | 'falhou' | 'codigos-pendentes'> }
  | { situacao: 'falhou' }
  | Extract<ResponseState, { situacao: 'aguarde' }>
  // `prazo` é opcional na tela: sem ele, só a frase do prazo some (EDU-202).
  | (Omit<Extract<ResponseState, { situacao: 'codigos-pendentes' }>, 'prazo'> & { prazo?: string });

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

/** Prazo pronto do servidor ("25/12/2026 às 10:00"). Fora do formato, a tela não mostra a frase. */
export function deadline(value: unknown) {
  return typeof value === 'string' && /^\d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}$/.test(value) ? value : undefined;
}

export function isCodeSet(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function parse(value: unknown): Answer | 'unknown' {
  if (!value || typeof value !== 'object' || !('situacao' in value)) return 'unknown';
  const { situacao } = value;
  switch (situacao) {
    case 'preparando':
    case 'demorando':
    case 'pronta':
    case 'limite-do-dia':
    case 'cadastro-vencido':
      return { situacao };
    case 'falhou':
      return { situacao };
    case 'codigos-pendentes': {
      // A marca do conjunto vai de volta no "Guardei": sem ela, a resposta não serve.
      const conjunto = 'conjunto' in value ? value.conjunto : null;
      if (!isCodeSet(conjunto)) return 'unknown';
      const prazo = deadline('prazo' in value ? value.prazo : undefined);
      const state = { situacao, conjunto, ...(prazo && { prazo }) };
      if (!('codigos' in value)) return state;
      return isCodes(value.codigos) ? { ...state, codigos: value.codigos } : 'unknown';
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

/** `conjunto` só vai no "Guardei": a marca do conjunto de códigos que a tela mostrou. */
export async function requestPreparation(acao?: Action, conjunto?: string): Promise<Result> {
  try {
    const response = await fetch('/api/preparo', {
      cache: 'no-store',
      mode: 'same-origin',
      signal: AbortSignal.timeout(15000),
      ...(acao && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(acao === 'guardei' ? { acao, conjunto } : { acao }),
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
