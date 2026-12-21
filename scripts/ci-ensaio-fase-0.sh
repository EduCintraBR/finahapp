#!/usr/bin/env bash
# Só para a CI (EDU-151, EDU-176): monta uma "produção" com dados inventados e roda a publicação e o ensaio da fase 1
# em Docker real. Nada vem de servidor: código deste repositório, .env e senhas gerados na hora, banco criado do zero.
# A saída é pública: só passou/falhou, contagens e tempos. Nada é guardado como artefato.
set -euo pipefail

die() {
  echo "ci-ensaio: $*"
  exit 1
}

[ "${GITHUB_ACTIONS:-}" = true ] || die "só roda no GitHub Actions; nunca em servidor."
[ ! -e /opt/finah ] && [ ! -e /opt/finah-dev ] || die "máquina com instalação do Finah: recusado."

PROD_SHA=131b2236bfa2d2d59738e4627f2a36878f9729a6  # main antes da fase 0
ANTES_SHA=bcce7557503f124aadd7091043adf5231f058c55 # release/fase-0 antes da EDU-151
# Partida da fase 0: a main que está no ar. Mudou a main? Troque esta linha e rode de novo antes do
# ensaio no servidor. Quando ela já tiver a migração 0013, tire também a linha 4b_bot_messages_apagada_pela_0013 da
# lista de ci-confere-ensaio-fase-1.sh (e do teste dela): o ensaio deixa de escrevê-la e, sem isso, o job reprova.
FASE0_SHA=0a20b17b0c86d05f687578c1534bc0c3b6326ee8 # main com a fase 0
# Publicação 1a. Trocar pelo commit final da 1a quando existir. O docker/backup dela tem que ser idêntico ao deste código
# ou diferir apenas pela inicialização revisada de /ops-status/provisioner em entrypoint.sh: se o ensaio parar nessa trava,
# atualize esta linha; não afrouxe a trava.
MEIO_SHA=32dabffd05e508ef166dd6e6d655f94d1797a879
NEW_DIR="$PWD"
# Só avisa: a main pode andar por um motivo que não tem a ver com o PR em teste.
[ "$(git rev-parse -q --verify origin/main || true)" = "$FASE0_SHA" ] ||
  echo "::warning file=scripts/ci-ensaio-fase-0.sh::FASE0_SHA não é a main de agora: atualize a linha antes do próximo ensaio no servidor."
ROOT="$(mktemp -d)"
git worktree add -q --detach "$ROOT/prod" "$PROD_SHA"
git worktree add -q --detach "$ROOT/antes" "$ANTES_SHA"
git worktree add -q --detach "$ROOT/fase0" "$FASE0_SHA"

secret() { openssl rand -hex 24; }
PG_PASS="$(secret)"
APP_PASS="$(secret)"
PROV_PASS="$(secret)"
APP_PORT=14000
install -m 600 /dev/null "$ROOT/prod/.env"
cat >"$ROOT/prod/.env" <<EOF
POSTGRES_USER=finah
POSTGRES_PASSWORD=$PG_PASS
POSTGRES_DB=finah
FINAH_APP_DB_PASSWORD=$APP_PASS
FINAH_PROVISIONER_DB_PASSWORD=$PROV_PASS
AUTH_SECRET=$(secret)
APP_PORT=$APP_PORT
DB_PORT=16432
SEED_USER1_NAME=Pessoa Um
SEED_USER1_EMAIL=um@example.com
SEED_USER1_PASSWORD=$(secret)
SEED_USER2_NAME=Pessoa Dois
SEED_USER2_EMAIL=dois@example.com
SEED_USER2_PASSWORD=$(secret)
SEED_OPENING_BALANCE=1.234,56
SEED_OPENING_BALANCE_DATE=2026-10-01
EOF
install -m 600 "$ROOT/prod/.env" "$ROOT/fase0/.env"

# quieto <o que é> <comando...>: a saída não vai para o log público.
quieto() {
  local what="$1"
  shift
  "$@" >/dev/null 2>&1 || die "falhou: $what"
}

