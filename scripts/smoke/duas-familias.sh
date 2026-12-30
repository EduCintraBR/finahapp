# shellcheck shell=bash
# Provas com duas Famílias fictícias na imagem de produção (EDU-91). Incluído por `scripts/compose-smoke.sh` com `.`, no
# fim: usa as funções e variáveis de lá (step, fail, psql_super, ops_health, JAR, PG_*, *_DB_PASS, OPS_HEALTH_TOKEN).
#
#   1. papéis e conexão   2. sessão   3. geração diária   4. varredura das telas   5. Família bloqueada   6. Sair
#
# Uma prova que reprova não para as outras: tudo é anotado e o smoke falha no fim, com a lista completa.
# MUTACOES=0 pula os defeitos ligados de propósito na prova 1.

DUAS_DIR="$(mktemp -d)"
DUAS_FALHAS=()
DUAS_AUTH_SECRET="$(docker compose exec -T app printenv AUTH_SECRET)" || fail "app sem AUTH_SECRET"
# Nome do cookie como o app gravou no login de verdade, logo acima no smoke.
DUAS_COOKIE="$(awk -F '\t' '$6 ~ /session-token$/ { print $6 }' "$JAR" | tail -n 1)"
[ -n "$DUAS_COOKIE" ] || fail "não achei o cookie da sessão do login"

central_super() { docker compose exec -T backup psql -d finah_central -X -q -tA -v ON_ERROR_STOP=1 -c "$1"; }

# Chamada pelo trap do smoke: com KEEP=1 a stack fica de pé, e nada de teste pode ficar ligado nela.
duas_limpar() {
  [ -z "${DUAS_LOG_PID:-}" ] || kill "$DUAS_LOG_PID" 2>/dev/null || true
  rm -rf "$DUAS_DIR"
  [ "${KEEP:-0}" = 1 ] || return 0
  psql_super 'alter role finah_admin nologin password null' >/dev/null 2>&1 || true
  psql_super 'alter database hh_smoke_a allow_connections true' >/dev/null 2>&1 || true
  central_super "update households set status = 'active' where db_name = 'hh_smoke_b'" >/dev/null 2>&1 || true
}

# Roda na imagem de build, na rede do app. As senhas vão pelo ambiente, e não na linha de comando.
duas_node() {
  SMOKE_SUPER_URL="postgres://${PG_USER}:${PG_PASS}@db:5432/postgres" FINAH_APP_DB_PASSWORD="$APP_DB_PASS" \
    FINAH_PROVISIONER_DB_PASSWORD="$PROV_DB_PASS" AUTH_SECRET="$DUAS_AUTH_SECRET" OPS_HEALTH_TOKEN="$OPS_HEALTH_TOKEN" \
    docker run --rm --network "container:$(docker compose ps -q app)" -v "$DUAS_DIR:/smoke" \
    -e NODE_ENV=test -e SMOKE_DIR=/smoke -e SMOKE_COOKIE="$DUAS_COOKIE" -e SMOKE_SUPER_URL -e FINAH_APP_DB_PASSWORD \
    -e FINAH_PROVISIONER_DB_PASSWORD -e AUTH_SECRET -e OPS_HEALTH_TOKEN finah-seed-smoke:local node "$@"
}
semear() { duas_node dist/semear-duas.mjs "$@" || fail "não consegui preparar as Famílias de teste ($*)"; }
anotar() { DUAS_FALHAS+=("$1"); printf '  ✗ %s\n' "$1" >&2; }
provar() { duas_node scripts/smoke/duas-familias.mjs "$@" || anotar "$*"; }
preparar() { duas_node scripts/smoke/duas-familias.mjs "$@" || fail "preparo da prova parou: $*"; }

