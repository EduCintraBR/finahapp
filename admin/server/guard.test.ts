import { describe, expect, it } from 'vitest';
import { parseSubnet } from './env';
import { isAllowed, STATUS_PATH } from './guard';

const config = { host: 'painel.exemplo.invalid:8443', edge: parseSubnet('172.31.97.0/24') };
const ok = { url: '/', host: config.host, remoteAddress: '172.31.97.1' };

describe('quem pode falar com o painel', () => {
  it('aceita o Host exato vindo da rede da porta publicada', () => {
    expect(isAllowed(ok, config)).toBe(true);
    expect(isAllowed({ ...ok, remoteAddress: '::ffff:172.31.97.1' }, config)).toBe(true);
    expect(isAllowed({ ...ok, host: 'PAINEL.exemplo.invalid:8443' }, config)).toBe(true);
  });

  it.each([
    'painel.exemplo.invalid',
    'painel.exemplo.invalid:443',
    'localhost:3300',
    '127.0.0.1:3300',
    'painel.exemplo.invalid:8443.outro.invalid',
    '',
    undefined,
  ])('recusa o Host %s', (host) => {
    expect(isAllowed({ ...ok, host }, config)).toBe(false);
  });

  it.each(['172.31.98.1', '127.0.0.1', '10.0.0.1', '::1', '203.0.113.7', '', undefined])(
    'recusa a origem %s',
    (remoteAddress) => {
      expect(isAllowed({ ...ok, remoteAddress }, config)).toBe(false);
    },
  );

  it('recusa endereço completo na linha do pedido', () => {
    expect(isAllowed({ ...ok, url: 'http://outro.invalid/' }, config)).toBe(false);
    expect(isAllowed({ ...ok, url: undefined }, config)).toBe(false);
  });

  it('a rota de status só responde a 127.0.0.1, com qualquer Host', () => {
    const status = { url: STATUS_PATH, host: '127.0.0.1:3000', remoteAddress: '127.0.0.1' };
    expect(isAllowed(status, config)).toBe(true);
    expect(isAllowed({ ...status, remoteAddress: '172.31.97.1', host: config.host }, config)).toBe(false);
    expect(isAllowed({ ...status, url: `${STATUS_PATH}?x=1`, remoteAddress: '172.31.97.1' }, config)).toBe(
      false,
    );
    // Só a rota exata: o resto do painel segue fechado para 127.0.0.1.
    expect(isAllowed({ ...status, url: `${STATUS_PATH}/outra` }, config)).toBe(false);
  });
});
