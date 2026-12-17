import { describe, expect, it } from 'vitest';
import { adminConfigFromEnv, parseSubnet } from './env';

const env = {
  ADMIN_HOST: 'Painel.exemplo.invalid:8443',
  ADMIN_EDGE_SUBNET: '172.31.97.0/24',
  ADMIN_AUTH_SECRET: 'x'.repeat(32),
  FINAH_ADMIN_DB_PASSWORD: 'senha-ficticia',
  ADMIN_DB_HOST: 'db',
  ADMIN_DB_PORT: '5432',
  ADMIN_DB_NAME: 'finah_central',
};

describe('adminConfigFromEnv', () => {
  it('lê o ambiente completo', () => {
    const config = adminConfigFromEnv(env);
    expect(config.host).toBe('painel.exemplo.invalid:8443');
    expect(config.edge.check('172.31.97.1', 'ipv4')).toBe(true);
    expect(config.db).toEqual({
      host: 'db',
      port: 5432,
      database: 'finah_central',
      password: 'senha-ficticia',
    });
    expect(adminConfigFromEnv({ ...env, ADMIN_DB_PORT: undefined }).db.port).toBe(5432);
  });

  it.each([
    'ADMIN_HOST',
    'ADMIN_EDGE_SUBNET',
    'ADMIN_AUTH_SECRET',
    'FINAH_ADMIN_DB_PASSWORD',
    'ADMIN_DB_HOST',
    'ADMIN_DB_NAME',
  ])('recusa %s ausente ou vazia', (name) => {
    for (const value of [undefined, '', '  ']) {
      expect(() => adminConfigFromEnv({ ...env, [name]: value })).toThrow(`${name} não definida`);
    }
  });

  it.each([
    ['ADMIN_AUTH_SECRET', 'x'.repeat(31)],
    ['ADMIN_HOST', 'https://painel.exemplo.invalid'],
    ['ADMIN_HOST', 'painel.exemplo.invalid/'],
    ['ADMIN_DB_PORT', '70000'],
  ])('recusa %s com valor errado, sem mostrar o valor', (name, value) => {
    let message = '';
    try {
      adminConfigFromEnv({ ...env, [name]: value });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain(name);
    expect(message).not.toContain(value);
  });
});

describe('parseSubnet', () => {
  it.each(['0.0.0.0/0', '10.0.0.0/8', '172.31.97.0', '172.31.97.0/33', '::/0', 'x/24', '172.31.97.0/24/1'])(
    'recusa %s',
    (value) => {
      expect(() => parseSubnet(value)).toThrow('ADMIN_EDGE_SUBNET inválida');
    },
  );
});