worker_log() { docker compose logs --no-log-prefix --no-color worker 2>&1; }
worker_novas() { worker_log | tail -n "+$((DUAS_MARCO + 1))"; }
# worker_rodar <start|restart>: sobe o worker e espera a geração passar pela última Família da lista (B).
# Sobe só o worker (--no-deps): o start/restart do Compose roda o migrate de novo, e com o banco de A
# fechado o migrate falha e o worker não sobe. O mesmo contêiner (--no-recreate) mantém o log contado.
worker_rodar() {
  local i novas
  DUAS_MARCO="$(worker_log | wc -l)"
  [ "$1" = start ] || docker compose stop worker >/dev/null 2>&1 || fail "worker não parou ($1)"
  docker compose up -d --no-deps --no-recreate --no-build worker >/dev/null 2>&1 || fail "worker não subiu ($1)"
  for i in $(seq 1 60); do
    novas="$(worker_novas)"
    if grep -Eq "(benefícios · Família $DUAS_B: |Família $DUAS_B (falhou|recusada|pulada|em manutenção))" <<<"$novas"; then
      sleep 2 # o arquivo de situação é gravado logo depois da última Família
      return 0
    fi
    sleep 2
  done
  fail "o worker não terminou a geração das Famílias"
}
# jobs_devem <ok:true|false> <status>: como a monitoria vê a última geração.
jobs_devem() {
  local i r
  for i in $(seq 1 6); do
    r="$(ops_health "$OPS_HEALTH_TOKEN")"
    grep -q "\"jobs\":{\"ok\":$1,\"status\":\"$2\"" <<<"$r" && return 0
    sleep 4
  done
  anotar "geração: a monitoria deveria ver jobs $2"
}
app_reiniciar() {
  local i
  docker compose restart app >/dev/null 2>&1 || fail "app não reiniciou"
  for i in $(seq 1 60); do
    curl -fsS "$BASE/api/health" >/dev/null 2>&1 && return 0
    sleep 2
  done
  fail "app não voltou depois do restart"
}

step "Duas Famílias 1/6: papéis e conexão, a cada banco criado"
semear familia A
provar papeis sem-mutacoes "$PG_DB" hh_smoke_a
semear familia B
provar papeis sem-mutacoes "$PG_DB" hh_smoke_a hh_smoke_b
semear vazio
if [ "${MUTACOES:-1}" = 1 ]; then modo=com-mutacoes; else modo=sem-mutacoes; fi
provar papeis "$modo" "$PG_DB" hh_smoke_a hh_smoke_b hh_smoke_c
semear rotas
read -r DUAS_A DUAS_B <<<"$(duas_node scripts/smoke/duas-familias.mjs ids)"
[ -n "$DUAS_A" ] && [ -n "$DUAS_B" ] || fail "não li os ids das Famílias de teste"
echo "• terminou a prova 1"

step "Duas Famílias 2/6: sessão"
provar sessao
echo "• terminou a prova 2"

step "Duas Famílias 3/6: geração diária"
preparar geracao-comeco
# Primeiro gera tudo o que a semente deixa vencido: daqui em diante, só o que cada rodada semear pode nascer.
worker_rodar restart
docker compose stop worker >/dev/null 2>&1
preparar geracao-semear 1 A B
# O app guarda em memória que já gerou hoje: só reiniciando ele gera de novo.
app_reiniciar
provar geracao-tela A
provar geracao-conferir 1 A=1 B=0
provar geracao-tela B
provar geracao-conferir 1 A=0 B=1

preparar geracao-semear 2 A B
worker_rodar start
provar geracao-conferir 2 A=1 B=1
novas="$(worker_novas)"
for id in "$DUAS_A" "$DUAS_B"; do
  for tipo in fixos benefícios; do
    [ "$(grep -c "^\[worker\] $tipo · Família $id: 1 gerados, 0 com erro\$" <<<"$novas")" = 1 ] \
      || anotar "geração: esperava uma linha do worker com 1 gerado ($tipo, $([ "$id" = "$DUAS_A" ] && echo A || echo B))"
  done
done
jobs_devem true ok
worker_rodar restart
provar geracao-conferir 'worker de novo' A=0 B=0

