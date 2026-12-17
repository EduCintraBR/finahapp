/** Configuração do painel, só do ambiente. O que faltar ou estiver errado impede a partida (a porta nem abre). */
import { BlockList, isIPv4 } from 'node:net';

const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/;
const MIN_SECRET_BYTES = 32;

export interface AdminDbConfig {
  host: string;
  port: number;
  database: string;
  password: string;
}

export interface AdminConfig {
  /** Valor exato do cabeçalho `Host` (com a porta, quando não for a 443). */
  host: string;
  /** Sub-rede da `admin_edge`, de onde chega quem usa a porta publicada. */
  edge: BlockList;
  db: AdminDbConfig;
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name];
  if (!value || value.trim().length === 0) throw new Error(`${name} não definida.`);
  return value;
}

export function parseSubnet(value: string): BlockList {
  const [address, prefix, extra] = value.split('/');
  const bits = /^\d{1,2}$/.test(prefix ?? '') ? Number(prefix) : NaN;
  // Menos de /16 já não é a rede do painel: é um erro de configuração.
  if (extra !== undefined || !isIPv4(address ?? '') || !(bits >= 16 && bits <= 32)) {
    throw new Error('ADMIN_EDGE_SUBNET inválida (ex.: 172.31.97.0/24).');
  }
  const list = new BlockList();
  list.addSubnet(address!, bits, 'ipv4');
  return list;
}

export function adminDbConfigFromEnv(env: Env = process.env): AdminDbConfig {
  const port = Number(env.ADMIN_DB_PORT || 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('ADMIN_DB_PORT inválida.');
  return {
    host: required(env, 'ADMIN_DB_HOST'),
    port,
    database: required(env, 'ADMIN_DB_NAME'),
    password: required(env, 'FINAH_ADMIN_DB_PASSWORD'),
  };
}

export function adminConfigFromEnv(env: Env = process.env): AdminConfig {
  const host = required(env, 'ADMIN_HOST').toLowerCase();
  if (!HOST_RE.test(host)) throw new Error('ADMIN_HOST inválido: só o nome, com a porta se não for a 443.');
  // Assina a sessão do painel (EDU-98). Ser diferente do AUTH_SECRET quem confere é o scripts/check-admin-env.sh:
  // o painel não recebe o segredo do app.
  if (Buffer.byteLength(required(env, 'ADMIN_AUTH_SECRET')) < MIN_SECRET_BYTES) {
    throw new Error(`ADMIN_AUTH_SECRET precisa de pelo menos ${MIN_SECRET_BYTES} bytes.`);
  }
  return { host, edge: parseSubnet(required(env, 'ADMIN_EDGE_SUBNET')), db: adminDbConfigFromEnv(env) };
}
