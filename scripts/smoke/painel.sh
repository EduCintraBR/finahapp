# shellcheck shell=bash
# Provas do contêiner do painel (EDU-97). Incluído por `scripts/compose-smoke.sh` com `.`, no fim: usa as funções e
# variáveis de lá (step, fail, envget, psql_super, connect_list, PG_*, *_DB_PASS).
#
# O `.env` não é alterado: as variáveis do painel, fictícias, vão numa cópia temporária usada só aqui.

step "Painel (EDU-97): fora do up normal"
[ -z "$(docker compose --profile admin ps -a -q admin)" ] || fail "o up sem o perfil admin criou o painel"
[ "$(psql_super "select count(*) from pg_roles where rolname = 'finah_admin_login' and rolcanlogin")" = 0 ] \
  || fail "sem a senha do painel no .env, o login dele não deveria entrar no banco"
echo "✓ sem o perfil não há contêiner nem login do painel"

step "Painel: variáveis conferidas antes de ligar"
ADMIN_PASS="$(openssl rand -hex 32)"
ADMIN_SECRET="$(openssl rand -hex 32)"
ADMIN_PORT="$(envget ADMIN_PORT)"; ADMIN_PORT="${ADMIN_PORT:-3300}"
ADMIN_HOST="painel.teste:$ADMIN_PORT"
ADMIN_ENV="$(mktemp)"
{
  cat .env
  printf '\nFINAH_ADMIN_DB_PASSWORD=%s\nADMIN_AUTH_SECRET=%s\nADMIN_HOST=%s\n' "$ADMIN_PASS" "$ADMIN_SECRET" "$ADMIN_HOST"
} > "$ADMIN_ENV"
bash scripts/check-admin-env.sh "$ADMIN_ENV" || fail "o .env do painel deveria passar"
printf 'ADMIN_AUTH_SECRET=%s\n' "$(envget AUTH_SECRET)" | cat "$ADMIN_ENV" - > "$ADMIN_ENV.repetido"
if bash scripts/check-admin-env.sh "$ADMIN_ENV.repetido" >/dev/null 2>&1; then fail "segredo repetido do app deveria ser recusado"; fi
rm -f "$ADMIN_ENV.repetido"
admin_compose() { docker compose --env-file "$ADMIN_ENV" --profile admin "$@"; }

# Lê o Compose já com as variáveis: quem recebe cada segredo e quem está em cada rede, com todos os perfis.
docker compose --env-file "$ADMIN_ENV" --profile '*' config --format json \
  | ADMIN_PASS="$ADMIN_PASS" ADMIN_SECRET="$ADMIN_SECRET" python3 -c '
import json, os, sys
services = json.load(sys.stdin)["services"]
def who(test): return sorted(name for name, svc in services.items() if test(svc))
def has(secret): return lambda svc: os.environ[secret] in json.dumps(svc)
def on(network): return lambda svc: network in (svc.get("networks") or {})
expected = {
    "senha do login do painel": (who(has("ADMIN_PASS")), ["admin", "migrate"]),
    "segredo do painel": (who(has("ADMIN_SECRET")), ["admin"]),
    "rede admin_db": (who(on("admin_db")), ["admin", "db"]),
    "rede admin_edge": (who(on("admin_edge")), ["admin"]),
    "redes do painel": (sorted(services["admin"]["networks"]), ["admin_db", "admin_edge"]),
}
wrong = [f"{name}: {got} (esperado: {want})" for name, (got, want) in expected.items() if got != want]
sys.exit("\n".join(wrong) or 0)
' || fail "segredos ou redes do painel fora do esperado no docker-compose.yml"
echo "✓ segredos próprios; só o painel e o migrate recebem a senha; só o banco divide rede com o painel"

wait_admin() {
  for i in $(seq 1 45); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(admin_compose ps -a -q admin)" 2>/dev/null)" = healthy ] && return 0
    sleep 2
  done
  admin_compose logs --tail=30 admin >&2 || true
  fail "o painel não ficou saudável"
}

step "Painel: ligado com o perfil admin"
# O app e o worker não podem reiniciar por causa do painel: mesmo contêiner, com a mesma hora de início, até o fim.
# Por isso a imagem é construída à parte: `up --build admin` refaz também a do app, que o migrate usa.
running_app() { docker compose ps -q app worker | xargs docker inspect -f '{{.Id}} {{.State.StartedAt}}' | LC_ALL=C sort; }
app_before="$(running_app)"
[ "$(grep -c . <<<"$app_before")" = 2 ] || fail "app e worker deveriam estar no ar"
admin_compose build admin
admin_compose up -d admin
wait_admin
admin_cid="$(admin_compose ps -q admin)"
[ "$(connect_list finah_admin_login)" = finah_central ] \
  || fail "finah_admin_login deveria ter CONNECT só no finah_central (tem: $(connect_list finah_admin_login))"
[ "$(psql_super "select count(*) from pg_stat_activity where usename = 'finah_admin_login' and datname <> 'finah_central'")" = 0 ] \
  || fail "o painel abriu conexão fora do finah_central"
admin_conns="$(psql_super "select count(*) from pg_stat_activity where usename = 'finah_admin_login'")"
{ [ "$admin_conns" -ge 1 ] && [ "$admin_conns" -le 2 ]; } || fail "o painel deveria ter 1 ou 2 conexões (tem: $admin_conns)"
echo "✓ saudável, só no finah_central e com $admin_conns conexão(ões)"

