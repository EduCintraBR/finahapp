#!/usr/bin/env bash
# Smoke test da stack Docker do zero, cobrindo os critérios de pronto da Fase 1:
#   sobe tudo → seed → os dois logins funcionam → manifest/ícones do PWA → worker no ar
#   → backup → restore num banco limpo com as mesmas contagens (do dump local e da cópia cifrada)
#   → ensaio mensal de restauração (docker/backup/ensaio.sh), passando e falhando
#   → duas Famílias fictícias na imagem de produção (scripts/smoke/duas-familias.sh, EDU-91)
#   → cópia, ensaio e restauração da segunda (scripts/smoke/copia-segunda-familia.sh, EDU-254).
#
# Uso: roda no GitHub Actions, com o .env de teste que o CI gera. Fora dele, só com a confirmação:
#      SMOKE_MAQUINA_DESCARTAVEL=sim-pode-apagar bash scripts/compose-smoke.sh
#      Com KEEP=1, não derruba a stack no final (depois: docker compose -p finah-smoke down -v --remove-orphans).
# A confirmação só vale em máquina descartável, sem dados; nunca em servidor, nem com o Docker apontado para outra
# máquina. No fim o script apaga contêineres e volumes do projeto finah-smoke. Projeto, pasta de cópias, imagem do app
# e portas são só do teste, mas a imagem finah-backup:local tem nome fixo no docker-compose.yml e é trocada pela deste
# código. As pastas ./backups/smoke e ./backups/smoke-rclone ficam no disco, só com dados do teste.
set -euo pipefail

# Antes do trap e de qualquer comando do Docker. CI=true não basta: outras ferramentas também definem.
if [ "${GITHUB_ACTIONS:-}" != true ] && [ "${SMOKE_MAQUINA_DESCARTAVEL:-}" != sim-pode-apagar ]; then
  cat >&2 <<'AVISO'
✗ compose-smoke.sh recusado: fora do GitHub Actions ele só roda com confirmação. Nada foi alterado.
  Este teste cria e apaga contêineres e volumes e troca a imagem finah-backup:local.
  Só em máquina descartável, sem dados (nunca em servidor, nem com o Docker apontado para outra máquina),
  confirme com:
    SMOKE_MAQUINA_DESCARTAVEL=sim-pode-apagar bash scripts/compose-smoke.sh
AVISO
  exit 1
fi

# Valores só do teste. Exportados, mesmo vazios, valem mais que o .env e que o `name:` do docker-compose.yml.
export COMPOSE_FILE=docker-compose.yml COMPOSE_PROFILES=''
export COMPOSE_PROJECT_NAME=finah-smoke
export FINAH_IMAGE=finah-smoke:local
export BACKUP_DIR=./backups/smoke
export APP_BIND=127.0.0.1 APP_PORT=13900 DB_PORT=15900
# Sem cópia externa: o teste dela, mais abaixo, passa chave e destino próprios no `exec -e`.
export RCLONE_REMOTE='' BACKUP_AGE_RECIPIENT='' RCLONE_CONFIG_DIR=./backups/smoke-rclone

# Lê uma variável do .env sem executá-lo (valores podem ter espaços, ex.: BACKUP_CRON).
envget() { { grep -E "^$1=" .env || true; } | tail -n 1 | cut -d= -f2- | sed -E "s/^(['\"])(.*)\1$/\2/"; }
SEED_USER1_NAME="$(envget SEED_USER1_NAME)"; SEED_USER1_EMAIL="$(envget SEED_USER1_EMAIL)"
SEED_USER1_PASSWORD="$(envget SEED_USER1_PASSWORD)"; SEED_USER2_NAME="$(envget SEED_USER2_NAME)"
SEED_USER2_EMAIL="$(envget SEED_USER2_EMAIL)"; SEED_USER2_PASSWORD="$(envget SEED_USER2_PASSWORD)"
PG_USER="$(envget POSTGRES_USER)"; PG_USER="${PG_USER:-finah}"
PG_PASS="$(envget POSTGRES_PASSWORD)"
PG_DB="$(envget POSTGRES_DB)"; PG_DB="${PG_DB:-finah}"
APP_DB_PASS="$(envget FINAH_APP_DB_PASSWORD)"
PROV_DB_PASS="$(envget FINAH_PROVISIONER_DB_PASSWORD)"
[ -n "$PG_PASS" ] && [ -n "$APP_DB_PASS" ] && [ -n "$PROV_DB_PASS" ] \
  || { echo "✗ defina POSTGRES_PASSWORD, FINAH_APP_DB_PASSWORD e FINAH_PROVISIONER_DB_PASSWORD no .env de teste" >&2; exit 1; }
[ "$APP_DB_PASS" != "$PG_PASS" ] && [ "$PROV_DB_PASS" != "$PG_PASS" ] && [ "$APP_DB_PASS" != "$PROV_DB_PASS" ] \
  || { echo "✗ use senhas distintas entre superusuário, finah_app e finah_provisioner no .env de teste" >&2; exit 1; }

AUTH_SECRET="$(envget AUTH_SECRET)"
OPS_HEALTH_TOKEN="$(envget OPS_HEALTH_TOKEN)"
# O app exige pelo menos 32 caracteres (token curto = 401 para todos).
[ "${#OPS_HEALTH_TOKEN}" -ge 32 ] || { echo "✗ defina OPS_HEALTH_TOKEN com 32+ caracteres no .env de teste (ex.: openssl rand -hex 32)" >&2; exit 1; }
BASE="http://127.0.0.1:$APP_PORT"
# Arquivos temporários numa pasta só (0700), apagada no trap; INT, TERM e HUP saem por ele também (EDU-205).
SMOKE_TMP="$(mktemp -d)"
JAR="$SMOKE_TMP/jar"
duas_limpar() { :; } # trocada por scripts/smoke/duas-familias.sh
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap 'duas_limpar; rm -rf "$SMOKE_TMP"; docker rmi -f finah-seed-smoke:local >/dev/null 2>&1 || true; [ "${KEEP:-0}" = 1 ] || docker compose down -v --remove-orphans >/dev/null 2>&1 || true' EXIT

step() { printf '\n▶ %s\n' "$*"; }
fail() { printf '✗ %s\n' "$*" >&2; docker compose logs --tail=80 >&2 || true; exit 1; }

