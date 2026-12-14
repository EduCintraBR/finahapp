#!/usr/bin/env bash
# Smoke test da stack Docker do zero, cobrindo os critérios de pronto da Fase 1:
#   sobe tudo → seed → os dois logins funcionam → manifest/ícones do PWA → worker no ar
#   → backup → restore num banco limpo com as mesmas contagens (do dump local e da cópia cifrada)
#   → ensaio mensal de restauração (docker/backup/ensaio.sh), passando e falhando.
#
# Uso: scripts/compose-smoke.sh            (precisa de um .env; o CI gera um de teste)
#      KEEP=1 scripts/compose-smoke.sh     (não derruba a stack no final)
set -euo pipefail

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

APP_PORT="$(envget APP_PORT)"
OPS_HEALTH_TOKEN="$(envget OPS_HEALTH_TOKEN)"
# O app exige pelo menos 32 caracteres (token curto = 401 para todos).
[ "${#OPS_HEALTH_TOKEN}" -ge 32 ] || { echo "✗ defina OPS_HEALTH_TOKEN com 32+ caracteres no .env de teste (ex.: openssl rand -hex 32)" >&2; exit 1; }
BASE="${BASE_URL:-http://127.0.0.1:${APP_PORT:-3000}}"
JAR="$(mktemp)"
trap 'rm -f "$JAR"; docker rmi -f finah-seed-smoke:local >/dev/null 2>&1 || true; [ "${KEEP:-0}" = 1 ] || docker compose down -v --remove-orphans >/dev/null 2>&1 || true' EXIT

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

step "Seed (fora da imagem de produção; roda pelo estágio build em dev)"
docker compose exec -T app sh -c 'test ! -e /app/dist/seed.mjs && test ! -e /app/dist/seed.mjs.map' \
  || fail "dist/seed.mjs não deveria estar na imagem de produção"
SEED_DATABASE_URL="postgres://${PG_USER}:${PG_PASS}@db:5432/${PG_DB}"
docker build --target build -q -t finah-seed-smoke:local . >/dev/null
# Prova que o seed se recusa a rodar com NODE_ENV=production antes de conectar: sai com 1 e a mensagem é a da guarda
# (qualquer outra falha, como imagem quebrada ou erro de conexão, não conta como recusa).
seed_rc=0
seed_err="$(docker run --rm --network "container:$(docker compose ps -q app)" \
  -e NODE_ENV=production -e DATABASE_URL="$SEED_DATABASE_URL" \
  finah-seed-smoke:local node dist/seed.mjs 2>&1 >/dev/null)" || seed_rc=$?
[ "$seed_rc" = 1 ] || fail "seed com NODE_ENV=production deveria sair com 1 (saiu com $seed_rc)"
case "$seed_err" in
  *'O seed só roda com NODE_ENV=development ou NODE_ENV=test (recebido: NODE_ENV="production")'*) ;;
  *) fail "seed com NODE_ENV=production falhou sem a mensagem de recusa da guarda" ;;
esac
case "$seed_err" in
  *'[seed] falhou'*) fail "seed com NODE_ENV=production tentou conectar antes de recusar" ;;
esac
docker run --rm --network "container:$(docker compose ps -q app)" \
  -e NODE_ENV=development \
  -e DATABASE_URL="$SEED_DATABASE_URL" \
  -e SEED_USER1_NAME="$SEED_USER1_NAME" \
  -e SEED_USER1_EMAIL="$SEED_USER1_EMAIL" \
  -e SEED_USER1_PASSWORD="$SEED_USER1_PASSWORD" \
  -e SEED_USER1_COLOR="$(envget SEED_USER1_COLOR)" \
  -e SEED_USER2_NAME="$SEED_USER2_NAME" \
  -e SEED_USER2_EMAIL="$SEED_USER2_EMAIL" \
  -e SEED_USER2_PASSWORD="$SEED_USER2_PASSWORD" \
  -e SEED_USER2_COLOR="$(envget SEED_USER2_COLOR)" \
  -e SEED_ACCOUNT_NAME="$(envget SEED_ACCOUNT_NAME)" \
  -e SEED_OPENING_BALANCE="$(envget SEED_OPENING_BALANCE)" \
  -e SEED_OPENING_BALANCE_DATE="$(envget SEED_OPENING_BALANCE_DATE)" \
  finah-seed-smoke:local node dist/seed.mjs
