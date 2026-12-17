/**
 * Quem pode falar com o painel (EDU-97). É uma camada a mais: a garantia é a porta publicada só em 127.0.0.1, com o
 * `tailscale serve` na frente. Roda no servidor HTTP, antes do Next, e olha o endereço da conexão (nunca o
 * `X-Forwarded-For`, que quem pede escreve como quiser).
 */
import type { BlockList } from 'node:net';

/** Rota do healthcheck: só responde a quem está dentro do próprio contêiner. */
export const STATUS_PATH = '/api/status';

export interface RequestFacts {
  url: string | undefined;
  host: string | undefined;
  remoteAddress: string | undefined;
}

export function isAllowed(
  { url, host, remoteAddress }: RequestFacts,
  config: { host: string; edge: BlockList },
): boolean {
  // Forma absoluta (`GET http://outro/`) traz um segundo nome de servidor: nenhum navegador manda isso aqui.
  if (!url?.startsWith('/') || !remoteAddress) return false;
  const address = remoteAddress.replace(/^::ffff:/i, '');
  if (url.split('?', 1)[0] === STATUS_PATH) return address === '127.0.0.1';
  return host?.toLowerCase() === config.host && config.edge.check(address, 'ipv4');
}