step "Subindo a stack (build + migrate)"
docker compose up -d --build
for i in $(seq 1 60); do
  curl -fsS "$BASE/api/health" >/dev/null 2>&1 && break
  [ "$i" = 60 ] && fail "app não respondeu em /api/health"
  sleep 2
done
echo "✓ app saudável"

step "Seed (fora da imagem de produção; roda pelo estágio build em dev com papéis mínimos)"
docker compose exec -T app sh -c 'for f in seed semear-duas; do test ! -e /app/dist/$f.mjs && test ! -e /app/dist/$f.mjs.map || exit 1; done' \
  || fail "dist/seed.mjs e dist/semear-duas.mjs não deveriam estar na imagem de produção"
SEED_PROV_URL="postgres://finah_provisioner:${PROV_DB_PASS}@db:5432/${PG_DB}"
SEED_PROV_CENTRAL_URL="postgres://finah_provisioner:${PROV_DB_PASS}@db:5432/finah_central"
SEED_APP_URL="postgres://finah_app:${APP_DB_PASS}@db:5432/${PG_DB}"
SEED_APP_CENTRAL_URL="postgres://finah_app:${APP_DB_PASS}@db:5432/finah_central"
docker build --target build -q -t finah-seed-smoke:local . >/dev/null
# Prova que o seed se recusa a rodar com NODE_ENV=production antes de conectar: sai com 1 e a mensagem é a da guarda
# (qualquer outra falha, como imagem quebrada ou erro de conexão, não conta como recusa).
seed_rc=0
# Credenciais só no ambiente do comando (`-e NOME`): fora da linha de comando, que outros processos leem (EDU-205).
seed_err="$(DATABASE_URL="$SEED_APP_URL" docker run --rm --network "container:$(docker compose ps -q app)" \
  -e NODE_ENV=production -e DATABASE_URL \
  finah-seed-smoke:local node dist/seed.mjs 2>&1 >/dev/null)" || seed_rc=$?
# shellcheck source=scripts/seed-refusal.sh
. "$(dirname "$0")/seed-refusal.sh"
motivo="$(seed_refusal_check "$seed_rc" "$seed_err")" || fail "$motivo"
DATABASE_URL="$SEED_PROV_URL" CENTRAL_DATABASE_URL="$SEED_PROV_CENTRAL_URL" \
  docker run --rm --network "container:$(docker compose ps -q app)" \
  -e NODE_ENV=development \
  -e DATABASE_URL \
  -e CENTRAL_DATABASE_URL \
  finah-seed-smoke:local node dist/seed.mjs household
DATABASE_URL="$SEED_APP_URL" CENTRAL_DATABASE_URL="$SEED_APP_CENTRAL_URL" \
  SEED_USER1_NAME="$SEED_USER1_NAME" SEED_USER1_EMAIL="$SEED_USER1_EMAIL" SEED_USER1_PASSWORD="$SEED_USER1_PASSWORD" \
  SEED_USER1_COLOR="$(envget SEED_USER1_COLOR)" \
  SEED_USER2_NAME="$SEED_USER2_NAME" SEED_USER2_EMAIL="$SEED_USER2_EMAIL" SEED_USER2_PASSWORD="$SEED_USER2_PASSWORD" \
  SEED_USER2_COLOR="$(envget SEED_USER2_COLOR)" \
  SEED_ACCOUNT_NAME="$(envget SEED_ACCOUNT_NAME)" SEED_OPENING_BALANCE="$(envget SEED_OPENING_BALANCE)" \
  SEED_OPENING_BALANCE_DATE="$(envget SEED_OPENING_BALANCE_DATE)" \
  docker run --rm --network "container:$(docker compose ps -q app)" \
  -e NODE_ENV=development \
  -e DATABASE_URL \
  -e CENTRAL_DATABASE_URL \
  -e SEED_SKIP_HOUSEHOLD=1 \
  -e SEED_USER1_NAME -e SEED_USER1_EMAIL -e SEED_USER1_PASSWORD -e SEED_USER1_COLOR \
  -e SEED_USER2_NAME -e SEED_USER2_EMAIL -e SEED_USER2_PASSWORD -e SEED_USER2_COLOR \
  -e SEED_ACCOUNT_NAME -e SEED_OPENING_BALANCE -e SEED_OPENING_BALANCE_DATE \
  finah-seed-smoke:local node dist/seed.mjs
echo "✓ seed ausente da imagem de produção, recusado em NODE_ENV=production e aplicado em dev com papéis mínimos (Família + central)"

# 2FA obrigatório (D64): ativa o 2FA dos dois usuários criados pelo seed no central com um código de recuperação
# conhecido (o seed já gravou households, accounts e memberships sem cópia manual). O login usa senha + esse código.
SMOKE_CODE="smok-etst"
SMOKE_HASH="$(printf '%s' smoketst | sha256sum | cut -d' ' -f1)"
docker compose exec -T backup psql -d finah_central -v ON_ERROR_STOP=1 -qc \
  "update accounts set totp_enabled_at = now(), totp_secret = 'v1:smoke', recovery_code_hashes = array['$SMOKE_HASH']"
# A cópia antiga em users recebe o mesmo código: o login pelo central não pode consumi-lo (conferido após os logins).
docker compose exec -T backup psql -v ON_ERROR_STOP=1 -qc \
  "update users set totp_enabled_at = now(), totp_secret = 'v1:smoke', recovery_code_hashes = array['$SMOKE_HASH']"