docker rmi -f finah-seed-smoke:local >/dev/null 2>&1 || true
echo "✓ seed ausente da imagem de produção, recusado em NODE_ENV=production e aplicado em dev"

# 2FA obrigatório (D64): ativa o 2FA dos dois usuários de teste com um código de recuperação conhecido
# (gravado no formato anterior dos códigos, que o app ainda aceita). O login abaixo usa senha + esse código.
SMOKE_CODE="smok-etst"
SMOKE_HASH="$(printf '%s' smoketst | sha256sum | cut -d' ' -f1)"
docker compose exec -T backup psql -v ON_ERROR_STOP=1 -qc \
  "update users set totp_enabled_at = now(), totp_secret = 'v1:smoke', recovery_code_hashes = array['$SMOKE_HASH']"

# EDU-82: login lê e grava no finah_central (a migração 0003 já fechou o backfill com backfill_closed).
# Popula o central com os mesmos 2 usuários fictícios do seed para validar o fluxo real de login da stack.
{
  printf "insert into households (id, db_name, status) values ('00000000-0000-4000-8000-000000000001', '%s', 'active') on conflict (id) do nothing;\n" "$PG_DB"
  docker compose exec -T backup psql -v ON_ERROR_STOP=1 -X -q -tA -c "
    select format(
      'insert into accounts (id, email, name, password_hash, totp_secret, totp_enabled_at, recovery_code_hashes, session_version, created_at) values (%L, %L, %L, %L, %L, %L, %L::text[], %s, %L);'
      || ' insert into memberships (account_id, household_id, role, joined_at) values (%L, ''00000000-0000-4000-8000-000000000001'', %L, %L);',
      id, lower(email), name, password_hash, totp_secret, totp_enabled_at, recovery_code_hashes, session_version, created_at,
      id, case when row_number() over (order by created_at asc, id asc) = 1 then 'titular' else 'conjuge' end, created_at
    ) from users order by created_at asc, id asc"
} | docker compose exec -T backup psql -d finah_central -v ON_ERROR_STOP=1 -X -q

