#!/usr/bin/env bash
# Seed de um ambiente de DESENVOLVIMENTO que roda só com Docker (sem Node nem pnpm no servidor). EDU-113.
# O seed fica fora da imagem de produção: este script usa o estágio `build` do Dockerfile (o mesmo caminho do
# scripts/compose-smoke.sh) e roda `node dist/seed.mjs` com NODE_ENV=development na rede do app do projeto.
#
# Uso, na raiz do checkout, com o .env do ambiente de dev (SEED_* com usuários e senhas de TESTE):
#   bash scripts/seed-dev.sh <projeto-compose>        ex.: bash scripts/seed-dev.sh finah-dev
#
# Só aceita projeto `finah-dev` ou `finah-dev-<nome>` (lista permitida: produção `finah`, ensaios e qualquer
# outro nome são recusados). Recusa também um .env com NODE_ENV=production e um projeto sem o app no ar.
# Conecta com papéis mínimos (finah_provisioner só para households; finah_app para users/accounts/memberships),
# nunca como superusuário.
set -euo pipefail

PROJECT="${1:-}"
fail() { printf '✗ %s\n' "$*" >&2; exit 1; }

[ -n "$PROJECT" ] || fail "uso: bash scripts/seed-dev.sh <projeto-compose-de-dev> (ex.: finah-dev)"
[[ "$PROJECT" =~ ^finah-dev(-[a-z0-9][a-z0-9_-]*)?$ ]] \
  || fail "o projeto '$PROJECT' não é de desenvolvimento: o seed só roda em 'finah-dev' ou 'finah-dev-<nome>'"
[ -f .env ] || fail "rode na raiz do checkout, com o .env do ambiente de dev"

# Lê uma variável do .env sem executá-lo (o mesmo envget do compose-smoke.sh).
envget() { { grep -E "^$1=" .env || true; } | tail -n 1 | cut -d= -f2- | sed -E "s/^(['\"])(.*)\1$/\2/"; }

# Codifica um valor para a URL do Postgres (RFC 3986): uma senha com @ : / % # ? não quebra a URL.
urlencode() {
  local LC_ALL=C s="$1" out="" c i
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [A-Za-z0-9._~-]) out+="$c" ;;
      *) printf -v c '%%%02X' "'$c"; out+="$c" ;;
    esac
  done
  printf '%s' "$out"
}

node_env="$(envget NODE_ENV | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
[ "$node_env" != production ] || fail "o .env tem NODE_ENV=production: o seed não roda aqui"

APP_DB_PASS="$(envget FINAH_APP_DB_PASSWORD)"
[ -n "$APP_DB_PASS" ] || fail "defina FINAH_APP_DB_PASSWORD no .env"
PROV_DB_PASS="$(envget FINAH_PROVISIONER_DB_PASSWORD)"
[ -n "$PROV_DB_PASS" ] || fail "defina FINAH_PROVISIONER_DB_PASSWORD no .env"
PG_DB="$(envget POSTGRES_DB)"; PG_DB="${PG_DB:-finah}"

app_id="$(docker compose -p "$PROJECT" ps -q app)"
[ -n "$app_id" ] || fail "o app do projeto '$PROJECT' não está no ar: rode 'docker compose -p $PROJECT up -d' antes"

IMAGE="finah-seed-dev:local"
trap 'docker rmi -f "$IMAGE" >/dev/null 2>&1 || true' EXIT

echo "▶ build do estágio 'build' (traz o dist/seed.mjs)"
docker build --target build -q -t "$IMAGE" . >/dev/null

echo "▶ registro da Família no central (projeto '$PROJECT', banco $PG_DB, papel finah_provisioner)"
# Os valores vão pelo ambiente (`-e NOME` sem `=`), não pela linha de comando: senha nenhuma aparece no `ps`.
(
  export DATABASE_URL="postgres://finah_provisioner:$(urlencode "$PROV_DB_PASS")@db:5432/${PG_DB}"
  export CENTRAL_DATABASE_URL="postgres://finah_provisioner:$(urlencode "$PROV_DB_PASS")@db:5432/finah_central"
  docker run --rm --network "container:$app_id" \
    -e NODE_ENV=development -e DATABASE_URL -e CENTRAL_DATABASE_URL \
    "$IMAGE" node dist/seed.mjs household
)

echo "▶ seed no projeto '$PROJECT' (banco $PG_DB + finah_central, papel finah_app)"
SEED_VARS=(SEED_USER1_NAME SEED_USER1_EMAIL SEED_USER1_PASSWORD SEED_USER1_COLOR
  SEED_USER2_NAME SEED_USER2_EMAIL SEED_USER2_PASSWORD SEED_USER2_COLOR
  SEED_ACCOUNT_NAME SEED_OPENING_BALANCE SEED_OPENING_BALANCE_DATE)
env_args=()
for v in "${SEED_VARS[@]}"; do
  export "$v=$(envget "$v")"
  env_args+=(-e "$v")
done
(
  export DATABASE_URL="postgres://finah_app:$(urlencode "$APP_DB_PASS")@db:5432/${PG_DB}"
  export CENTRAL_DATABASE_URL="postgres://finah_app:$(urlencode "$APP_DB_PASS")@db:5432/finah_central"
  docker run --rm --network "container:$app_id" \
    -e NODE_ENV=development -e DATABASE_URL -e CENTRAL_DATABASE_URL -e SEED_SKIP_HOUSEHOLD=1 "${env_args[@]}" \
    "$IMAGE" node dist/seed.mjs
)
echo "✓ seed aplicado em '$PROJECT'"
