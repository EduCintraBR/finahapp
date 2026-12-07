/** Cookie de sessão do Auth.js com valor: com ou sem `__Secure-` e os pedaços `.0`, `.1` (o que apaga vem vazio). */
const SESSION_RENEWAL = /^(?:__Secure-)?authjs\.session-token(?:\.\d+)?=[^;]/;

/**
 * A sessão de 30 dias é renovada só quando o navegador carrega uma página (`Sec-Fetch-Dest: document`). Nos outros
 * pedidos (dados de tela, ações), tira da resposta a renovação que o Auth.js acrescenta; o que apaga o cookie e os
 * demais cookies ficam. Navegador que não manda o cabeçalho continua renovando sempre.
 */
export function renewSessionOnlyOnPageLoad(request: Request, response: Response): Response {
  const dest = request.headers.get('sec-fetch-dest');
  if (!dest || dest === 'document') return response;
  const cookies = response.headers.getSetCookie();
  response.headers.delete('set-cookie');
  for (const cookie of cookies)
    if (!SESSION_RENEWAL.test(cookie)) response.headers.append('set-cookie', cookie);
  return response;
}
