/**
 * Endereço do banco dos testes de `tests/postgres/`: só um Postgres local, informado na hora de rodar.
 * Aceita apenas `postgres://usuario:senha@host:porta/banco`, sem parâmetros e com um único servidor. A conferência é
 * por formato fechado, no texto original, para não depender de como cada cliente interpreta o endereço.
 */
const LOCAL_URL =
  /^postgres(?:ql)?:\/\/(?:[^\s@/?#\\]*@)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/[\w-]+$/;

export function localTestDatabaseUrl(raw: string | undefined): string {
  // Sem repetir o valor recebido: ele tem senha.
  if (!raw || raw.trim() !== raw || !LOCAL_URL.test(raw)) {
    throw new Error(
      'Os testes com banco só rodam com TEST_DATABASE_URL apontando para um Postgres local de teste ' +
        '(localhost, 127.0.0.1 ou [::1]), com o nome do banco e sem parâmetros. ' +
        'Informe a variável na hora de rodar: o .env e o DATABASE_URL não são usados.',
    );
  }
  return raw;
}