step "Painel: ambiente sem segredo do app"
admin_env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$admin_cid")"
grep -q '^FINAH_ADMIN_DB_PASSWORD=' <<<"$admin_env" || fail "não consegui ler o ambiente do painel"
for name in POSTGRES_PASSWORD FINAH_APP_DB_PASSWORD FINAH_PROVISIONER_DB_PASSWORD AUTH_SECRET OPS_HEALTH_TOKEN; do
  value="$(envget "$name")"
  grep -q "^$name=" <<<"$admin_env" && fail "o painel não deveria ter $name no ambiente"
  [ -n "$value" ] && grep -Fq -- "$value" <<<"$admin_env" && fail "o painel não deveria ter o valor de $name no ambiente"
done
echo "✓ sem senha do superusuário, do app ou do provisioner, e sem o AUTH_SECRET"

step "Painel: porta só em 127.0.0.1 e só para o endereço certo"
ports="$(docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{$p}} {{.HostIp}}:{{.HostPort}} {{end}}{{end}}' "$admin_cid")"
[ "$ports" = "3000/tcp 127.0.0.1:$ADMIN_PORT " ] || fail "porta do painel publicada fora do esperado: $ports"
http() { curl -s -m 10 -o /dev/null -w '%{http_code}' "$@" || true; }
[ "$(http -H "Host: $ADMIN_HOST" "http://127.0.0.1:$ADMIN_PORT/")" = 200 ] || fail "o painel não respondeu em 127.0.0.1"
[ "$(http "http://127.0.0.1:$ADMIN_PORT/")" = 403 ] || fail "outro Host deveria dar 403"
[ "$(http -H 'Host: outro.teste' -H "X-Forwarded-Host: $ADMIN_HOST" -H 'Tailscale-User-Login: pessoa@exemplo.test' \
  "http://127.0.0.1:$ADMIN_PORT/")" = 403 ] || fail "outro Host com cabeçalhos do proxy deveria dar 403"
[ "$(http -H "Host: $ADMIN_HOST" "http://127.0.0.1:$ADMIN_PORT/api/status")" = 403 ] \
  || fail "a rota do healthcheck deveria dar 403 para quem está fora do contêiner"
for ip in $(hostname -I); do
  case "$ip" in *:*) continue ;; esac
  [ "$(http -m 3 -H "Host: $ADMIN_HOST" "http://$ip:$ADMIN_PORT/")" = 000 ] || fail "o painel respondeu fora de 127.0.0.1"
done
echo "✓ 200 só com o Host certo; 403 para outro Host e para a rota do healthcheck; nada fora de 127.0.0.1"

step "Painel: isolado do app e sem saída para a internet"
# dial <app|admin> <host> <porta> → "abriu" ou "fechado"
dial() {
  admin_compose exec -T "$1" node -e '
    const [host, port] = process.argv.slice(1);
    const end = (text) => { console.log(text); process.exit(0); };
    const socket = require("node:net").connect({ host, port: Number(port) }, () => end("abriu"));
    socket.on("error", () => end("fechado"));
    setTimeout(() => end("fechado"), 5000);
  ' "$2" "$3"
}
container_ips() { docker inspect -f '{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{end}}' "$1" | sed '/^$/d'; }
# Os dois primeiros são a prova de que o teste enxerga uma porta aberta.
[ "$(dial app 1.1.1.1 443)" = abriu ] || fail "sem internet no app, a prova do painel não vale"
[ "$(dial admin db 5432)" = abriu ] || fail "o painel deveria alcançar o banco"
[ "$(dial admin 1.1.1.1 443)" = fechado ] || fail "o painel tem saída para a internet"
for ip in $(container_ips "$(docker compose ps -q app)"); do
  [ "$(dial admin "$ip" 3000)" = fechado ] || fail "o painel alcança o app"
done
for ip in $(container_ips "$admin_cid"); do
  [ "$(dial app "$ip" 3000)" = fechado ] || fail "o app alcança o painel"
done
echo "✓ o painel só fala com o banco: sem internet, e ele e o app não se alcançam"

step "Painel: partida recusada quando algo está errado"
refused() { # refused <trecho esperado> <argumentos do run…>
  local want="$1" out rc=0
  shift
  out="$(timeout 90 docker compose --env-file "$ADMIN_ENV" --profile admin run --rm -T --no-deps "$@" admin 2>&1 </dev/null)" || rc=$?
  [ "$rc" = 1 ] || fail "a partida deveria sair com 1 (saiu com $rc): $want"
  grep -q "partida recusada: .*$want" <<<"$out" || fail "a partida foi recusada por outro motivo (esperado: $want)"
}
refused 'ADMIN_HOST não definida' -e ADMIN_HOST=
refused 'ADMIN_AUTH_SECRET precisa' -e ADMIN_AUTH_SECRET=curto
psql_super 'alter role finah_admin_login in database finah_central reset role'
refused 'a conexão não entrou como finah_admin'
admin_compose run --rm -T migrate >/dev/null 2>&1 </dev/null || fail "o migrate deveria consertar o login do painel"
admin_compose restart admin
wait_admin
echo "✓ sem endereço, com segredo curto ou sem a troca de papel ele não sobe; o migrate conserta o login"

step "Painel: desligado de novo"
admin_compose rm -sf admin
docker compose up -d
[ -z "$(docker compose --profile admin ps -a -q admin)" ] || fail "o painel voltou no up sem o perfil"
[ "$(psql_super "select count(*) from pg_authid where rolname = 'finah_admin_login' and (rolcanlogin or rolpassword is not null)")" = 0 ] \
  || fail "sem a senha no .env, o login do painel deveria perder a entrada"
[ "$(running_app)" = "$app_before" ] || fail "ligar ou desligar o painel reiniciou o app ou o worker"
curl -fsS "$BASE/api/health" >/dev/null || fail "o app deveria seguir no ar depois de desligar o painel"
rm -f "$ADMIN_ENV"
echo "✓ contêiner e login removidos; app e worker não reiniciaram"