login() { # login <email> <senha> <nome esperado>
  rm -f "$JAR"
  local csrf pw="$SMOKE_TMP/senha"
  # Senha lida de arquivo da pasta temporária (0700), fora da linha de comando do curl (EDU-205).
  (umask 077; printf '%s' "$2" >"$pw")
  csrf="$(curl -fsS -c "$JAR" -b "$JAR" "$BASE/api/auth/csrf" | sed -E 's/.*"csrfToken":"([^"]+)".*/\1/')"
  # sem o código, a senha certa não cria sessão
  curl -fsS -o /dev/null -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" --data-urlencode "email=$1" --data-urlencode "password@$pw" \
    --data-urlencode "callbackUrl=$BASE/"
  curl -fsS -b "$JAR" "$BASE/api/auth/session" | grep -q "\"name\"" && fail "login de $1 sem código não deveria valer"
  curl -fsS -o /dev/null -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" --data-urlencode "email=$1" --data-urlencode "password@$pw" \
    --data-urlencode "code=$SMOKE_CODE" --data-urlencode "callbackUrl=$BASE/"
  rm -f "$pw"
  curl -fsS -b "$JAR" "$BASE/api/auth/session" | grep -q "\"name\":\"$3\"" || fail "login de $1 falhou"
  [ "$(curl -s -o /dev/null -w '%{http_code}' -b "$JAR" "$BASE/")" = 200 ] || fail "home não abriu para $1"
  echo "✓ login de $3"
}

step "Logins"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")" = 307 ] || fail "home sem sessão deveria redirecionar para /login"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/privacy")" = 200 ] || fail "/privacy deveria abrir sem sessão"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/privacy/x")" = 307 ] || fail "/privacy/x sem sessão deveria redirecionar para /login"
login "$SEED_USER1_EMAIL" "$SEED_USER1_PASSWORD" "$SEED_USER1_NAME"
login "$SEED_USER2_EMAIL" "$SEED_USER2_PASSWORD" "$SEED_USER2_NAME"
central_audit="$(docker compose exec -T backup psql -d finah_central -X -q -tA -v ON_ERROR_STOP=1 -c "select count(*) from account_audit where after->>'mfa' = 'recovery_code_used'")"
[ "$central_audit" = 2 ] || fail "esperava 2 registros em account_audit após os 2 logins (encontrei: $central_audit)"
users_left="$(docker compose exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "select count(*) from users where cardinality(recovery_code_hashes) = 1")"
[ "$users_left" = 2 ] || fail "login pelo central não deveria mexer em users (intocados: $users_left)"

step "PWA"
curl -fsS "$BASE/manifest.webmanifest" | grep -q '"display":"standalone"' || fail "manifest inválido"
for f in icon-192.png icon-512.png maskable-512.png; do
  curl -fsS -o /dev/null "$BASE/icons/$f" || fail "ícone $f ausente"
done
curl -fsS -o /dev/null "$BASE/sw.js" || fail "service worker ausente"
echo "✓ manifest, ícones e service worker"

step "Worker"
for i in $(seq 1 15); do
  docker compose logs worker 2>/dev/null | grep -q 'pg-boss iniciado' && break
  [ "$i" = 15 ] && fail "worker não iniciou"
  sleep 2
done
echo "✓ worker no ar"

step "Healthchecks (worker com heartbeat em /ops-status/worker; provisioner com arquivo de estado)"
for i in $(seq 1 45); do
  bad="$(docker compose ps --format '{{.Service}} {{.State}} {{.Health}}' | awk '$2 != "running" || $3 == "starting" || $3 == "unhealthy"')"
  [ -z "$bad" ] && break
  [ "$i" = 45 ] && fail "containers não ficaram saudáveis: $bad"
  sleep 4
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q worker)")" = healthy ] || fail "worker sem healthcheck saudável"
echo "✓ worker healthy"
# O provisioner não serve HTTP: o healthcheck dele é a idade do arquivo de estado, não o da imagem (porta 3000).
[ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q provisioner)")" = healthy ] \
  || fail "provisioner sem healthcheck saudável"
echo "✓ provisioner healthy"

step "Papéis de menor privilégio (app e worker sem superusuário; rolsuper=false)"
migrate_cid="$(docker compose ps -a -q migrate | head -n 1)"
[ -n "$migrate_cid" ] || fail "container migrate não encontrado"
[ "$(docker inspect -f '{{.State.ExitCode}}' "$migrate_cid")" = 0 ] || fail "migrate não terminou com exit=0"
for svc in app worker; do
  svc_env="$(docker compose exec -T "$svc" env)"
  grep -q '^POSTGRES_PASSWORD=' <<<"$svc_env" && fail "$svc não deveria ter POSTGRES_PASSWORD no ambiente"
  grep -q '^FINAH_PROVISIONER_DB_PASSWORD=' <<<"$svc_env" && fail "$svc não deveria ter FINAH_PROVISIONER_DB_PASSWORD no ambiente"
  grep -Fqf <(printf '%s\n' "$PG_PASS") <<<"$svc_env" && fail "$svc não deveria ter a senha do superusuário no ambiente"
  grep -Fqf <(printf '%s\n' "$PROV_DB_PASS") <<<"$svc_env" && fail "$svc não deveria ter a senha do provisioner no ambiente"
  svc_url="$(docker compose exec -T "$svc" sh -c 'printf %s "$DATABASE_URL"')"
  [ -n "$svc_url" ] || fail "$svc sem DATABASE_URL"
  role_check="$(CHECK_DB_URL="$svc_url" docker compose exec -T -e CHECK_DB_URL backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "select current_user || '\''|'\'' || rolsuper from pg_roles where rolname = current_user"')"
  [ "$role_check" = "finah_app|false" ] || fail "$svc conectou como '$role_check' (esperado: finah_app|false)"
  svc_central_url="$(docker compose exec -T "$svc" sh -c 'printf %s "$CENTRAL_DATABASE_URL"')"
  [ -n "$svc_central_url" ] || fail "$svc sem CENTRAL_DATABASE_URL"
  central_role_check="$(CHECK_DB_URL="$svc_central_url" docker compose exec -T -e CHECK_DB_URL backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "select current_user || '\''|'\'' || current_database() || '\''|'\'' || rolsuper from pg_roles where rolname = current_user"')"
  [ "$central_role_check" = "finah_app|finah_central|false" ] || fail "$svc conectou no central como '$central_role_check' (esperado: finah_app|finah_central|false)"
done
app_url="$(docker compose exec -T app sh -c 'printf %s "$DATABASE_URL"')"
if CHECK_DB_URL="$app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -v ON_ERROR_STOP=1 -c "create table _smoke_proibido (id int)"' >/dev/null 2>&1; then
  fail "finah_app no container app conseguiu rodar CREATE TABLE"
fi
if CHECK_DB_URL="$app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -v ON_ERROR_STOP=1 -c "update audit_log set action = action where false"' >/dev/null 2>&1; then
  fail "finah_app no container app conseguiu rodar UPDATE em audit_log"
