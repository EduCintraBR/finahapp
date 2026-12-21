/**
 * Cota de pedidos por chave numa janela deslizante, em memória (uma instância do app). Protege o pool do central
 * contra consultas repetidas: é checada antes de abrir qualquer transação.
 */
export class RequestQuota {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly max: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Conta o pedido e devolve 0, ou os milissegundos até a próxima vaga sem contar o pedido. */
  take(key: string): number {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((ts) => t - ts < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return Math.max(1, this.windowMs - (t - list[0]!));
    }
    list.push(t);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.prune(t);
    return 0;
  }

  private prune(t: number) {
    for (const [key, list] of this.hits)
      if (!list.some((ts) => t - ts < this.windowMs)) this.hits.delete(key);
  }
}

export const PREPARATION_LIMITS = {
  windowMs: 60_000,
  perAccount: 60,
  perIp: 120,
  renewWindowMs: 10 * 60_000,
  renewPerAccount: 3,
} as const;

let quotas: { account: RequestQuota; ip: RequestQuota; renew: RequestQuota } | undefined;

/** Só para testes: começa as cotas do zero. */
export function resetPreparationQuotas() {
  quotas = undefined;
}

/** Cotas de `/api/preparo` (uma por processo). */
export function preparationQuotas() {
  const l = PREPARATION_LIMITS;
  quotas ??= {
    account: new RequestQuota(l.windowMs, l.perAccount),
    ip: new RequestQuota(l.windowMs, l.perIp),
    renew: new RequestQuota(l.renewWindowMs, l.renewPerAccount),
  };
  return quotas;
}