echo "ci-ensaio: construindo as imagens"
quieto "imagem de produção" docker build -t finah:local "$ROOT/prod"
quieto "imagem anterior à correção" docker build -t finah-ci-antes:fase0 "$ROOT/antes"
quieto "imagem da correção" docker build -t finah-ci-nova:fase0 "$NEW_DIR"
quieto "imagem da main com a fase 0" docker build -t finah-ci-fase0:local "$ROOT/fase0"
quieto "imagem do backup" docker build -t finah-backup:local "$ROOT/prod/docker/backup"

# ── banco inventado: migrações e seed da versão de produção ──
dados() { docker compose -p finah-ci-dados --project-directory "$ROOT/prod" -f "$ROOT/prod/docker-compose.yml" "$@"; }
mkdir -p "$ROOT/prod/backups/daily"
DUMP="$ROOT/prod/backups/daily/finah-ci.dump"
quieto "banco vazio" dados up -d --wait db
quieto "migrações" dados run --rm -T migrate
quieto "seed" dados run --rm --no-deps -T app node dist/seed.mjs
dados exec -T db pg_dump -U finah -d finah -Fc >"$DUMP" 2>/dev/null || die "falhou: dump"
quieto "limpeza do banco inventado" dados down -v --remove-orphans

# ── o mesmo banco depois de rodar a main com a fase 0: dump tirado com app e worker no ar, filas do worker incluídas ──
dados_fase0() {
  FINAH_IMAGE=finah-ci-fase0:local docker compose -p finah-ci-dados-fase0 --project-directory "$ROOT/fase0" \
    -f "$ROOT/fase0/docker-compose.yml" "$@"
}
# restaura_inicial: põe o primeiro dump no banco vazio (o seed não vai na imagem de produção).
restaura_inicial() { dados_fase0 exec -T db pg_restore -U finah -d finah --no-owner --no-privileges --exit-on-error <"$DUMP"; }
worker_saudavel() {
  local i
  for i in $(seq 1 90); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(dados_fase0 ps -q worker)" 2>/dev/null)" != healthy ] || return 0
    sleep 2
  done
  return 1
}
mkdir -p "$ROOT/fase0/backups/daily"
DUMP_FASE0="$ROOT/fase0/backups/daily/finah-ci.dump"
quieto "banco vazio (fase 0)" dados_fase0 up -d --wait db
quieto "dados iniciais (fase 0)" restaura_inicial
quieto "app e worker (fase 0)" dados_fase0 up -d --no-build app worker
quieto "worker saudável (fase 0)" worker_saudavel
[ "$(dados_fase0 exec -T db psql -U finah -d finah -tAc "select to_regclass('pgboss.job') is not null" 2>/dev/null)" = t ] ||
  die "o worker não criou as filas; o dump da fase 0 não provaria nada."
dados_fase0 exec -T db pg_dump -U finah -d finah -Fc >"$DUMP_FASE0" 2>/dev/null || die "falhou: dump (fase 0)"
quieto "limpeza do banco inventado (fase 0)" dados_fase0 down -v --remove-orphans