fi
curl -fsS "$BASE/api/health" >/dev/null
super_conns="$(docker compose exec -T backup psql -d postgres -X -q -tA -v ON_ERROR_STOP=1 -c "select count(*) from pg_stat_activity a join pg_roles r on r.rolname = a.usename where a.datname = '${PG_DB}' and r.rolsuper")"
app_conns="$(docker compose exec -T backup psql -d postgres -X -q -tA -v ON_ERROR_STOP=1 -c "select count(*) from pg_stat_activity where datname = '${PG_DB}' and usename = 'finah_app'")"
[ "$super_conns" = 0 ] || fail "encontrei $super_conns conexão(ões) de superusuário ativas em $PG_DB"
[ "${app_conns:-0}" -ge 1 ] || fail "esperava conexões ativas de finah_app em $PG_DB (encontrei: $app_conns)"
echo "✓ app e worker sem senhas privilegiadas, conectados como finah_app (rolsuper=f, DDL e UPDATE audit_log recusados, pg_stat_activity limpo)"

step "Banco central (EDU-80): criado pelo migrate e CONNECT só para quem precisa"
psql_super() { docker compose exec -T backup psql -d postgres -X -q -tA -v ON_ERROR_STOP=1 -c "$1"; }
connect_list() { psql_super "select datname from pg_database where datallowconn and has_database_privilege('$1', oid, 'CONNECT')" | LC_ALL=C sort | paste -sd, -; }
[ "$(connect_list public)" = "" ] || fail "PUBLIC ainda tem CONNECT em: $(connect_list public)"
[ "$(connect_list finah_admin)" = finah_central ] || fail "finah_admin deveria ter CONNECT só no finah_central (tem: $(connect_list finah_admin))"
[ "$(connect_list finah_app)" = "$(printf '%s\n' finah_central "$PG_DB" | LC_ALL=C sort | paste -sd, -)" ] \
  || fail "finah_app deveria ter CONNECT só em $PG_DB e finah_central (tem: $(connect_list finah_app))"
central_temp="$(psql_super "select r from unnest(array['public','finah_app','finah_admin','finah_provisioner']) r where has_database_privilege(r, 'finah_central', 'TEMPORARY')" | paste -sd, -)"
[ -z "$central_temp" ] || fail "TEMP no finah_central para: $central_temp"
central_sql="$(ls drizzle-central/*.sql | wc -l | tr -d ' ')"
central_applied="$(docker compose exec -T backup psql -d finah_central -X -q -tA -v ON_ERROR_STOP=1 -c 'select count(*) from drizzle.__drizzle_migrations')"
[ "$central_applied" = "$central_sql" ] || fail "central com $central_applied migrações aplicadas (esperado: $central_sql)"
if CHECK_DB_URL="${app_url%/*}/postgres" docker compose exec -T -e CHECK_DB_URL backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -c "select 1"' >/dev/null 2>&1; then
  fail "finah_app conseguiu conectar no banco postgres"
fi
echo "✓ central com $central_applied migrações e sem TEMP; PUBLIC sem CONNECT em banco nenhum; finah_admin só no central; finah_app sem o banco postgres"

step "Serviço backfill em perfil próprio (EDU-81/82): fora do up, sem POSTGRES_PASSWORD/AUTH_SECRET e fechado por backfill_closed"
docker compose config --services | grep -qx backfill && fail "serviço backfill não deveria aparecer sem --profile backfill"
docker compose --profile backfill config --services | grep -qx backfill || fail "serviço backfill ausente com --profile backfill"
backfill_env="$(docker compose --profile backfill run --rm --no-deps --entrypoint env backfill)"
grep -q '^POSTGRES_PASSWORD=' <<<"$backfill_env" && fail "backfill não deveria ter POSTGRES_PASSWORD no ambiente"
grep -q '^AUTH_SECRET=' <<<"$backfill_env" && fail "backfill não deveria ter AUTH_SECRET no ambiente"
grep -Fqf <(printf '%s\n' "$PG_PASS") <<<"$backfill_env" && fail "backfill não deveria ter a senha do superusuário no ambiente"
closed_rc=0
closed_out="$(docker compose --profile backfill run --rm --no-deps backfill 2>&1)" || closed_rc=$?
[ "$closed_rc" = 1 ] || fail "backfill com backfill_closed deveria sair com 1 (saiu com $closed_rc): $closed_out"
grep -q 'backfill_closed' <<<"$closed_out" || fail "backfill com backfill_closed deveria citar a marca: $closed_out"
conferir_rc=0
conferir_out="$(docker compose --profile backfill run --rm --no-deps backfill --conferir 2>&1)" || conferir_rc=$?
[ "$conferir_rc" = 1 ] || fail "backfill --conferir após login no central deveria sair com 1 (saiu com $conferir_rc): $conferir_out"
grep -q 'DIFERENTE' <<<"$conferir_out" || fail "backfill --conferir após login no central deveria imprimir DIFERENTE: $conferir_out"
for secret in "$SEED_USER1_EMAIL" "$SEED_USER2_EMAIL" "$PG_PASS" "$APP_DB_PASS" "$PROV_DB_PASS"; do
  grep -Fqf <(printf '%s\n' "$secret") <<<"$conferir_out" && fail "backfill --conferir vazou valor sensível na saída"
done
echo "✓ backfill fora do up, sem POSTGRES_PASSWORD/AUTH_SECRET, recusado por backfill_closed e --conferir sem vazar valores"

# ops_health <token|-> → imprime "<código HTTP> <corpo>"; "-" = sem cabeçalho Authorization
ops_health() {
  local out
  out="$(mktemp -p "$SMOKE_TMP")"
  if [ "$1" = - ]; then
    code="$(curl -s -o "$out" -w '%{http_code}' "$BASE/api/health/ops")"
  else
    # Cabeçalho lido de arquivo temporário da pasta do smoke (apagada no trap).
    local hdr
    hdr="$(mktemp -p "$SMOKE_TMP")"
    printf 'Authorization: Bearer %s\n' "$1" >"$hdr"
    code="$(curl -s -o "$out" -w '%{http_code}' -H @"$hdr" "$BASE/api/health/ops")"
    rm -f "$hdr"
  fi
  printf '%s %s' "$code" "$(cat "$out")"
  rm -f "$out"
}

step "GET /api/health/ops antes do backup (token e worker → volume → app)"
r="$(ops_health -)"; [ "${r%% *}" = 401 ] || fail "sem token deveria dar 401: $r"
r="$(ops_health errado)"; [ "${r%% *}" = 401 ] || fail "token errado deveria dar 401: $r"
# O worker dispara a geração de fixos e benefícios ao subir: espera, com limite (~60 s), ela aparecer como ok.
# Intervalo de 4 s para ficar longe do limite de 30 pedidos por minuto da rota.
for i in $(seq 1 15); do
  r="$(ops_health "$OPS_HEALTH_TOKEN")"
  grep -q '"jobs":{"ok":true,"status":"ok"' <<<"$r" && break
  [ "$i" = 15 ] && fail "a 1ª geração de fixos e benefícios deveria aparecer como ok (não vale missing): $r"
  sleep 4