login() { # login <email> <senha> <nome esperado>
  rm -f "$JAR"
  local csrf
  csrf="$(curl -fsS -c "$JAR" -b "$JAR" "$BASE/api/auth/csrf" | sed -E 's/.*"csrfToken":"([^"]+)".*/\1/')"
  # sem o código, a senha certa não cria sessão
  curl -fsS -o /dev/null -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" --data-urlencode "email=$1" --data-urlencode "password=$2" \
    --data-urlencode "callbackUrl=$BASE/"
  curl -fsS -b "$JAR" "$BASE/api/auth/session" | grep -q "\"name\"" && fail "login de $1 sem código não deveria valer"
  curl -fsS -o /dev/null -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" --data-urlencode "email=$1" --data-urlencode "password=$2" \
    --data-urlencode "code=$SMOKE_CODE" --data-urlencode "callbackUrl=$BASE/"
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

step "Healthchecks (worker com heartbeat em /ops-status/worker)"
for i in $(seq 1 45); do
  bad="$(docker compose ps --format '{{.Service}} {{.State}} {{.Health}}' | awk '$2 != "running" || $3 == "starting" || $3 == "unhealthy"')"
  [ -z "$bad" ] && break
  [ "$i" = 45 ] && fail "containers não ficaram saudáveis: $bad"
  sleep 4
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q worker)")" = healthy ] || fail "worker sem healthcheck saudável"
echo "✓ worker healthy"

step "Papéis de menor privilégio (app e worker sem superusuário; rolsuper=false)"
migrate_cid="$(docker compose ps -a -q migrate | head -n 1)"
[ -n "$migrate_cid" ] || fail "container migrate não encontrado"
[ "$(docker inspect -f '{{.State.ExitCode}}' "$migrate_cid")" = 0 ] || fail "migrate não terminou com exit=0"
for svc in app worker; do
  svc_env="$(docker compose exec -T "$svc" env)"
  grep -q '^POSTGRES_PASSWORD=' <<<"$svc_env" && fail "$svc não deveria ter POSTGRES_PASSWORD no ambiente"
  grep -q '^FINAH_PROVISIONER_DB_PASSWORD=' <<<"$svc_env" && fail "$svc não deveria ter FINAH_PROVISIONER_DB_PASSWORD no ambiente"
  grep -Fq -- "$PG_PASS" <<<"$svc_env" && fail "$svc não deveria ter a senha do superusuário no ambiente"
  grep -Fq -- "$PROV_DB_PASS" <<<"$svc_env" && fail "$svc não deveria ter a senha do provisioner no ambiente"
  svc_url="$(docker compose exec -T "$svc" sh -c 'printf %s "$DATABASE_URL"')"
  [ -n "$svc_url" ] || fail "$svc sem DATABASE_URL"
  role_check="$(docker compose exec -T -e CHECK_DB_URL="$svc_url" backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "select current_user || '\''|'\'' || rolsuper from pg_roles where rolname = current_user"')"
  [ "$role_check" = "finah_app|false" ] || fail "$svc conectou como '$role_check' (esperado: finah_app|false)"
  svc_central_url="$(docker compose exec -T "$svc" sh -c 'printf %s "$CENTRAL_DATABASE_URL"')"
  [ -n "$svc_central_url" ] || fail "$svc sem CENTRAL_DATABASE_URL"
  central_role_check="$(docker compose exec -T -e CHECK_DB_URL="$svc_central_url" backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "select current_user || '\''|'\'' || current_database() || '\''|'\'' || rolsuper from pg_roles where rolname = current_user"')"
  [ "$central_role_check" = "finah_app|finah_central|false" ] || fail "$svc conectou no central como '$central_role_check' (esperado: finah_app|finah_central|false)"
done
app_url="$(docker compose exec -T app sh -c 'printf %s "$DATABASE_URL"')"
if docker compose exec -T -e CHECK_DB_URL="$app_url" backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -v ON_ERROR_STOP=1 -c "create table _smoke_proibido (id int)"' >/dev/null 2>&1; then
  fail "finah_app no container app conseguiu rodar CREATE TABLE"
fi
if docker compose exec -T -e CHECK_DB_URL="$app_url" backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -v ON_ERROR_STOP=1 -c "update audit_log set action = action where false"' >/dev/null 2>&1; then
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
if docker compose exec -T -e CHECK_DB_URL="${app_url%/*}/postgres" backup sh -c 'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -c "select 1"' >/dev/null 2>&1; then
  fail "finah_app conseguiu conectar no banco postgres"
fi
echo "✓ central com $central_applied migrações e sem TEMP; PUBLIC sem CONNECT em banco nenhum; finah_admin só no central; finah_app sem o banco postgres"

step "Serviço backfill em perfil próprio (EDU-81/82): fora do up, sem POSTGRES_PASSWORD/AUTH_SECRET e fechado por backfill_closed"
docker compose config --services | grep -qx backfill && fail "serviço backfill não deveria aparecer sem --profile backfill"
docker compose --profile backfill config --services | grep -qx backfill || fail "serviço backfill ausente com --profile backfill"
backfill_env="$(docker compose --profile backfill run --rm --no-deps --entrypoint env backfill)"
grep -q '^POSTGRES_PASSWORD=' <<<"$backfill_env" && fail "backfill não deveria ter POSTGRES_PASSWORD no ambiente"
grep -q '^AUTH_SECRET=' <<<"$backfill_env" && fail "backfill não deveria ter AUTH_SECRET no ambiente"
grep -Fq -- "$PG_PASS" <<<"$backfill_env" && fail "backfill não deveria ter a senha do superusuário no ambiente"
closed_rc=0
closed_out="$(docker compose --profile backfill run --rm --no-deps backfill 2>&1)" || closed_rc=$?
[ "$closed_rc" = 1 ] || fail "backfill com backfill_closed deveria sair com 1 (saiu com $closed_rc): $closed_out"
grep -q 'backfill_closed' <<<"$closed_out" || fail "backfill com backfill_closed deveria citar a marca: $closed_out"
conferir_rc=0
conferir_out="$(docker compose --profile backfill run --rm --no-deps backfill --conferir 2>&1)" || conferir_rc=$?
[ "$conferir_rc" = 1 ] || fail "backfill --conferir após login no central deveria sair com 1 (saiu com $conferir_rc): $conferir_out"
grep -q 'DIFERENTE' <<<"$conferir_out" || fail "backfill --conferir após login no central deveria imprimir DIFERENTE: $conferir_out"
for secret in "$SEED_USER1_EMAIL" "$SEED_USER2_EMAIL" "$PG_PASS" "$APP_DB_PASS" "$PROV_DB_PASS"; do
  grep -Fq -- "$secret" <<<"$conferir_out" && fail "backfill --conferir vazou valor sensível na saída"
done
echo "✓ backfill fora do up, sem POSTGRES_PASSWORD/AUTH_SECRET, recusado por backfill_closed e --conferir sem vazar valores"

# ops_health <token|-> → imprime "<código HTTP> <corpo>"; "-" = sem cabeçalho Authorization
ops_health() {
  local out
  out="$(mktemp)"
  if [ "$1" = - ]; then
    code="$(curl -s -o "$out" -w '%{http_code}' "$BASE/api/health/ops")"
  else
    code="$(curl -s -o "$out" -w '%{http_code}' -H "Authorization: Bearer $1" "$BASE/api/health/ops")"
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

step "Backup e restore num banco limpo"
docker compose exec -T backup backup.sh
docker compose exec -T backup restore.sh latest finah_restore_check
docker compose exec -T backup psql -d postgres -qc 'drop database finah_restore_check'
echo "✓ backup restaurado com as mesmas contagens"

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

step "GET /api/health/ops depois do backup"
r="$(ops_health "$OPS_HEALTH_TOKEN")"
[ "${r%% *}" = 200 ] || fail "depois do backup deveria dar 200: $r"
echo "$r" | grep -q '^200 {"ok":true' || fail "payload deveria ter ok:true: $r"
echo "$r" | grep -q '"jobs":{"ok":true,"status":"ok"' || fail "a geração de fixos e benefícios deveria estar ok: $r"
r="$(ops_health -)"; [ "${r%% *}" = 401 ] || fail "sem token deveria seguir 401: $r"
echo "✓ 200 com ok:true (worker + backup → volume ops_status → app)"

step "Ensaio mensal de restauração: bom passa; corrompido, tabela a menos e saldo diferente falham"
sql() { docker compose exec -T backup psql -v ON_ERROR_STOP=1 -qtAc "$1"; }
ensaio() { docker compose exec -T backup ensaio.sh "$@" 2>&1; }
sem_banco() {
  [ "$(sql "select count(*) from pg_database where datname = 'finah_ensaio'")" = 0 ] || fail "o banco temporário do ensaio ficou para trás"
}
docker compose exec -T backup grep -q 'ensaio.sh' /etc/crontabs/root || fail "o ensaio não está agendado"
# Conta fictícia com um saldo fácil de achar: ele não pode aparecer em log nenhum do ensaio.
sql "insert into bank_accounts (name, opening_balance_cents, opening_balance_date) values ('Conta do ensaio', 987654321, '2026-01-01')"
docker compose exec -T backup backup.sh
dump="$(docker compose exec -T backup sh -c 'ls -1t /backups/daily/finah-*.dump | head -n 1')"
sql "update bank_accounts set opening_balance_cents = 987654326 where name = 'Conta do ensaio'" # depois do backup
saida="$(ensaio)" || fail "o ensaio de um backup bom deveria passar: $saida"
echo "$saida"
grep -q 'saldos: [1-9][0-9]* conferidos, passou' <<<"$saida" || fail "o ensaio deveria conferir saldos"
grep -q 98765432 <<<"$saida" && fail "o log do ensaio mostrou saldo"
sem_banco
status="$(docker compose exec -T app cat /ops-status/backup/restore-drill.json)" || fail "app não lê restore-drill.json"
grep -Eq '^\{"status":"ok","timestamp":[0-9]+\}$' <<<"$status" || fail "restore-drill.json deveria ter só resultado e horário: $status"
r="$(ops_health "$OPS_HEALTH_TOKEN")"
grep -q '"restore":{"ok":true,"status":"ok"' <<<"$r" || fail "a monitoria deveria ver o ensaio ok: $r"

# Arquivos ruins, cada um ao lado do retrato bom.
docker compose exec -T backup sh -ec "
  mkdir -p /tmp/ruins
  for n in corrompido semtabela saldo; do cp '${dump%.dump}.retrato' /tmp/ruins/\$n.retrato; done
  head -c 4000 '$dump' > /tmp/ruins/corrompido.dump
  pg_dump -Fc --exclude-table=public.audit_log -f /tmp/ruins/semtabela.dump
  pg_dump -Fc -f /tmp/ruins/saldo.dump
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
# Chaves de teste: nascem aqui, só dentro do contêiner, e são apagadas depois do restore. Nunca vão para o log.
docker compose exec -T backup sh -c 'umask 077; age-keygen -o /tmp/chave-teste 2>/dev/null && age-keygen -o /tmp/chave-errada 2>/dev/null'
key="$(docker compose exec -T backup age-keygen -y /tmp/chave-teste)"
offsite_backup() { docker compose exec -T -e BACKUP_AGE_RECIPIENT="$key" -e RCLONE_REMOTE="$1" backup backup.sh; }
offsite_backup /tmp/offsite-smoke || fail "o backup com cópia off-site deveria terminar bem"
enc="$(docker compose exec -T backup sh -c 'ls /tmp/offsite-smoke/daily/finah-*.dump.age')" || fail "a cópia cifrada não chegou ao destino"

# Restaura o arquivo que chegou ao destino, com o mesmo restore.sh do uso real.
restore_cifrado() { docker compose exec -T -e AGE_IDENTITY="$1" backup restore.sh "$enc" finah_restore_cifrado; }
saida="$(restore_cifrado /tmp/chave-errada 2>&1)" && fail "a cópia cifrada abriu com a chave errada"
echo "$saida" | grep -q 'no identity matched' || fail "com a chave errada o restore falhou por outro motivo: $saida"
bancos="$(docker compose exec -T backup psql -d postgres -tAc "select count(*) from pg_database where datname = 'finah_restore_cifrado'")"
[ "$bancos" = 0 ] || fail "com a chave errada nenhum banco deveria ser criado"
restore_cifrado /tmp/chave-teste || fail "a cópia cifrada não restaurou com as mesmas contagens"
usuarios="$(docker compose exec -T backup psql -d finah_restore_cifrado -tAc 'select count(*) from users')"
[ "$usuarios" = 2 ] || fail "os dados do seed não voltaram da cópia cifrada"
docker compose exec -T backup psql -d postgres -qc 'drop database finah_restore_cifrado'
docker compose exec -T backup rm -f /tmp/chave-teste /tmp/chave-errada
echo "✓ cópia cifrada restaurada com as mesmas contagens; chave errada não abre"

code=0; offsite_backup remoto-inexistente:backups || code=$?
[ "$code" = 75 ] || fail "falha só no envio deveria sair com 75 (o deploy depende disso): $code"
r="$(ops_health "$OPS_HEALTH_TOKEN")"
[ "${r%% *}" = 503 ] || fail "com o envio falhando, a monitoria deveria ver 503: $r"
echo "$r" | grep -q '"offsite":"error"' || fail "a monitoria deveria ver offsite:error: $r"
echo "✓ envio certo = 0; falha só no envio = 75, com offsite:error na monitoria"

printf '\n✓ Smoke test completo\n'