# ── publicação com o migrate quebrado: os serviços no ar têm que continuar os mesmos ──
# cena <nome> <código da fase 0> <imagem> <antes|depois>
cena() {
  local name="$1" code="$2" image="$3" mode="$4" live="$ROOT/cena-$1" project="finah-ci-ensaio-$1" ids after result i
  mkdir -p "$live" "$live.estado"
  cp -R "$ROOT/prod/docker-compose.yml" "$ROOT/prod/docker" "$live/"
  install -m 600 "$ROOT/prod/.env" "$live/.env"
  echo "FINAH_IMAGE=$project-app:atual" >>"$live/.env"
  docker tag finah:local "$project-app:atual"
  (
    cd "$live"
    export COMPOSE_PROJECT_NAME="$project"
    quieto "$name: versão no ar" docker compose up -d app worker
    for i in $(seq 1 90); do
      curl -fsS --max-time 5 "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1 && break
      [ "$i" != 90 ] || die "$name: a versão no ar não respondeu"
      sleep 2
    done
    ids="$(docker compose ps -q app worker | sort)"

    cp "$code/docker-compose.yml" docker-compose.yml
    cat >falha.yml <<EOF
services:
  migrate:
    environment:
      ADMIN_DATABASE_URL: postgres://finah:senha-inventada-errada@db:5432/finah
EOF
    export COMPOSE_FILE=docker-compose.yml:falha.yml
    docker tag "$image" "$project-app:atual"
    result=0
    if [ "$mode" = antes ]; then
      docker compose up -d --no-build --remove-orphans >/dev/null 2>&1 || result=$?
      # a falha tem que ser a do migrate, senão o teste não prova nada
      i="$(docker compose ps -a -q migrate)"
      [ -n "$i" ] && [ "$(docker inspect -f '{{.State.ExitCode}}' "$i")" != 0 ] || die "$name: o migrate não falhou"
    else
      GUARD_ENSAIO=1 GUARD_PROJECT="$project" STATE_DIR="$live.estado" MIGRATE_LOG="$live.estado/migrate.log" \
        bash "$code/scripts/publicar.sh" --no-build >"$live.estado/publicar.log" 2>&1 || result=$?
      grep -q '^publicar: migrate exit=[1-9]' "$live.estado/publicar.log" || die "$name: o migrate não falhou"
    fi
    [ "$result" != 0 ] || die "$name: a publicação deveria falhar"

    sleep 10
    after="$(docker compose ps -q app worker | sort)"
    if [ "$after" = "$ids" ] && curl -fsS --max-time 5 "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1; then
      echo mantidos >"$live.estado/resultado"
    else
      echo trocados-ou-fora-do-ar >"$live.estado/resultado"
    fi
    quieto "$name: limpeza" docker compose down -v --remove-orphans
  )
}

cena antes "$ROOT/antes" finah-ci-antes:fase0 antes
r="$(cat "$ROOT/cena-antes.estado/resultado")"
[ "$r" != mantidos ] || die "a referência deveria falhar no teste; o teste não está provando nada."
echo "ci-ensaio: referência: pass"

cena depois "$NEW_DIR" finah-ci-nova:fase0 depois
r="$(cat "$ROOT/cena-depois.estado/resultado")"
echo "ci-ensaio: publicação corrigida, serviços $r"
[ "$r" = mantidos ] || die "a publicação corrigida não manteve os serviços."

# ── ensaio inteiro da fase 1, como será rodado no servidor (docs/ENSAIO-FASE-1.md) ──
# O ensaio roda como root e só aceita clone limpo do root. Sem hardlink: o chown não pode alcançar o checkout.
clone_do_root() { # clone_do_root <pasta> <commit>
  git clone -q --no-hardlinks --no-checkout "$NEW_DIR" "$1" 2>/dev/null || die "falhou: clone"
  git -C "$1" checkout -q --detach "$2" 2>/dev/null || die "falhou: commit do clone"
  sudo chown -R root:root "$1"
  sudo chmod -R go-w "$1"
}
clone_do_root "$ROOT/meio" "$MEIO_SHA"
clone_do_root "$ROOT/fase1" "$(git rev-parse HEAD)"
quieto "etiqueta da imagem" docker tag finah-ci-nova:fase0 finah-ensaio-f1-app:ci
# O ensaio usa finah-backup:local como imagem de backup da versão no ar: aqui, a da fase 0.
quieto "imagem do backup (fase 0)" docker build -t finah-backup:local "$ROOT/fase0/docker/backup"

echo "ci-ensaio: ensaio da fase 1"
LOG="$ROOT/ensaio-fase-1.log"
code=0
sudo bash "$ROOT/fase1/scripts/ensaio-fase-1.sh" --prod-dir "$ROOT/fase0" --mid-dir "$ROOT/meio" \
  --new-dir "$ROOT/fase1" --dump "$DUMP_FASE0" --old-image finah-ci-fase0:local \
  --new-image finah-ensaio-f1-app:ci 2>&1 | tee "$LOG" || code="${PIPESTATUS[0]}"
# O código 0 sozinho não prova nada: a saída inteira (incluindo passo 4g e compatibilidade na 1a) tem que ser a esperada.
bash "$NEW_DIR/scripts/ci-confere-ensaio-fase-1.sh" "$code" "$LOG" || die "o ensaio da fase 1 não passou"
echo "ci-ensaio: pass"
