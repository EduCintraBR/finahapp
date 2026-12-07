import { describe, expect, it } from 'vitest';
import { renewSessionOnlyOnPageLoad } from './session-cookie';

const RENEWALS = [
  'authjs.session-token=abc; Path=/; Expires=Wed, 06 Jan 2027 12:00:00 GMT; HttpOnly; SameSite=Lax',
  '__Secure-authjs.session-token=abc; Path=/; HttpOnly; Secure; SameSite=Lax',
  'authjs.session-token.0=abc; Path=/',
  '__Secure-authjs.session-token.1=def; Path=/; Secure',
];
const OTHERS = [
  'authjs.session-token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax',
  '__Secure-authjs.session-token=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax',
  'authjs.session-token.0=; Max-Age=0; Path=/',
  'authjs.csrf-token=abc; Path=/',
  'authjs.session-token-outro=abc; Path=/',
];

function run(dest: string | null, cookies = [...RENEWALS, ...OTHERS]) {
  const headers = new Headers({ location: '/login', 'x-middleware-next': '1' });
  for (const c of cookies) headers.append('set-cookie', c);
  return renewSessionOnlyOnPageLoad(
    new Request('http://localhost/lancamentos', { headers: dest ? { 'sec-fetch-dest': dest } : {} }),
    new Response(null, { status: 307, headers }),
  );
}

describe('renewSessionOnlyOnPageLoad', () => {
  it.each(['document', null])('renova em carga de página e sem o cabeçalho (%s)', (dest) => {
    expect(run(dest).headers.getSetCookie()).toEqual([...RENEWALS, ...OTHERS]);
  });

  it.each(['empty', 'iframe', 'image'])(
    'não renova nos outros pedidos (%s); o resto da resposta fica',
    (dest) => {
      const res = run(dest);
      expect(res.headers.getSetCookie()).toEqual(OTHERS);
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('/login');
      expect(res.headers.get('x-middleware-next')).toBe('1');
    },
  );

  it('sem cookies na resposta, não acrescenta nenhum', () => {
    expect(run('empty', []).headers.getSetCookie()).toEqual([]);
  });
});