done
[ "${r%% *}" = 503 ] || fail "sem backup ainda deveria dar 503: $r"
echo "$r" | grep -q '"worker":{"ok":true' || fail "o app não viu o heartbeat do worker em /ops-status: $r"
echo "$r" | grep -q '"backup":{"ok":false,"status":"missing"' || fail "o backup deveria aparecer como missing antes do 1º backup: $r"
echo "✓ 401 sem token/token errado; geração ok; 503 com worker ok e backup ausente"

step "Log de erro do banco no formato enxuto (terse)"
# Uma regra que já existe (valor > 0) recusa uma linha fictícia com um marcador. O marcador vai como parâmetro
# (\bind), fora do texto do SQL. Nada é gravado, então as contagens do backup não mudam.
[ "$(docker compose exec -T backup psql -tAc 'show log_error_verbosity')" = terse ] \
  || fail "o banco deveria subir com log_error_verbosity=terse"
marker="MARCADOR-FICTICIO-$$"
docker compose exec -T backup psql -q >/dev/null 2>&1 <<SQL || true
insert into recurring_templates
  (type, direction, description, category_id, expected_amount_cents, day_of_month, payment_method,
   bank_account_id, start_month, created_by_user_id)
values ('FIXED', 'EXPENSE', \$1, gen_random_uuid(), -1, 10, 'BOLETO', gen_random_uuid(), '2026-10-01',
        gen_random_uuid()) \\bind '$marker' \\g
SQL
# Prova positiva antes da negativa: o erro tem que estar no log antes de procurar o marcador.
# (log lido para uma variável: com pipefail, `logs | grep -q` pode falhar por SIGPIPE mesmo achando)
for i in $(seq 1 40); do
  dblog="$(docker compose logs db 2>&1 || true)"
  grep -q 'recurring_amount_positive' <<<"$dblog" && break
  [ "$i" = 40 ] && fail "o nome da regra recusada não apareceu no log do banco"
  sleep 0.5
done
grep -q -- "$marker" <<<"$dblog" && fail "o log do banco deveria estar no formato enxuto (o marcador apareceu)"
echo "✓ log do banco enxuto: só a regra recusada (terse)"

# Backup pelo script real do deploy (EDU-196), mandado pela entrada padrão como no deploy.yml: o resumo tem só o total e
# o código, e o detalhe chega ao registro do contêiner backup. Só valem as linhas que entraram no registro depois do
# início. Se algo falta, diz o quê, sem mostrar o registro nem o resumo: por isso não usa o `fail`, que mostra o log.
registro_do_backup() { docker compose logs --no-log-prefix backup 2>/dev/null; }
backup_do_deploy() {
  local antes novas resumo total faltou codigo=0
  recusa() { printf '✗ backup do deploy: %s\n' "$*" >&2; exit 1; }
  antes="$(registro_do_backup | wc -l)" || recusa "não consegui ler o registro do contêiner"
  resumo="$(bash -s -- "$PWD" <"$(dirname "$0")/backup-deploy.sh" 2>&1)" || codigo=$?
  [ "$codigo" = 0 ] || recusa "saiu com $codigo"
  total='[backup] ok (2 banco(s))' # Família 1 e central
  [ "$resumo" = "$total"$'\n''[backup] código 0' ] || recusa "o resumo deveria ter só o total de 2 bancos e o código"
  for _ in $(seq 1 20); do # o Docker pode demorar um pouco para gravar o registro
    novas="$(registro_do_backup | tail -n "+$((antes + 1))")" || recusa "não consegui ler o registro do contêiner"
    faltou=''
    grep -qE "^\[backup\] .* gerando .* \($PG_DB\)$" <<<"$novas" || faltou="$faltou; início da Família 1"
    grep -qE "^\[backup\] ok $PG_DB \(" <<<"$novas" || faltou="$faltou; fim da Família 1"
    grep -qE '^\[backup\] .* gerando .* \(finah_central\)$' <<<"$novas" || faltou="$faltou; início do central"
    grep -qE '^\[backup\] ok finah_central \(' <<<"$novas" || faltou="$faltou; fim do central"
    grep -qxF "$total" <<<"$novas" || faltou="$faltou; total"
    [ -z "$faltou" ] && break
    sleep 0.5
  done
  [ -z "$faltou" ] || recusa "não chegou ao registro do contêiner: ${faltou#; }"
  echo "✓ backup pelo script do deploy: resumo só com total e código, detalhe no registro do contêiner"
}

step "Backup e restore num banco limpo (Família 1 e central em pastas separadas + C3)"
hh1_id="$(docker compose exec -T backup psql -d finah_central -X -q -tA -v ON_ERROR_STOP=1 -c \
  "insert into households (db_name, status) values ('$PG_DB', 'active') on conflict (db_name) do update set status = 'active' returning id")"