# A vem antes de B na ordem do worker: com o banco de A fora, B tem que gerar do mesmo jeito.
docker compose stop worker >/dev/null 2>&1
preparar geracao-semear 3 A B
psql_super 'alter database hh_smoke_a allow_connections false'
worker_rodar start
provar geracao-conferir 3 B=1
novas="$(worker_novas)"
linha_a="$(grep -n "Família $DUAS_A falhou: " <<<"$novas" | head -n 1 | cut -d: -f1 || true)"
linha_b="$(grep -n "benefícios · Família $DUAS_B: " <<<"$novas" | head -n 1 | cut -d: -f1 || true)"
[ -n "$linha_a" ] && [ -n "$linha_b" ] && [ "$linha_a" -lt "$linha_b" ] \
  || anotar "geração: esperava no log a falha de A e, depois dela, a geração de B"
jobs_devem false failed
# Já o `up` com dependências roda o migrate, que falha com o banco de A fora: é o que trava a publicação.
docker compose stop worker >/dev/null 2>&1
migrate_log() { docker compose logs --no-log-prefix --no-color migrate 2>&1; }
DUAS_MIGRATE_DE="$(migrate_log | wc -l)"
if docker compose up -d --no-recreate --no-build worker >/dev/null 2>&1; then
  anotar "geração: com o banco de A fora, o up do worker deveria parar no migrate"
fi
migrate_log | tail -n "+$((DUAS_MIGRATE_DE + 1))" >"$DUAS_DIR/migrate.falha.log"
DUAS_MIGRATE_ATE="$(migrate_log | wc -l)"
psql_super 'alter database hh_smoke_a allow_connections true'
provar geracao-conferir 'A de volta' A=0
worker_rodar restart
provar geracao-conferir 3 A=1 B=0
jobs_devem true ok
provar mesmo-dia
echo "• terminou a prova 3"

step "Duas Famílias 4/6: varredura das telas"
provar varredura
echo "• terminou a prova 4"

step "Duas Famílias 5/6: Família bloqueada"
provar bloqueada-aberta
docker compose logs -f --no-log-prefix --no-color app >"$DUAS_DIR/app.log" 2>&1 &
DUAS_LOG_PID=$!
sleep 2
central_super "update households set status = 'blocked' where id = '$DUAS_B'"
provar bloqueada
kill "$DUAS_LOG_PID" 2>/dev/null || true
# Bloquear fecha as telas, e não a geração do dia.
docker compose stop worker >/dev/null 2>&1
preparar geracao-semear 4 B
worker_rodar start
provar geracao-conferir 4 A=0 B=1
central_super "update households set status = 'active' where id = '$DUAS_B'"
provar bloqueada-aberta
echo "• terminou a prova 5"

step "Duas Famílias 6/6: Sair e entrar com outra pessoa"
provar sair
echo "• terminou a prova 6"

step "Duas Famílias: logs sem dado de Família nem segredo"
for svc in app worker migrate; do
  docker compose logs --no-log-prefix --no-color "$svc" >"$DUAS_DIR/$svc.final.log" 2>&1
done
# A rodada do migrate que falhou de propósito (prova 3) vai para migrate.falha.log, conferido à parte.
if [ -n "${DUAS_MIGRATE_ATE:-}" ] && [ "$DUAS_MIGRATE_ATE" -gt "$DUAS_MIGRATE_DE" ]; then
  sed -i "$((DUAS_MIGRATE_DE + 1)),${DUAS_MIGRATE_ATE}d" "$DUAS_DIR/migrate.final.log"
fi
provar logs

if [ "${#DUAS_FALHAS[@]}" -gt 0 ]; then
  printf '\n✗ Duas Famílias: %s itens reprovados\n' "${#DUAS_FALHAS[@]}" >&2
  printf '  - %s\n' "${DUAS_FALHAS[@]}" >&2
  fail "as provas com duas Famílias reprovaram"
fi
echo "✓ duas Famílias: papéis, sessão, geração diária, telas, bloqueio, Sair e logs"