[ -n "$hh1_id" ] || fail "não consegui obter o household_id da Família 1"
# Backup legado na raiz permanece intacto após a migração para pastas separadas.
docker compose exec -T backup sh -ec 'umask 077; mkdir -p /backups/daily; echo legado > /backups/daily/finah-20250101-030000.dump'
backup_do_deploy
docker compose exec -T backup sh -ec "
  ls -1 /backups/central/daily/finah_central-*.dump >/dev/null
  ls -1 /backups/central/daily/finah_central-*.retrato >/dev/null
  ls -1 /backups/households/'$hh1_id'/daily/'$PG_DB'-*.dump >/dev/null
  ls -1 /backups/households/'$hh1_id'/daily/'$PG_DB'-*.retrato >/dev/null
  test -f /backups/daily/finah-20250101-030000.dump
  [ \"\$(stat -c '%a' /backups/central)\" = 700 ]
  [ \"\$(stat -c '%a' /backups/households/'$hh1_id')\" = 700 ]
  [ \"\$(stat -c '%a' \$(ls -1t /backups/central/daily/finah_central-*.dump | head -n 1))\" = 600 ]
  [ \"\$(stat -c '%a' \$(ls -1t /backups/households/'$hh1_id'/daily/'$PG_DB'-*.dump | head -n 1))\" = 600 ]
" || fail "backup.sh não gerou dumps/retratos com permissões corretas nas pastas separadas"
docker compose exec -T backup restore.sh latest finah_restore_check
docker compose exec -T backup restore.sh "latest:$hh1_id" finah_uuid_restore_check
docker compose exec -T backup restore.sh latest:finah_central finah_central_restore_check
fechado() { # fechado <banco>: PUBLIC e finah_admin não entram nem criam temporária/objetos (C3)
  [ "$(docker compose exec -T backup psql -d postgres -tAc "select has_database_privilege('public', '$1', 'CONNECT') or has_database_privilege('public', '$1', 'TEMPORARY') or has_database_privilege('public', '$1', 'CREATE') or has_database_privilege('finah_admin', '$1', 'CONNECT') or has_database_privilege('finah_admin', '$1', 'TEMPORARY') or has_database_privilege('finah_admin', '$1', 'CREATE')")" = f ] \
    || fail "o banco $1 ficou aberto para PUBLIC ou finah_admin"
}
fechado finah_restore_check
fechado finah_uuid_restore_check
fechado finah_central_restore_check
central_hh="$(docker compose exec -T backup psql -d finah_central_restore_check -tAc 'select count(*) from households')"
[ "$central_hh" = 1 ] || fail "households não voltou no restore do finah_central (esperado 1, veio: $central_hh)"
for alvo in postgres template1 finah_central 'Nome-Errado' 'x" y'; do
  docker compose exec -T backup restore.sh latest "$alvo" >/dev/null 2>&1 && fail "o restore aceitou o destino '$alvo'"
done
docker compose exec -T backup psql -d postgres -qc 'drop database finah_restore_check' -qc 'drop database finah_uuid_restore_check' -qc 'drop database finah_central_restore_check'
echo "✓ backup da Família 1 e do finah_central em pastas separadas (0700/0600), legado intacto, restaurados e fechados para PUBLIC e finah_admin"

step "Status do backup para a monitoria (volume ops_status)"
status="$(docker compose exec -T app cat /ops-status/backup/backup-status.json)" || fail "app não lê /ops-status/backup/backup-status.json"
echo "$status" | grep -q '"status":"ok"' || fail "backup-status.json não está ok: $status"
echo "$status" | grep -q '"offsite":"skipped"' || fail "off-site deveria estar skipped no smoke: $status"
docker compose exec -T app sh -c 'touch /ops-status/worker/x' 2>/dev/null && fail "o app não deveria gravar em /ops-status (montado só leitura)"
# Separação por dono: o worker (finah) só grava na sua subpasta; a do backup e a raiz são do root.
docker compose exec -T worker sh -c 'touch /ops-status/backup/x' 2>/dev/null && fail "o worker não deveria gravar em /ops-status/backup"
docker compose exec -T worker sh -c 'touch /ops-status/x' 2>/dev/null && fail "o worker não deveria gravar na raiz de /ops-status"
[ "$(docker compose exec -T backup stat -c '%a' /etc/backup.env)" = 600 ] || fail "/etc/backup.env deveria ser 0600"
echo "✓ backup-status.json ok; app só lê; worker não grava fora de /ops-status/worker; backup.env 0600"

# shellcheck source=scripts/smoke-provisioner.sh
. "$(dirname "$0")/smoke-provisioner.sh"
smoke_provisioner

step "GET /api/health/ops depois do backup"
r="$(ops_health "$OPS_HEALTH_TOKEN")"
[ "${r%% *}" = 200 ] || fail "depois do backup deveria dar 200: $r"
echo "$r" | grep -q '^200 {"ok":true' || fail "payload deveria ter ok:true: $r"
echo "$r" | grep -q '"jobs":{"ok":true,"status":"ok"' || fail "a geração de fixos e benefícios deveria estar ok: $r"
echo "$r" | grep -q '"provisioner":{"ok":true,"status":"ok"' || fail "o provisioner deveria estar ok em /api/health/ops: $r"
r="$(ops_health -)"; [ "${r%% *}" = 401 ] || fail "sem token deveria seguir 401: $r"
echo "✓ 200 com ok:true (worker + backup + provisioner → volume ops_status → app)"

step "Ensaio mensal de restauração: bom passa; corrompido, tabela a menos e saldo diferente falham"
sql() { docker compose exec -T backup psql -v ON_ERROR_STOP=1 -qtAc "$1"; }
ensaio() { docker compose exec -T backup ensaio.sh "$@" 2>&1; }
sem_banco() {
  [ "$(sql "select count(*) from pg_database where datname = 'finah_ensaio'")" = 0 ] || fail "o banco temporário do ensaio ficou para trás"
}
docker compose exec -T backup grep -q 'ensaio.sh' /etc/crontabs/root || fail "o ensaio não está agendado"
# Prova C3 no Postgres real: criar_banco_fechado bloqueia PUBLIC e finah_admin; conceder CONNECT a qualquer um faz banco_fechado falhar.
docker compose exec -T backup sh -ec '
  . /usr/local/bin/banco-novo.sh
  psql -X -q -d postgres -c "drop database if exists finah_ensaio_c3 with (force)"
  criar_banco_fechado finah_ensaio_c3
  banco_fechado finah_ensaio_c3
  psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "grant connect on database finah_ensaio_c3 to finah_admin"
  if banco_fechado finah_ensaio_c3; then echo "ERRO: banco_fechado aceitou CONNECT de finah_admin" >&2; exit 1; fi
  psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "revoke all on database finah_ensaio_c3 from finah_admin"
  banco_fechado finah_ensaio_c3
  psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "grant connect on database finah_ensaio_c3 to public"
  if banco_fechado finah_ensaio_c3; then echo "ERRO: banco_fechado aceitou CONNECT de PUBLIC" >&2; exit 1; fi
  psql -X -q -d postgres -c "drop database if exists finah_ensaio_c3 with (force)"
' || fail "conferência de banco temporário fechado para PUBLIC e finah_admin falhou"
# Conta fictícia com um saldo fácil de achar: ele não pode aparecer em log nenhum do ensaio.
sql "insert into bank_accounts (name, opening_balance_cents, opening_balance_date) values ('Conta do ensaio', 987654321, '2026-01-01')"
docker compose exec -T backup backup.sh
dump="$(docker compose exec -T backup sh -c "ls -1t /backups/households/$hh1_id/daily/${PG_DB}-*.dump | head -n 1")"
central_dump="$(docker compose exec -T backup sh -c 'ls -1t /backups/central/daily/finah_central-*.dump | head -n 1')"
[ -n "$central_dump" ] || fail "nenhum dump do finah_central encontrado para o ensaio"
sql "update bank_accounts set opening_balance_cents = 987654326 where name = 'Conta do ensaio'" # depois do backup
saida="$(ensaio)" || fail "o ensaio de um backup bom deveria passar: $saida"
echo "$saida"
grep -q 'finah_central tabelas: [1-9][0-9]* conferidas, passou' <<<"$saida" || fail "o ensaio deveria conferir as tabelas do finah_central"
grep -q 'saldos: [1-9][0-9]* conferidos, passou' <<<"$saida" || fail "o ensaio deveria conferir saldos"
grep -q 98765432 <<<"$saida" && fail "o log do ensaio mostrou saldo"
sem_banco
status="$(docker compose exec -T app cat /ops-status/backup/restore-drill.json)" || fail "app não lê restore-drill.json"
grep -Eq '^\{"status":"ok","timestamp":[0-9]+\}$' <<<"$status" || fail "restore-drill.json deveria ter só resultado e horário: $status"
r="$(ops_health "$OPS_HEALTH_TOKEN")"
grep -q '"restore":{"ok":true,"status":"ok"' <<<"$r" || fail "a monitoria deveria ver o ensaio ok: $r"

# Arquivos ruins, cada um ao lado do retrato bom (Família 1 e central).
docker compose exec -T backup sh -ec "
  mkdir -p /tmp/ruins
  for n in corrompido semtabela saldo; do cp '${dump%.dump}.retrato' /tmp/ruins/\$n.retrato; done
  cp '${central_dump%.dump}.retrato' /tmp/ruins/central_semtabela.retrato
  head -c 4000 '$dump' > /tmp/ruins/corrompido.dump
  pg_dump -Fc --exclude-table=public.audit_log -f /tmp/ruins/semtabela.dump
  pg_dump -Fc -f /tmp/ruins/saldo.dump
  pg_dump -d finah_central -Fc --exclude-table=public.admin_audit -f /tmp/ruins/central_semtabela.dump
"
falha() { # falha <arquivo> <trecho esperado no log>
  saida="$(ensaio "$1")" && fail "o ensaio de $1 deveria falhar: $saida"
  grep -q "$2" <<<"$saida" || fail "o ensaio de $1 falhou por outro motivo: $saida"
  grep -q 98765432 <<<"$saida" && fail "o log do ensaio mostrou saldo"
  sem_banco
}
falha /tmp/ruins/corrompido.dump 'não restaurou'
falha /tmp/ruins/semtabela.dump 'public.audit_log: .*tabela ausente'
falha /tmp/ruins/saldo.dump 'saldos: .* 1 diferentes'
falha /tmp/ruins/central_semtabela.dump 'public.admin_audit: .*tabela ausente'
r="$(ops_health "$OPS_HEALTH_TOKEN")"
[ "${r%% *}" = 503 ] || fail "ensaio com falha deveria dar 503: $r"
grep -q '"restore":{"ok":false,"status":"failed"' <<<"$r" || fail "a monitoria deveria ver o ensaio com falha: $r"
saida="$(docker compose exec -T -e DRILL_RESERVE_MB=99999999 backup ensaio.sh 2>&1)" && fail "sem espaço o ensaio não deveria começar"
grep -q 'sem espaço em disco' <<<"$saida" || fail "sem espaço, falhou por outro motivo: $saida"
saida="$(ensaio "$dump")" || fail "o ensaio do backup bom deveria voltar a passar: $saida"
docker compose exec -T backup rm -rf /tmp/ruins
sem_banco
# O saldo também não pode ter ido para o log do Postgres. Lê tudo antes de procurar (grep -q num pipe com pipefail
# esconderia o achado) e confere que o log veio mesmo.
log_db="$(docker compose logs db 2>&1)"
grep -q 'ready to accept connections' <<<"$log_db" || fail "não consegui ler o log do Postgres"
grep -q 98765432 <<<"$log_db" && fail "o log do Postgres mostrou saldo"
echo "✓ ensaio: bom passa; corrompido, tabela a menos, saldo diferente e disco cheio falham; banco temporário apagado"

step "Cópia off-site: envio certo e envio que falha (age e rclone de verdade, sem sair do container)"
for svc in app worker; do
  docker compose exec -T "$svc" sh -c 'command -v rclone >/dev/null 2>&1 || test -e /config/rclone' \
    && fail "$svc não deveria ter rclone nem /config/rclone"
done
# Chaves de teste: nascem aqui, só dentro do contêiner, e são apagadas depois do restore. Nunca vão para o log.
docker compose exec -T backup sh -c 'umask 077; age-keygen -o /tmp/chave-teste 2>/dev/null && age-keygen -o /tmp/chave-errada 2>/dev/null'
key="$(docker compose exec -T backup age-keygen -y /tmp/chave-teste)"
offsite_backup() { docker compose exec -T -e BACKUP_AGE_RECIPIENT="$key" -e RCLONE_REMOTE="$1" backup backup.sh; }
offsite_backup /tmp/offsite-smoke || fail "o backup com cópia off-site deveria terminar bem"
enc="$(docker compose exec -T backup sh -c "ls -1t /tmp/offsite-smoke/households/$hh1_id/daily/${PG_DB}-*.dump.age | head -n 1")" || fail "a cópia cifrada da Família 1 não chegou ao destino"
enc_central="$(docker compose exec -T backup sh -c 'ls -1t /tmp/offsite-smoke/central/daily/finah_central-*.dump.age | head -n 1')" || fail "a cópia cifrada do finah_central não chegou ao destino"
vaza_offsite="$(docker compose exec -T backup sh -c 'find /tmp/offsite-smoke -type f ! -name "*.dump.age"')"
[ -z "$vaza_offsite" ] || fail "arquivo indevido na cópia off-site (só .dump.age é permitido): $vaza_offsite"

# Restaura os arquivos que chegaram ao destino, com o mesmo restore.sh do uso real.
restore_cifrado() { docker compose exec -T -e AGE_IDENTITY="$1" backup restore.sh "$enc" finah_restore_cifrado; }
saida="$(restore_cifrado /tmp/chave-errada 2>&1)" && fail "a cópia cifrada abriu com a chave errada"
echo "$saida" | grep -q 'no identity matched' || fail "com a chave errada o restore falhou por outro motivo: $saida"
bancos="$(docker compose exec -T backup psql -d postgres -tAc "select count(*) from pg_database where datname = 'finah_restore_cifrado'")"
[ "$bancos" = 0 ] || fail "com a chave errada nenhum banco deveria ser criado"
restore_cifrado /tmp/chave-teste || fail "a cópia cifrada não restaurou com as mesmas contagens"
fechado finah_restore_cifrado
usuarios="$(docker compose exec -T backup psql -d finah_restore_cifrado -tAc 'select count(*) from users')"
[ "$usuarios" = 2 ] || fail "os dados do seed não voltaram da cópia cifrada"
docker compose exec -T -e AGE_IDENTITY=/tmp/chave-teste backup restore.sh "$enc_central" finah_central_restore_cifrado \
  || fail "a cópia cifrada do finah_central não restaurou com as mesmas contagens"
fechado finah_central_restore_cifrado
central_hh="$(docker compose exec -T backup psql -d finah_central_restore_cifrado -tAc 'select count(*) from households')"
[ "$central_hh" = 1 ] || fail "households não voltou da cópia cifrada do finah_central (esperado 1, veio: $central_hh)"
docker compose exec -T backup psql -d postgres -qc 'drop database finah_restore_cifrado' -qc 'drop database finah_central_restore_cifrado'
docker compose exec -T backup rm -f /tmp/chave-teste /tmp/chave-errada
echo "✓ cópias cifradas da Família 1 e do finah_central restauradas com as mesmas contagens; chave errada não abre"

# Chave pública que não serve: as cópias locais saem, nada é cifrado nem enviado e o código é 1 (o deploy para).
chave_recusada() { # chave_recusada <chave> <mensagem esperada> <caso>
  docker compose exec -T backup sh -c 'touch /tmp/antes; sleep 1' # o find do busybox compara por segundo
  code=0; saida="$(key="$1" offsite_backup /tmp/offsite-chave-ruim 2>&1)" || code=$?
  [ "$code" = 1 ] || fail "$3 deveria sair com 1 (o deploy depende disso): $code"
  grep -q "$2" <<<"$saida" || fail "$3: falhou por outro motivo: $saida"
  docker compose exec -T backup sh -ec "
    [ \"\$(find /backups/central/daily /backups/households/'$hh1_id'/daily -name '*.dump' -newer /tmp/antes | wc -l)\" = 2 ]
    [ -z \"\$(find /backups/offsite -type f -newer /tmp/antes)\" ]
    [ ! -e /tmp/offsite-chave-ruim ]
  " || fail "$3: deveria haver cópia local dos dois bancos e nenhuma cópia cifrada ou enviada"
  echo "✓ $3 = 1, com as cópias locais prontas e nada enviado"
}
chave_recusada Valor-Inventado 'ERRO: BACKUP_AGE_RECIPIENT fora do formato' "chave pública fora do formato"
grep -q 'Valor-Inventado' <<<"$saida" && fail "o backup mostrou o valor recebido"
# Formato certo com um caractere trocado: quem recusa é o age.
case "$key" in *q) chave_ruim="${key%?}p" ;; *) chave_ruim="${key%?}q" ;; esac
chave_recusada "$chave_ruim" 'ERRO: a cifra de .* falhou' "chave pública inválida"
# Retenção remota no rclone real (EDU-93 / C13): 1 cópia < 48 h (+ semanal no domingo) + 9 antigas (> 60 d) → mantém 7 e apaga excedentes; legado na raiz intacto.
docker compose exec -T backup sh -ec '
  find /tmp/offsite-smoke/central /backups/offsite/central -type f -delete 2>/dev/null || true
  mkdir -p /tmp/offsite-smoke/central/daily /tmp/offsite-smoke/daily
  for i in 1 2 3 4 5 6 7 8 9; do
    f="/tmp/offsite-smoke/central/daily/finah_central-2025010${i}-030000.dump.age"
    printf "old-%s\n" "$i" > "$f"
    touch -d "2025-01-0${i} 03:00:00" "$f"
  done
  printf "legado-raiz\n" > /tmp/offsite-smoke/daily/finah-20250101-030000.dump.age
  touch -d "2025-01-01 03:00:00" /tmp/offsite-smoke/daily/finah-20250101-030000.dump.age
'
saida_ret="$(offsite_backup /tmp/offsite-smoke 2>&1)" || fail "retenção remota com rclone real falhou: $saida_ret"
esperado_apagados=3 # 1 nome novo + 9 antigos; a semanal de domingo repete o nome da diária
echo "$saida_ret" | grep -q "retenção remota central: ${esperado_apagados} arquivo(s) apagado(s)" \
  || fail "contagem da retenção remota não apareceu no log (esperado $esperado_apagados): $saida_ret"
restantes="$(docker compose exec -T backup sh -c 'find /tmp/offsite-smoke/central -type f -name "*.dump.age" | sed "s|.*/||" | sort -u | wc -l')"
[ "$restantes" = 7 ] || fail "retenção remota deveria manter 7 cópias em central (veio: $restantes)"
docker compose exec -T backup test -f /tmp/offsite-smoke/daily/finah-20250101-030000.dump.age \
  || fail "retenção remota tocou arquivo legado na raiz"
docker compose exec -T -e BACKUP_AGE_RECIPIENT="$key" -e RCLONE_REMOTE=/tmp/offsite-smoke -e REMOTE_RETENTION_DAYS=13 \
  backup backup.sh >/dev/null 2>&1 && fail "REMOTE_RETENTION_DAYS=13 deveria ser recusado"
docker compose exec -T backup rm -rf /tmp/offsite-smoke
echo "✓ retenção remota no rclone real: manteve 7 cópias, apagou ${esperado_apagados} antigas, preservou legado na raiz e recusou < 14 dias"

code=0; offsite_backup remoto-inexistente:backups || code=$?
[ "$code" = 75 ] || fail "falha só no envio deveria sair com 75 (o deploy depende disso): $code"
r="$(ops_health "$OPS_HEALTH_TOKEN")"
[ "${r%% *}" = 503 ] || fail "com o envio falhando, a monitoria deveria ver 503: $r"
echo "$r" | grep -q '"offsite":"error"' || fail "a monitoria deveria ver offsite:error: $r"
echo "✓ envio certo = 0; falha só no envio = 75, com offsite:error na monitoria"

. scripts/smoke/duas-familias.sh
. scripts/smoke/copia-segunda-familia.sh

printf '\n✓ Smoke test completo\n'
