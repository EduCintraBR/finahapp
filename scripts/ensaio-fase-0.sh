#!/usr/bin/env bash
# Ensaio da fase 0 (EDU-79 / F0-E) numa cópia do dump indicado em --dump, em projeto Compose separado.
# Roda na VPS como root (acesso dos agentes é lista fechada). Nunca toca na produção nem no Drive.
#
# Partidas aceitas, descobertas pelo estado real do banco e dos contêineres depois do passo 1 (nunca por opção):
#   antes-da-fase-0  banco sem os papéis, app e worker com o superusuário
#   fase-0           banco com os 3 papéis, app e worker com finah_app (com ou sem a migração 0013 já aplicada)
#   Qualquer outra combinação é estado misto ou desconhecido: o ensaio reprova.
#
# Etapas:
#   0. Trava contra produção (para antes de qualquer escrita se apontar para o projeto real)
#   1. Sobe versão atual com cópia do dump indicado e mede contagens + hash dos totais
#   2. Aplica fase 0, confere igualdade e coleta as provas da Cibersecurity (seção 5)
#   3. Login com 2FA, DML de lançamento/importação como finah_app, geração diária, backup local e ensaio
#   4. Volta só a imagem anterior com Compose novo: migrate exit 0, marca da guarda, mede tempo e roda smoke
#   4b. Publicação que falha, com o scripts/publicar.sh do deploy (roda logo depois do passo 1):
#       falha do roles.mjs e do acesso do finah_provisioner não podem trocar app/worker, e a volta real do deploy-guard.sh não os toca;
#       falha depois da troca volta por completo, sem rodar o migrate de novo
#   Partindo da fase 0: os passos 4b e 5 comparam papéis e permissões do banco com o retrato do passo 1, e o passo 2
#   faz a volta de verdade para a versão atual (onde, antes da fase 0, a guarda recusa) e publica outra vez.
#
# Os passos 2, 4b e 6 publicam como o deploy.yml: uma pasta "ao vivo", a etiqueta da imagem no ar, publicar.sh e,
# na falha, deploy-guard.sh. A imagem de produção (finah:local) nunca muda de etiqueta.
#   5. Volta imagem e Compose anteriores, mede tempo e roda smoke
#   6. Reaplica fase 0 (idempotência): contagens e hash iguais aos do passo 3, e roda smoke
#   7. Apaga o projeto separado, volumes, imagens efêmeras e pasta temporária (sempre, inclusive em erro)
#
# Saída: apenas igual/diferente, contagens, tempos, flags de papéis e pass/fail.
# Nenhum valor financeiro, nome real, e-mail real, senha, chave nem endereço interno vai para stdout/stderr.
set -euo pipefail
umask 077

# Marca de texto: quem confere se esta cópia do script aceita partir da fase 0 procura exatamente este texto
# (grep -F). Só evita usar um script velho; a prova é a CI partindo da fase 0. Não mudar sem avisar o DevOps.
MARCA_PARTIDAS='ensaio-fase-0: partidas aceitas = antes-da-fase-0, fase-0; conhece a migracao 0013'

# ─────────────────────────── parâmetros e padrões ───────────────────────────
PROD_DIR="${PROD_DIR:-/opt/finah}"
NEW_DIR="${NEW_DIR:-}"
DUMP_FILE="" # só por --dump: uma variável esquecida na sessão indicaria uma cópia antiga sem avisar
OLD_IMAGE="${OLD_IMAGE:-finah:local}"
NEW_IMAGE="${NEW_IMAGE:-}"
PROJECT="${ENS_PROJECT:-${COMPOSE_PROJECT_NAME:-finah-ensaio-f0}}"
WORK_DIR_ARG="${WORK_DIR:-}"
ENS_BACKUP_DIR_ARG="${ENS_BACKUP_DIR:-}"
ENS_APP_PORT="${ENS_APP_PORT:-13000}"
ENS_DB_PORT="${ENS_DB_PORT:-15432}"
NGINX_CONF="${NGINX_CONF:-/etc/nginx/sites-available/finah}"
SKIP_BUILD="${SKIP_BUILD:-0}"
WAIT_TRIES="${WAIT_TRIES:-60}"
WAIT_SLEEP="${WAIT_SLEEP:-2}"

usage() {
  cat <<'EOF'
Uso: sudo bash scripts/ensaio-fase-0.sh --new-dir <pasta-fase-0> --dump <arquivo> [opções]

Opções:
  --prod-dir <dir>       Pasta da produção, somente leitura (padrão: /opt/finah)
  --new-dir <dir>        Pasta com o código/Compose da fase 0 (obrigatório)
  --dump <arquivo>       Dump de origem, somente leitura (obrigatório: o script nunca escolhe sozinho)
  --old-image <img:tag>  Imagem da versão atual (padrão: finah:local)
  --new-image <img:tag>  Imagem da fase 0 (se vazia, constrói de --new-dir como <project>-app:new)
  --project <nome>       Projeto Compose isolado (padrão: finah-ensaio-f0)
  --work-dir <dir>       Pasta temporária isolada (padrão: /tmp/finah-ensaio-f0.XXXXXX)
  --app-port <porta>     Porta 127.0.0.1 do app no ensaio (padrão: 13000)
  --db-port <porta>      Porta 127.0.0.1 do Postgres no ensaio (padrão: 15432)
  --nginx-conf <arq>     Arquivo nginx para hash antes/depois (padrão: /etc/nginx/sites-available/finah)
  --skip-build           Não constrói imagens (usa --old-image, --new-image e imagem de backup existente)
  -h, --help             Mostra esta ajuda
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --prod-dir) PROD_DIR="${2:?faltou valor para --prod-dir}"; shift 2 ;;
    --new-dir) NEW_DIR="${2:?faltou valor para --new-dir}"; shift 2 ;;
    --dump) DUMP_FILE="${2:?faltou valor para --dump}"; shift 2 ;;
    --old-image) OLD_IMAGE="${2:?faltou valor para --old-image}"; shift 2 ;;
    --new-image) NEW_IMAGE="${2:?faltou valor para --new-image}"; shift 2 ;;
    --project) PROJECT="${2:?faltou valor para --project}"; shift 2 ;;
    --work-dir) WORK_DIR_ARG="${2:?faltou valor para --work-dir}"; shift 2 ;;
    --app-port) ENS_APP_PORT="${2:?faltou valor para --app-port}"; shift 2 ;;
    --db-port) ENS_DB_PORT="${2:?faltou valor para --db-port}"; shift 2 ;;
    --nginx-conf) NGINX_CONF="${2:?faltou valor para --nginx-conf}"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[ensaio-f0] opção desconhecida: $1" >&2; usage >&2; exit 2 ;;
  esac
done

say() { printf '[ensaio-f0] %s\n' "$*"; }
block() { printf '[ensaio-f0] TRAVA: %s\n' "$*" >&2; exit 2; }
fail() { printf '[ensaio-f0] FALHA: %s\n' "$*" >&2; exit 1; }

# docker compose sempre com ambiente limpo: no Compose, uma variável exportada no shell (BACKUP_DIR, RCLONE_CONFIG_DIR,
# COMPOSE_PROFILES...) vence o --env-file e poderia apontar o ensaio para os backups reais da produção.
# Só DOCKER_HOST e DOCKER_CONTEXT passam: dizem qual Docker usar (o mesmo das chamadas diretas a `docker`).
DOCKER_ENV=()
[ -z "${DOCKER_HOST:-}" ] || DOCKER_ENV+=("DOCKER_HOST=$DOCKER_HOST")
[ -z "${DOCKER_CONTEXT:-}" ] || DOCKER_ENV+=("DOCKER_CONTEXT=$DOCKER_CONTEXT")
compose_clean() {
  env -i PATH="$PATH" HOME="${HOME:-/root}" ${DOCKER_ENV[@]+"${DOCKER_ENV[@]}"} docker compose "$@"
}

norm_project() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/^[[:space:]]+|[[:space:]]+$//g'
}

canon_path() {
  if command -v realpath >/dev/null 2>&1; then
    realpath -m -- "$1"
  else
    python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$1"
  fi
}

has_dotdot() {
  case "/$1/" in */../*) return 0 ;; esac
  return 1
}

is_same_or_inside() {
  local target base
  target="$(canon_path "$1")"
  base="$(canon_path "$2")"
  [ "$target" = "$base" ] || [[ "$target" == "$base/"* ]]
}

compose_declared_name() {
  local file="$1"
  [ -f "$file" ] || return 0
  awk '/^[[:space:]]*name:[[:space:]]*/ {
    sub(/^[[:space:]]*name:[[:space:]]*/, "");
    sub(/[[:space:]]*(#.*)?$/, "");
    gsub(/^["'\'']|["'\'']$/, "");
    print;
    exit
  }' "$file"
}

read_port_from_env() {
  local envf="$1" key="$2"
  [ -r "$envf" ] || return 0
  { grep -E "^${key}=" "$envf" 2>/dev/null || true; } | tail -n 1 | cut -d= -f2- | sed -E 's/^"(.*)"$/\1/; s/^'\''(.*)'\''$/\1/' | tr -d '[:space:]'
}

# ─────────────────────────── 0. TRAVA CONTRA PRODUÇÃO ───────────────────────────
# Executa ANTES de criar qualquer arquivo, pasta, volume ou contêiner.
guard_not_production() {
  local norm prod_canon new_canon prod_declared running_proj cid cproj cdir prod_app_port prod_db_port
  norm="$(norm_project "$PROJECT")"
  [ -n "$norm" ] || block "nome do projeto Compose vazio"
  [[ "$norm" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || block "nome do projeto Compose inválido: $norm"
  PROJECT="$norm"

  case "$PROJECT" in
    finah|finah-prod|finah_prod|finah-dev|finah_dev|production|prod)
      block "recusado rodar contra o projeto reservado/produção ($PROJECT)"
      ;;
  esac

  [ -n "$NEW_DIR" ] || block "informe --new-dir com a pasta da fase 0"
  [ -f "$PROD_DIR/docker-compose.yml" ] || block "docker-compose.yml não encontrado em --prod-dir"
  [ -f "$NEW_DIR/docker-compose.yml" ] || block "docker-compose.yml não encontrado em --new-dir"
  # Uma versão antiga dos scripts ignoraria GUARD_* e usaria as etiquetas da produção: exige o modo ensaio nos dois.
  grep -qs GUARD_ENSAIO "$NEW_DIR/scripts/publicar.sh" && grep -qs GUARD_ENSAIO "$NEW_DIR/scripts/deploy-guard.sh" \
    || block "--new-dir sem scripts/publicar.sh e scripts/deploy-guard.sh (o ensaio publica como o deploy)"

  prod_canon="$(canon_path "$PROD_DIR")"
  new_canon="$(canon_path "$NEW_DIR")"

  prod_declared="$(norm_project "$(compose_declared_name "$PROD_DIR/docker-compose.yml")")"
  if [ -n "$prod_declared" ] && [ "$PROJECT" = "$prod_declared" ]; then
    block "projeto ($PROJECT) coincide com o name: do docker-compose.yml de produção"
  fi

  if command -v docker >/dev/null 2>&1; then
    while IFS=$'\t' read -r cid cproj cdir; do
      [ -n "$cid" ] || continue
      cproj="$(norm_project "$cproj")"
      if [ -n "$cdir" ]; then
        if is_same_or_inside "$cdir" "$prod_canon" || is_same_or_inside "$cdir" "/opt/finah"; then
          [ "$PROJECT" != "$cproj" ] || block "projeto ($PROJECT) corresponde a contêiner ativo da produção"
        fi
      fi
    done < <(docker ps -a --format '{{.ID}}	{{.Label "com.docker.compose.project"}}	{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null || true)

    running_proj="$(docker ps -a -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null || true)"
    [ -z "$running_proj" ] || block "projeto ($PROJECT) já possui contêineres existentes; escolha outro nome de ensaio"
  fi

  # publicar.sh e deploy-guard.sh só aceitam o modo ensaio num projeto com "ensaio" no nome.
  [[ "$PROJECT" == *ensaio* ]] || block "o nome do projeto do ensaio precisa conter 'ensaio' ($PROJECT)"

  if [ -n "$WORK_DIR_ARG" ]; then
    local wcanon
    # O script apaga a pasta de trabalho no fim (rm -rf): só aceita uma pasta que ele mesmo cria, nunca uma existente.
    has_dotdot "$WORK_DIR_ARG" && block "work-dir não pode ter '..' no caminho"
    wcanon="$(canon_path "$WORK_DIR_ARG")"
    if [ -e "$WORK_DIR_ARG" ] || [ -L "$WORK_DIR_ARG" ] || [ -e "$wcanon" ]; then
      block "work-dir já existe; informe uma pasta nova (o script a apaga no fim)"
    fi
    [ -d "$(dirname -- "$wcanon")" ] || block "pasta pai do work-dir não existe"
    case "$wcanon" in
      /|/opt|/opt/finah|/etc|/var|/root|/home)
        block "work-dir recusado por apontar para diretório do sistema/produção"
        ;;
    esac
    if is_same_or_inside "$wcanon" "$prod_canon" || is_same_or_inside "$wcanon" "/opt/finah"; then
      block "work-dir não pode apontar para a pasta de produção nem ficar dentro dela"
    fi
    if is_same_or_inside "$wcanon" "$new_canon"; then
      block "work-dir não pode apontar para --new-dir nem ficar dentro dele"
    fi
  fi

  if [ -n "$ENS_BACKUP_DIR_ARG" ]; then
    local prod_backup_dir bcanon
    # Também apagada no fim (rm -rf): o teste de existência vale para o caminho já resolvido.
    has_dotdot "$ENS_BACKUP_DIR_ARG" && block "pasta de backups do ensaio não pode ter '..' no caminho"
    bcanon="$(canon_path "$ENS_BACKUP_DIR_ARG")"
    if is_same_or_inside "$ENS_BACKUP_DIR_ARG" "$prod_canon" || is_same_or_inside "$ENS_BACKUP_DIR_ARG" "/opt/finah"; then
      block "pasta de backups do ensaio não pode apontar para a produção"
    fi
    prod_backup_dir="$(read_port_from_env "$PROD_DIR/.env" BACKUP_DIR)"
    if [ -n "$prod_backup_dir" ] && is_same_or_inside "$ENS_BACKUP_DIR_ARG" "$prod_backup_dir"; then
      block "pasta de backups do ensaio não pode ser nem ficar dentro do BACKUP_DIR da produção"
    fi
    if [ -e "$ENS_BACKUP_DIR_ARG" ] || [ -L "$ENS_BACKUP_DIR_ARG" ] || [ -e "$bcanon" ]; then
      block "pasta de backups do ensaio já existe; informe uma pasta nova"
    fi
    [ -d "$(dirname -- "$bcanon")" ] || block "pasta pai da pasta de backups do ensaio não existe"
  fi

  # Etiquetas de imagem: o ensaio constrói e apaga imagens. Nunca pode tocar nas etiquetas da produção.
  local prod_image img label
  prod_image="$(read_port_from_env "$PROD_DIR/.env" FINAH_IMAGE)"
  for img in "$NEW_IMAGE" "${ENS_OLD_BACKUP_IMAGE:-}" "${ENS_NEW_BACKUP_IMAGE:-}"; do
    [ -n "$img" ] || continue
    for label in finah:local finah:previous finah-backup:local "$prod_image" "${PROJECT}-app:atual" "${PROJECT}-app:anterior"; do
      [ -n "$label" ] || continue
      [ "$img" != "$label" ] || block "etiqueta de imagem reservada/produção: $img"
    done
  done
  for img in "${ENS_OLD_BACKUP_IMAGE:-}" "${ENS_NEW_BACKUP_IMAGE:-}"; do
    [ -n "$img" ] || continue
    case "$img" in "${PROJECT}-"*) ;; *) block "imagem de backup do ensaio deve começar com ${PROJECT}-: $img" ;; esac
  done

  [[ "$ENS_APP_PORT" =~ ^[0-9]+$ ]] && [ "$ENS_APP_PORT" -ge 1024 ] && [ "$ENS_APP_PORT" -le 65535 ] \
    || block "porta do app inválida: $ENS_APP_PORT"
  [[ "$ENS_DB_PORT" =~ ^[0-9]+$ ]] && [ "$ENS_DB_PORT" -ge 1024 ] && [ "$ENS_DB_PORT" -le 65535 ] \
    || block "porta do banco inválida: $ENS_DB_PORT"
  [ "$ENS_APP_PORT" != "$ENS_DB_PORT" ] || block "portas do app e do banco não podem ser iguais"

  case "$ENS_APP_PORT" in 80|443|3000|3001|5432|5433) block "porta do app reservada/produção ($ENS_APP_PORT)" ;; esac
  case "$ENS_DB_PORT" in 80|443|3000|3001|5432|5433) block "porta do banco reservada/produção ($ENS_DB_PORT)" ;; esac

  prod_app_port="$(read_port_from_env "$PROD_DIR/.env" APP_PORT)"
  prod_db_port="$(read_port_from_env "$PROD_DIR/.env" DB_PORT)"
  if [ -n "$prod_app_port" ] && { [ "$ENS_APP_PORT" = "$prod_app_port" ] || [ "$ENS_DB_PORT" = "$prod_app_port" ]; }; then
    block "porta colide com APP_PORT da produção"
  fi
  if [ -n "$prod_db_port" ] && { [ "$ENS_APP_PORT" = "$prod_db_port" ] || [ "$ENS_DB_PORT" = "$prod_db_port" ]; }; then
    block "porta colide com DB_PORT da produção"
  fi

  # Sem padrão: a pasta das cópias muda com a versão, e escolher sozinho usaria uma cópia antiga sem avisar.
  [ -n "$DUMP_FILE" ] || block "informe --dump <arquivo> com a cópia a ensaiar; o script não escolhe sozinho"
  [ -f "$DUMP_FILE" ] && [ -r "$DUMP_FILE" ] \
    || block "dump de origem não encontrado ou ilegível"

  if [ "$SKIP_BUILD" = 1 ] && [ -z "$NEW_IMAGE" ]; then
    block "com --skip-build informe --new-image"
  fi
}

guard_not_production
say "trava_producao: pass (projeto=$PROJECT app_port=$ENS_APP_PORT db_port=$ENS_DB_PORT)"

# ─────────────────────────── ambiente isolado ───────────────────────────
WORK_DIR=""
WORK_DIR_CREATED=0
BACKUP_DIR_CUSTOM_CREATED=""
ACTIVE_COMPOSE_SUBDIR="compose-old"
EPHEMERAL_IMAGES=()
RESULT_OK=0

cleanup() {
  local code=$?
  local clean_ok=1
  if [ -n "$WORK_DIR" ] && [ "$WORK_DIR_CREATED" = 1 ] && [ -d "$WORK_DIR" ]; then
    local cdir="$WORK_DIR/$ACTIVE_COMPOSE_SUBDIR"
    if [ -f "$cdir/docker-compose.yml" ] && [ -f "$WORK_DIR/compose.override.yml" ] && [ -f "$WORK_DIR/.env" ]; then
      compose_clean -p "$PROJECT" --project-directory "$WORK_DIR/live" \
        -f "$cdir/docker-compose.yml" -f "$WORK_DIR/compose.override.yml" \
        --env-file "$WORK_DIR/.env" down -v --remove-orphans >/dev/null 2>&1 || clean_ok=0
    fi
    for img in "${EPHEMERAL_IMAGES[@]:-}"; do
      [ -n "$img" ] || continue
      docker image rm -f "$img" >/dev/null 2>&1 || true
    done
    rm -rf "$WORK_DIR" || clean_ok=0
    if [ -n "$BACKUP_DIR_CUSTOM_CREATED" ]; then
      rm -rf "$BACKUP_DIR_CUSTOM_CREATED" || clean_ok=0
    fi
  fi

  local left_c left_v
  left_c="$(docker ps -a -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null | wc -l | tr -d '[:space:]')"
  left_v="$(docker volume ls -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null | wc -l | tr -d '[:space:]')"
  if [ "${left_c:-0}" != "0" ] || [ "${left_v:-0}" != "0" ] || [ "$clean_ok" != "1" ]; then
    say "passo 7 (limpeza projeto separado): fail (containers=${left_c:-?} volumes=${left_v:-?})"
    code=1
  else
    say "passo 7 (limpeza projeto separado): pass (containers=0 volumes=0)"
  fi

  if [ "$code" -eq 0 ] && [ "$RESULT_OK" -eq 1 ]; then
    say "RESULTADO: PASS"
  else
    say "RESULTADO: FAIL"
    [ "$code" -ne 0 ] || code=1
  fi
  exit "$code"
}

if [ -n "$WORK_DIR_ARG" ]; then
  WORK_DIR="$(canon_path "$WORK_DIR_ARG")"
  mkdir "$WORK_DIR" || { WORK_DIR=""; fail "não foi possível criar o work-dir"; }
else
  WORK_DIR="$(mktemp -d /tmp/finah-ensaio-f0.XXXXXX)"
fi
WORK_DIR_CREATED=1
chmod 700 "$WORK_DIR"
trap cleanup EXIT
trap 'exit 130' INT TERM

ENS_BACKUP_DIR="$WORK_DIR/backups"
[ -z "$ENS_BACKUP_DIR_ARG" ] || ENS_BACKUP_DIR="$(canon_path "$ENS_BACKUP_DIR_ARG")"
# mkdir sem -p: nunca reaproveita pasta. A limpeza só apaga a pasta informada depois de o script a criar.
mkdir "$ENS_BACKUP_DIR" || fail "não foi possível criar a pasta de backups do ensaio"
[ -z "$ENS_BACKUP_DIR_ARG" ] || BACKUP_DIR_CUSTOM_CREATED="$ENS_BACKUP_DIR"
# `live` faz o papel do /opt/finah (uma pasta só, onde o Compose é trocado a cada publicação); `estado`, o da guarda.
LIVE="$WORK_DIR/live"
STATE="$WORK_DIR/estado"
mkdir "$WORK_DIR/rclone" "$WORK_DIR/compose-old" "$WORK_DIR/compose-new" "$LIVE"
chmod 700 "$ENS_BACKUP_DIR" "$WORK_DIR/rclone" "$WORK_DIR/compose-old" "$WORK_DIR/compose-new" "$LIVE"

# Cópia do dump: o arquivo original da produção nunca é alterado.
cp -- "$DUMP_FILE" "$WORK_DIR/origem.dump"
chmod 600 "$WORK_DIR/origem.dump"
cp -- "$PROD_DIR/docker-compose.yml" "$WORK_DIR/compose-old/docker-compose.yml"
cp -- "$NEW_DIR/docker-compose.yml" "$WORK_DIR/compose-new/docker-compose.yml"

# Senhas efêmeras só para o ensaio (letras e números no Postgres; nunca impressas).
rand_alnum() { openssl rand -hex 24; }
ENS_PG_USER="finah"
ENS_PG_DB="finah"
ENS_PG_PASS="$(rand_alnum)"
ENS_APP_PASS="$(rand_alnum)"
ENS_PROV_PASS="$(rand_alnum)"
ENS_AUTH_SECRET="$(openssl rand -base64 33 | tr -d '\n')"
ENS_OPS_TOKEN="$(openssl rand -hex 32)"
ENS_LOGIN_EMAIL="ensaio-f0@finah.invalid"
printf 'Authorization: Bearer %s\n' "$ENS_OPS_TOKEN" > "$WORK_DIR/ops.hdr"
chmod 600 "$WORK_DIR/ops.hdr"
ENS_LOGIN_NAME="Ensaio F0"
ENS_LOGIN_PASS="$(rand_alnum)"

OLD_BACKUP_IMAGE="${ENS_OLD_BACKUP_IMAGE:-${PROJECT}-backup:old}"
NEW_BACKUP_IMAGE="${ENS_NEW_BACKUP_IMAGE:-${PROJECT}-backup:new}"
NEW_IMAGE_DEFAULT=0
if [ -z "$NEW_IMAGE" ]; then
  NEW_IMAGE="${PROJECT}-app:new"
  NEW_IMAGE_DEFAULT=1
fi

# Procura as 3 senhas do ensaio num texto de logs lido da entrada padrão. Retorna 0 se achou alguma (nunca imprime).
logs_expoem_senhas() {
  # Padrões por descritor (printf é do bash): senha em argumento apareceria no `ps`.
  grep -Fqf <(printf '%s\n' "$ENS_PG_PASS" "$ENS_APP_PASS" "$ENS_PROV_PASS")
}

write_rehearsal_env() {
  local app_img="$1" bk_img="$2"
  cat > "$WORK_DIR/.env" <<EOF
POSTGRES_USER=${ENS_PG_USER}
POSTGRES_PASSWORD=${ENS_PG_PASS}
POSTGRES_DB=${ENS_PG_DB}
FINAH_APP_DB_PASSWORD=${ENS_APP_PASS}
FINAH_PROVISIONER_DB_PASSWORD=${ENS_PROV_PASS}
AUTH_SECRET=${ENS_AUTH_SECRET}
OPS_HEALTH_TOKEN=${ENS_OPS_TOKEN}
APP_BIND=127.0.0.1
APP_PORT=${ENS_APP_PORT}
DB_PORT=${ENS_DB_PORT}
BACKUP_DIR=${ENS_BACKUP_DIR}
RCLONE_CONFIG_DIR=${WORK_DIR}/rclone
RCLONE_REMOTE=
BACKUP_AGE_RECIPIENT=
FINAH_IMAGE=${app_img}
ENS_BACKUP_IMAGE=${bk_img}
EOF
  chmod 600 "$WORK_DIR/.env"
  cp "$WORK_DIR/.env" "$LIVE/.env"
  chmod 600 "$LIVE/.env"
}

cat > "$WORK_DIR/compose.override.yml" <<EOF
name: ${PROJECT}
services:
  backup:
    image: \${ENS_BACKUP_IMAGE}
EOF

cp "$WORK_DIR/compose.override.yml" "$LIVE/docker-compose.override.yml"
write_rehearsal_env "$OLD_IMAGE" "$OLD_BACKUP_IMAGE"

# Etiquetas do ensaio para a imagem "no ar" e a anterior (na produção: finah:local e finah:previous).
APP_TAG="${PROJECT}-app:atual"
PREV_TAG="${PROJECT}-app:anterior"

# Todos os comandos usam a mesma pasta de projeto, como na produção: senão o Compose recriaria contêineres à toa.
dc() {
  local subdir="$1"; shift
  compose_clean -p "$PROJECT" \
    --project-directory "$LIVE" \
    -f "$WORK_DIR/$subdir/docker-compose.yml" \
    -f "$WORK_DIR/compose.override.yml" \
    --env-file "$WORK_DIR/.env" "$@"
}

# Confere o que o Compose de fato vai montar e publicar (docker compose config em JSON, sem imprimir valores):
# projeto, serviços, pastas montadas, portas publicadas e RCLONE_REMOTE.
verify_rendered_isolation() {
  local subdir="$1" cfg verdict
  command -v python3 >/dev/null 2>&1 || fail "python3 ausente: necessário para conferir o Compose renderizado"
  if [ "$subdir" = live ]; then
    # Como o publicar.sh e o deploy-guard.sh enxergam: arquivos da pasta, sem -p nem -f.
    cfg="$(cd "$LIVE" && env -i PATH="$PATH" HOME="${HOME:-/root}" ${DOCKER_ENV[@]+"${DOCKER_ENV[@]}"} COMPOSE_PROJECT_NAME="$PROJECT" \
      docker compose config --format json 2>/dev/null)" || fail "docker compose config falhou na pasta live"
  else
    cfg="$(dc "$subdir" config --format json 2>/dev/null)" || fail "docker compose config falhou em $subdir"
  fi
  verdict="$(printf '%s\n' "$cfg" | python3 -I -c '
import json, os, sys
cfg = json.load(sys.stdin)
project, work, bk, p1, p2 = sys.argv[1:6]
erros = []
if cfg.get("name") != project:
    erros.append("projeto renderizado difere do ensaio")
permitidos = {"db", "migrate", "app", "worker", "backup"}
servicos = cfg.get("services") or {}
# Volume ou rede externos, ou com name: fixo, poderiam ser os da produção (e o down -v apagaria o volume).
for tipo, rotulo in (("volumes", "volume"), ("networks", "rede")):
    for chave, item in (cfg.get(tipo) or {}).items():
        item = item or {}
        if item.get("external") or not str(item.get("name") or "").startswith(project + "_"):
            erros.append(rotulo + " de fora do projeto do ensaio: " + chave)
portas = {"app": p1, "db": p2}
extras = sorted(set(servicos) - permitidos)
if extras:
    erros.append("servicos fora do ensaio: " + ",".join(extras))
raizes = [os.path.realpath(work), os.path.realpath(bk)]
for nome, svc in servicos.items():
    if svc.get("network_mode"):
        erros.append(nome + ": network_mode não é permitido no ensaio")
    if svc.get("privileged"):
        erros.append(nome + ": privileged não é permitido no ensaio")
    for v in svc.get("volumes") or []:
        if v.get("type") == "bind":
            src = os.path.realpath(v.get("source") or "")
            if not any(src == r or src.startswith(r + os.sep) for r in raizes):
                erros.append(nome + ": pasta montada fora da pasta do ensaio")
    for pt in svc.get("ports") or []:
        if str(pt.get("host_ip", "")) != "127.0.0.1" or str(pt.get("published", "")) != portas.get(nome):
            erros.append(nome + ": porta publicada fora das portas do ensaio em 127.0.0.1")
    if nome == "backup":
        remoto = (svc.get("environment") or {}).get("RCLONE_REMOTE")
        if remoto:
            erros.append("RCLONE_REMOTE não está vazio no ensaio")
print("; ".join(erros))
' "$PROJECT" "$WORK_DIR" "$ENS_BACKUP_DIR" "$ENS_APP_PORT" "$ENS_DB_PORT" 2>/dev/null)" || fail "não foi possível conferir o Compose renderizado de $subdir"
  [ -z "$verdict" ] || fail "isolamento do Compose renderizado ($subdir): $verdict"
}

verify_rendered_isolation compose-old
verify_rendered_isolation compose-new
for d in compose-new compose-old; do
  cp "$WORK_DIR/$d/docker-compose.yml" "$LIVE/docker-compose.yml"
  verify_rendered_isolation live
done

# ─────────────────────────── auxiliares ───────────────────────────
BASE="http://127.0.0.1:${ENS_APP_PORT}"
JAR="$WORK_DIR/cookies.jar"

masked_host_ports() {
  if ! command -v ss >/dev/null 2>&1; then
    echo "ss-ausente"
    return 0
  fi
  # Mascara qualquer IP que não seja loopback/wildcard para nunca expor endereço interno ou público.
  ss -ltnH 2>/dev/null | awk -v p1="$ENS_APP_PORT" -v p2="$ENS_DB_PORT" '
    {
      addr = $4
      sub(/^.*:/, "", addr)
      port = addr
      host = $4
      sub(/:[^:]+$/, "", host)
      if ((host == "127.0.0.1" || host == "[::1]") && (port == p1 || port == p2)) next
      if (host == "127.0.0.1" || host == "[::1]" || host == "*" || host == "0.0.0.0" || host == "[::]") scope = host
      else scope = "ext"
      print "tcp " scope ":" port
    }
  ' | sort -u
}

extract_compose_ports() {
  local subdir="$1"
  dc "$subdir" config 2>/dev/null | awk '
    /^[a-zA-Z0-9_-]+:/ { svc=""; in_ports=0; next }
    /^  [a-zA-Z0-9_-]+:/ { svc=$1; sub(/:$/, "", svc); in_ports=0; next }
    /^    ports:/ { in_ports=1; next }
    in_ports && /^    [a-zA-Z0-9_-]+:/ { in_ports=0 }
    in_ports { print svc " " $0 }
  ' | sed -E 's/[[:space:]]+/ /g' | sort
}

file_sha256_or_absent() {
  if [ -r "$1" ]; then
    sha256sum "$1" | awk '{ print $1 }'
  else
    echo "ausente"
  fi
}

wait_db_healthy() {
  local subdir="$1" i cid st
  for i in $(seq 1 "$WAIT_TRIES"); do
    cid="$(dc "$subdir" ps -q db 2>/dev/null || true)"
    st="$( [ -n "$cid" ] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true )"
    [ "$st" = healthy ] && return 0
    sleep "$WAIT_SLEEP"
  done
  fail "db não ficou saudável a tempo"
}

wait_stack_ready() {
  local subdir="$1" i code bad r
  for i in $(seq 1 "$WAIT_TRIES"); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BASE/api/health" || true)"
    [ "$code" = 200 ] && break
    [ "$i" = "$WAIT_TRIES" ] && fail "app não respondeu 200 em /api/health (ultimo=$code)"
    sleep "$WAIT_SLEEP"
  done

  for i in $(seq 1 "$WAIT_TRIES"); do
    bad="$(dc "$subdir" ps --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null \
      | awk '$1 != "migrate" && ($2 != "running" || $3 == "starting" || $3 == "unhealthy")')"
    [ -z "$bad" ] && break
    [ "$i" = "$WAIT_TRIES" ] && fail "containers não ficaram saudáveis: $bad"
    sleep "$WAIT_SLEEP"
  done

  for i in $(seq 1 "$WAIT_TRIES"); do
    r="$(curl -s --max-time 5 -H "@$WORK_DIR/ops.hdr" "$BASE/api/health/ops" || true)"
    if grep -q '"worker":{"ok":true' <<<"$r" && grep -q '"jobs":{"ok":true,"status":"ok"' <<<"$r"; then
      return 0
    fi
    [ "$i" = "$WAIT_TRIES" ] && fail "worker ou geração diária não ficou ok em /api/health/ops"
    sleep "$WAIT_SLEEP"
  done
}

# Código HTTP de /api/health sem derrubar o ensaio (usado onde falhar é um resultado esperado a classificar).
health_code() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BASE/api/health" 2>/dev/null || true
}

wait_health_quiet() {
  local i
  for i in $(seq 1 "$WAIT_TRIES"); do
    [ "$(health_code)" = 200 ] && return 0
    sleep "$WAIT_SLEEP"
  done
  return 1
}

# IDs dos contêineres app e worker (um por linha, "svc id"), para saber se foram recriados.
app_worker_ids() {
  local subdir="$1" svc cid
  for svc in app worker; do
    cid="$(dc "$subdir" ps -q "$svc" 2>/dev/null | head -n 1 || true)"
    printf '%s %s\n' "$svc" "${cid:-ausente}"
  done
}

container_running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || true)" = true ]
}

# 0 se o ambiente do contêiner contém a senha do superusuário ou do provisioner.
container_has_privileged_env() {
  local env_dump
  env_dump="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null || true)"
  grep -Fqf <(printf '%s\n' "$ENS_PG_PASS" "$ENS_PROV_PASS") <<<"$env_dump"
}

migrate_exit_code() {
  local subdir="$1" cid
  cid="$(dc "$subdir" ps -a -q migrate 2>/dev/null | head -n 1 || true)"
  if [ -n "$cid" ]; then
    docker inspect -f '{{.State.ExitCode}}' "$cid" 2>/dev/null || echo missing
  else
    echo missing
  fi
}

roles_count() {
  dc "$1" exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c \
    "select count(*) from pg_roles where rolname in ('finah_app', 'finah_provisioner', 'finah_admin')" 2>/dev/null \
    | tr -d '[:space:]'
}

# ─── partida e acesso ao banco ───
# Com que usuário o contêiner entra no banco, pelo ambiente real dele: finah_app (e nenhuma credencial privilegiada),
# superusuario, ou outro.
usuario_do_conteiner() {
  local url_user
  url_user="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null \
    | sed -nE 's#^DATABASE_URL=postgres(ql)?://([^:@/]+)[:@].*#\2#p')"
  if [ "$url_user" = finah_app ] && ! container_has_privileged_env "$1"; then
    echo finah_app
  elif [ "$url_user" = "$ENS_PG_USER" ]; then
    echo superusuario
  else
    echo outro
  fi
}

# Quem está de fato conectado ao banco do app: finah_app, superusuario, misto ou nenhum.
usuario_das_conexoes() {
  curl -fsS "$BASE/api/health" >/dev/null 2>&1 || true
  dc "$1" exec -T backup psql -X -q -tA -d postgres -v ON_ERROR_STOP=1 -c "
    select usename || '|' || count(*) from pg_stat_activity where datname = '${ENS_PG_DB}' group by usename
  " 2>/dev/null | awk -F'|' -v u="$ENS_PG_USER" '
    $1 == u { s = 1; next }
    $1 == "finah_app" { a = 1; next }
    $1 != "" { o = 1 }
    END { if (o || (s && a)) print "misto"; else if (a) print "finah_app"; else if (s) print "superusuario"; else print "nenhum" }'
}

# Define PARTIDA pelo estado real. Os três sinais têm de concordar; sem opção para escolher nem para pular.
detecta_partida() {
  local papeis app worker conexoes svc cid
  papeis="$(roles_count compose-old)"
  for svc in app worker; do
    cid="$(dc compose-old ps -q "$svc" 2>/dev/null | head -n 1 || true)"
    [ -n "$cid" ] || fail "partida: contêiner $svc não encontrado"
    printf -v "$svc" '%s' "$(usuario_do_conteiner "$cid")"
  done
  conexoes="$(usuario_das_conexoes compose-old)"
  case "$papeis $app $worker $conexoes" in
    '0 superusuario superusuario superusuario') PARTIDA=antes-da-fase-0 ;;
    '3 finah_app finah_app finah_app') PARTIDA=fase-0 ;;
    *) fail "partida: estado misto ou desconhecido (papeis=${papeis:-?} app=${app} worker=${worker} conexoes=${conexoes})" ;;
  esac
  say "partida: ${PARTIDA} (papeis=${papeis} app=${app} worker=${worker} conexoes=${conexoes})"
}

# Retrato de quem existe e do que cada um pode no banco do app: atributos e membros dos papéis, donos e permissões de
# banco, schemas, tabelas, colunas, sequências, rotinas, tipos e permissões padrão. Só nomes; nada vai para a saída.
# acldefault: permissão nunca alterada (nula) e a mesma permissão escrita por extenso são a mesma coisa.
# pgboss entra sem o nome do objeto: o worker cria tabelas lá sozinho, todas com o mesmo dono e as mesmas permissões.
retrato_acesso() {
  dc "$1" exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 2>/dev/null <<'SQL' | LC_ALL=C sort -u > "$2"
with esquemas as (
  select oid, nspname, nspowner, nspacl from pg_namespace
  where nspname !~ '^pg_' and nspname <> 'information_schema'
), itens as (
  select 'banco ' || datname as item, datdba as dono, coalesce(datacl, acldefault('d', datdba)) as acl
  from pg_database where datname = current_database()
  union all
  select 'schema ' || nspname, nspowner, coalesce(nspacl, acldefault('n', nspowner)) from esquemas
  union all
  select 'relacao ' || n.nspname || '.' || case when n.nspname = 'pgboss' then '*' else c.relname end || ' ' || c.relkind::text,
    c.relowner, coalesce(c.relacl, acldefault(case when c.relkind = 'S' then 's' else 'r' end::"char", c.relowner))
  from pg_class c join esquemas n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  union all
  select 'coluna ' || n.nspname || '.' || c.relname || '.' || a.attname, c.relowner, a.attacl
  from pg_attribute a join pg_class c on c.oid = a.attrelid join esquemas n on n.oid = c.relnamespace
  where a.attacl is not null and not a.attisdropped
  union all
  select 'rotina ' || n.nspname || '.' || case when n.nspname = 'pgboss' then '*' else p.oid::regprocedure::text end,
    p.proowner, coalesce(p.proacl, acldefault('f', p.proowner))
  from pg_proc p join esquemas n on n.oid = p.pronamespace
  union all
  select 'tipo ' || n.nspname || '.' || t.typname, t.typowner, coalesce(t.typacl, acldefault('T', t.typowner))
  from pg_type t join esquemas n on n.oid = t.typnamespace
  where t.typtype in ('e', 'd') and n.nspname <> 'pgboss'
)
select 'papel ' || rolname || ' login=' || rolcanlogin || ' super=' || rolsuper || ' createdb=' || rolcreatedb
  || ' createrole=' || rolcreaterole || ' bypassrls=' || rolbypassrls || ' repl=' || rolreplication
  || ' inherit=' || rolinherit || ' conn=' || rolconnlimit || ' validade=' || coalesce(rolvaliduntil::text, '-')
from pg_roles where rolname !~ '^pg_'
union all
select 'membro ' || m.member::regrole || ' de ' || m.roleid::regrole || ' admin=' || m.admin_option from pg_auth_members m
union all
select 'ajuste ' || coalesce(nullif(s.setrole, 0)::regrole::text, '*') || ' '
  || coalesce((select datname from pg_database where oid = s.setdatabase), '*') || ' ' || array_to_string(s.setconfig, ',')
from pg_db_role_setting s
union all
select 'dono ' || item || ' ' || dono::regrole from itens
union all
select 'permissao ' || i.item || ' ' || case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
  || ' ' || x.privilege_type || ' repassa=' || x.is_grantable
from itens i cross join lateral aclexplode(i.acl) x
union all
select 'padrao ' || d.defaclrole::regrole || ' ' || coalesce((select nspname from pg_namespace where oid = d.defaclnamespace), '*')
  || ' ' || d.defaclobjtype::text || ' ' || case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
  || ' ' || x.privilege_type || ' repassa=' || x.is_grantable
from pg_default_acl d cross join lateral aclexplode(d.defaclacl) x;
SQL
  # Retrato vazio ou sem os papéis não compara nada: falha fechada.
  grep -q '^papel finah_app ' "$2" && grep -q '^permissao relacao public\.' "$2" \
    || fail "não foi possível tirar o retrato de papéis e permissões"
}

# confere_acesso <passo> <compose> [migrado]: papéis e permissões iguais aos do passo 1. Com `migrado` (a publicação
# chegou a aplicar as migrações) só saem da conta os itens que a 0013 apaga, por nome, e eles têm de ter sumido.
confere_acesso() {
  local passo="$1" antes="$ACESSO_ANTES" agora="$WORK_DIR/acesso_agora"
  retrato_acesso "$2" "$agora"
  if [ "${3:-}" = migrado ] && tem_0013; then
    antes="$WORK_DIR/acesso_esperado"
    grep -v -E ' public\.(bot_messages|bot_message_type|bot_message_status)[ .]' "$ACESSO_ANTES" > "$antes" || true
  fi
  if ! cmp -s "$antes" "$agora"; then
    say "  papeis_e_permissoes: diferente (sumiram=$(LC_ALL=C comm -23 "$antes" "$agora" | wc -l) surgiram=$(LC_ALL=C comm -13 "$antes" "$agora" | wc -l))"
    fail "$passo: papéis ou permissões do banco mudaram em relação à versão atual"
  fi
  say "  papeis_e_permissoes ($passo): igual ($(wc -l < "$agora" | tr -d '[:space:]') itens)"
}

# Imagem real de app e worker (uma por linha): diz qual versão está no ar, sem depender da etiqueta.
app_worker_imagens() {
  local svc cid
  for svc in app worker; do
    cid="$(dc "$1" ps -q "$svc" 2>/dev/null | head -n 1 || true)"
    printf '%s %s\n' "$svc" "$( [ -n "$cid" ] && docker inspect -f '{{.Image}}' "$cid" 2>/dev/null || echo ausente )"
  done
}

# Só partindo da fase 0: a versão atual está no ar de novo, inteira, com o mesmo acesso ao banco de antes.
confere_versao_atual_no_ar() {
  local passo="$1" svc cid
  [ "$(app_worker_imagens compose-old)" = "$IMAGENS_ANTES" ] || fail "$passo: app/worker não voltaram à imagem da versão atual"
  for svc in app worker; do
    cid="$(dc compose-old ps -q "$svc" 2>/dev/null | head -n 1 || true)"
    container_running "$cid" || fail "$passo: $svc não está rodando depois da volta"
    [ "$(usuario_do_conteiner "$cid")" = finah_app ] || fail "$passo: $svc não voltou com o acesso de finah_app"
  done
  [ "$(usuario_das_conexoes compose-old)" = finah_app ] || fail "$passo: conexões ao banco não são só de finah_app depois da volta"
  confere_acesso "$passo" compose-old migrado
}

# Contagens sem audit_log: o login com código de recuperação grava em audit_log, o resto não pode mudar.
counts_sem_audit() {
  grep -v '^public\.audit_log ' "$1" > "$2" || true
}
audit_log_count() {
  awk '$1 == "public.audit_log" { print $2 }' "$1"
}

# Mudanças esperadas da publicação (nomes escritos por extenso, nunca regra genérica de "tabela que sumiu"):
# a tabela bot_messages (apagada pela migração 0013) e o controle do próprio migrator, que cresce a cada migração.
# As duas saem da comparação de contagens e do hash e são conferidas à parte (confere_mudancas_esperadas).
counts_sem_esperadas() {
  grep -v -E '^(public\.bot_messages|drizzle\.__drizzle_migrations) ' "$1" > "$2" || true
}
count_de() {
  awk -v t="$2" '$1 == t { print $2 }' "$1"
}
journal_entradas() {
  local j="$NEW_DIR/drizzle/meta/_journal.json"
  [ -f "$j" ] || fail "diário de migrações não encontrado em --new-dir (drizzle/meta/_journal.json)"
  grep -c '"idx"' "$j" || true
}
tem_0013() { grep -q '"tag": *"0013_' "$NEW_DIR/drizzle/meta/_journal.json"; }
# Lista fechada: só public.bot_messages pode sumir, e só pela migração 0013. Com a 0013 no diário da fase 0 ela tem de
# estar AUSENTE depois (mesmo que tivesse linhas antes: a cópia real pode ter; só o número é mostrado). Sem a 0013 no
# diário, a tabela tem de continuar lá com a mesma contagem. As linhas dela, antes e depois, saem no relatório antes de
# qualquer reprovação. Outra tabela que some continua reprovando na comparação.
# Controle do migrator: depois tem de ter UMA linha por entrada do diário da fase 0 (nem a menos, nem a mais: o migrator
# do Drizzle pula sem erro uma migração com data menor que a última aplicada) e nunca menos do que tinha antes.
confere_mudancas_esperadas() {
  local antes="$1" depois="$2" n_diario mig_antes mig_depois bm_antes bm_depois
  bm_antes="$(count_de "$antes" public.bot_messages)"
  bm_depois="$(count_de "$depois" public.bot_messages)"
  say "bot_messages: linhas_antes=${bm_antes:-ausente} linhas_depois=${bm_depois:-ausente}"
  n_diario="$(journal_entradas)"
  mig_antes="$(count_de "$antes" drizzle.__drizzle_migrations)"
  mig_depois="$(count_de "$depois" drizzle.__drizzle_migrations)"
  [ -n "$mig_depois" ] || fail "controle de migrações (drizzle.__drizzle_migrations) ausente depois da fase 0"
  [ "$mig_depois" = "$n_diario" ] \
    || fail "migrações aplicadas (${mig_depois}) diferem das entradas do diário da fase 0 (${n_diario})"
  [ -z "$mig_antes" ] || [ "$mig_depois" -ge "$mig_antes" ] \
    || fail "migrações aplicadas diminuíram (antes=${mig_antes} depois=${mig_depois})"
  if tem_0013; then
    [ -z "$bm_depois" ] || fail "public.bot_messages deveria ter sido apagada pela migração 0013 (depois=${bm_depois})"
  elif [ -n "$bm_antes" ] && [ -z "$bm_depois" ]; then
    fail "public.bot_messages sumiu sem a migração 0013 no diário (linhas_antes=${bm_antes})"
  elif [ "$bm_depois" != "$bm_antes" ]; then
    fail "public.bot_messages mudou de ${bm_antes:-ausente} para ${bm_depois} sem ser apagada"
  fi
  say "mudancas_esperadas: pass (migracoes=${mig_depois}/${n_diario}, bot_messages linhas_antes=${bm_antes:-ausente} depois=${bm_depois:-ausente})"
}

measure_counts() {
  local subdir="$1" out="$2"
  dc "$subdir" exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 2>/dev/null <<'SQL' | sort > "$out"
select format('select %L || count(*) from only %I.%I', n.nspname || '.' || c.relname || ' ', n.nspname, c.relname)
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r'
  and c.relpersistence <> 't'
  and n.nspname !~ '^pg_'
  and n.nspname not in ('information_schema', 'pgboss')
order by n.nspname, c.relname
\gexec
SQL
}

measure_totals_hash() {
  local subdir="$1" cut_date="$2" counts_file="$3"
  {
    cat "$counts_file"
    dc "$subdir" exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$cut_date" 2>/dev/null <<'SQL'
select set_config('finah.data_corte', :'data', false) as ignorado \gset
select 'conta ' || a.id || ' ' || (a.opening_balance_cents + coalesce(sum(case
    when t.kind in ('INCOME','TRANSFER_IN','ADJUSTMENT_IN') then t.amount_cents else -t.amount_cents end), 0))
from public.bank_accounts a
left join public.transactions t on t.bank_account_id = a.id and t.status = 'POSTED' and t.deleted_at is null
  and t.posted_date <= current_setting('finah.data_corte')::date
group by a.id
union all
select 'carteira ' || w.id || ' ' || coalesce(sum(case when t.kind = 'INCOME' then t.amount_cents else -t.amount_cents end), 0)
from public.benefit_wallets w
left join public.transactions t on t.benefit_wallet_id = w.id and t.status = 'POSTED' and t.deleted_at is null
group by w.id
union all
select 'tx_sum ' || kind::text || ' ' || status::text || ' ' || coalesce(sum(amount_cents), 0)
from public.transactions
where deleted_at is null
group by kind, status
order by 1;
SQL
  } | sha256sum | awk '{ print $1 }'
}

smoke_login() {
  local code="$1" csrf sess http_home http_lanc
  rm -f "$JAR"
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")" = 307 ] \
    || fail "home sem sessão deveria responder 307"
  csrf="$(curl -fsS -c "$JAR" -b "$JAR" "$BASE/api/auth/csrf" | sed -E 's/.*"csrfToken":"([^"]+)".*/\1/')"
  [ -n "$csrf" ] || fail "não obtive csrfToken"
  # Sem 2FA: precisa recusar.
  curl -fsS -o /dev/null -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" \
    --data-urlencode "email=$ENS_LOGIN_EMAIL" \
    --data-urlencode "password=$ENS_LOGIN_PASS" \
    --data-urlencode "callbackUrl=$BASE/"
  sess="$(curl -fsS -b "$JAR" "$BASE/api/auth/session")"
  if grep -q '"name"' <<<"$sess"; then
    fail "login sem código 2FA não deveria criar sessão"
  fi
  # Com 2FA (código de recuperação de uso único do usuário sintético): precisa aceitar.
  curl -fsS -o /dev/null -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" \
    --data-urlencode "email=$ENS_LOGIN_EMAIL" \
    --data-urlencode "password=$ENS_LOGIN_PASS" \
    --data-urlencode "code=$code" \
    --data-urlencode "callbackUrl=$BASE/"
  sess="$(curl -fsS -b "$JAR" "$BASE/api/auth/session")"
  grep -q "\"name\":\"$ENS_LOGIN_NAME\"" <<<"$sess" || fail "login com 2FA falhou"
  http_home="$(curl -s -o /dev/null -w '%{http_code}' -b "$JAR" "$BASE/")"
  http_lanc="$(curl -s -o /dev/null -w '%{http_code}' -b "$JAR" "$BASE/lancamentos")"
  [ "$http_home" = 200 ] || fail "home não respondeu 200 após login (http=$http_home)"
  [ "$http_lanc" = 200 ] || fail "/lancamentos não respondeu 200 após login (http=$http_lanc)"
}

check_pg_stat_activity_no_super() {
  local subdir="$1" out super_conns app_conns
  # Garante atividade recente do app antes da leitura.
  curl -fsS "$BASE/api/health" >/dev/null 2>&1 || true
  out="$(dc "$subdir" exec -T backup psql -X -q -tA -d postgres -v ON_ERROR_STOP=1 -c "
    select usename || '|' || coalesce(nullif(application_name, ''), '(vazio)') || '|' || count(*)
    from pg_stat_activity
    where datname = '${ENS_PG_DB}'
    group by usename, application_name
    order by 1
  " 2>/dev/null)"
  super_conns="$(printf '%s\n' "$out" | awk -F'|' -v u="$ENS_PG_USER" '$1 == u { s += $3 } END { print s + 0 }')"
  app_conns="$(printf '%s\n' "$out" | awk -F'|' '$1 == "finah_app" { s += $3 } END { print s + 0 }')"
  while IFS='|' read -r u appn cnt; do
    [ -n "$u" ] || continue
    say "  pg_stat_activity: user=${u} app=${appn} count=${cnt}"
  done <<<"$out"
  if [ "$super_conns" -eq 0 ] && [ "$app_conns" -ge 1 ]; then
    say "prova_4_pg_stat_activity: pass (finah_app=${app_conns} super=${super_conns})"
  else
    say "prova_4_pg_stat_activity: fail (finah_app=${app_conns} super=${super_conns})"
    return 1
  fi
}

# ─────────────────────────── publicação e volta como no deploy (EDU-151) ───────────────────────────
NEW_SCRIPTS="$(canon_path "$NEW_DIR")/scripts"
PUBLICA_LOG="$WORK_DIR/publicar.log"
MIGRATE_LOG_FILE="$WORK_DIR/migrate.log"

# publica <compose-old|compose-new> <imagem> [compose extra, relativo à pasta live]
# "Envio do código" + "build" do deploy.yml (aqui, só a etiqueta) e o publicar.sh, sem -p nem -f, como no servidor.
publica() {
  cp "$WORK_DIR/$1/docker-compose.yml" "$LIVE/docker-compose.yml"
  docker tag "$2" "$APP_TAG"
  : >"$MIGRATE_LOG_FILE"
  (cd "$LIVE" && env -i PATH="$PATH" HOME="${HOME:-/root}" ${DOCKER_ENV[@]+"${DOCKER_ENV[@]}"} COMPOSE_PROJECT_NAME="$PROJECT" \
    GUARD_ENSAIO=1 GUARD_PROJECT="$PROJECT" STATE_DIR="$STATE" \
    COMPOSE_FILE="docker-compose.yml:docker-compose.override.yml${3:+:$3}" MIGRATE_LOG="$MIGRATE_LOG_FILE" \
    bash "$NEW_SCRIPTS/publicar.sh" --no-build) >"$PUBLICA_LOG" 2>&1
}
publica_migrate_exit() { sed -n 's/^publicar: migrate exit=//p' "$PUBLICA_LOG" 2>/dev/null | tail -n 1; }

# guarda <comando>: o deploy-guard.sh da fase 0 sobre a pasta live, só com as etiquetas e o projeto do ensaio.
guarda() {
  env -i PATH="$PATH" HOME="${HOME:-/root}" ${DOCKER_ENV[@]+"${DOCKER_ENV[@]}"} COMPOSE_PROJECT_NAME="$PROJECT" \
    GUARD_ENSAIO=1 GUARD_PROJECT="$PROJECT" GUARD_IMAGE="$APP_TAG" GUARD_PREVIOUS_IMAGE="$PREV_TAG" \
    bash "$NEW_SCRIPTS/deploy-guard.sh" "$1" "$LIVE" "$STATE" >"$WORK_DIR/guarda.log" 2>&1
}

# Passos do deploy.yml antes de publicar: guarda o Compose ao vivo, etiqueta a imagem no ar e marca o início.
antes_de_publicar() {
  rm -rf "$STATE"
  mkdir "$STATE"
  chmod 700 "$STATE"
  if [ "$PARTIDA" = fase-0 ]; then
    # O servidor já tem a marca da fase 0: com ela, a guarda recusa qualquer volta ao superusuário.
    guarda mark && [ -f "$STATE/fase0-aplicada" ] || fail "o Compose no ar não é o da fase 0 (marca da guarda não gravada)"
  fi
  guarda prepare-state || fail "deploy-guard prepare-state falhou no ensaio"
  docker tag "$APP_TAG" "$PREV_TAG"
  guarda start-publish || fail "deploy-guard start-publish falhou no ensaio"
}

# ─────────────────────────── preparação de imagens ───────────────────────────
if [ "$SKIP_BUILD" != 1 ]; then
  if docker image inspect finah-backup:local >/dev/null 2>&1; then
    docker tag finah-backup:local "$OLD_BACKUP_IMAGE"
    EPHEMERAL_IMAGES+=("$OLD_BACKUP_IMAGE")
  else
    docker build -q -t "$OLD_BACKUP_IMAGE" "$PROD_DIR/docker/backup" >/dev/null
    EPHEMERAL_IMAGES+=("$OLD_BACKUP_IMAGE")
  fi
  if [ "$NEW_IMAGE_DEFAULT" = 1 ]; then
    # Imagem padrão do ensaio: nunca reaproveita sobra de execução morta; sempre reconstrói.
    if docker image inspect "$NEW_IMAGE" >/dev/null 2>&1; then
      fail "imagem do ensaio já existe (sobra de execução anterior): remova com 'docker rmi $NEW_IMAGE' e rode de novo"
    fi
    docker build -q -t "$NEW_IMAGE" "$NEW_DIR" >/dev/null
    EPHEMERAL_IMAGES+=("$NEW_IMAGE")
  elif ! docker image inspect "$NEW_IMAGE" >/dev/null 2>&1; then
    docker build -q -t "$NEW_IMAGE" "$NEW_DIR" >/dev/null
    EPHEMERAL_IMAGES+=("$NEW_IMAGE")
  fi
  docker build -q -t "$NEW_BACKUP_IMAGE" "$NEW_DIR/docker/backup" >/dev/null
  EPHEMERAL_IMAGES+=("$NEW_BACKUP_IMAGE")
fi

# Baseline de exposição antes de subir qualquer contêiner do ensaio.
PORTS_ANTES="$WORK_DIR/ports_antes"
masked_host_ports > "$PORTS_ANTES"
NGINX_SHA_ANTES="$(file_sha256_or_absent "$NGINX_CONF")"
COMPOSE_PORTS_OLD="$WORK_DIR/compose_ports_old"
COMPOSE_PORTS_NEW="$WORK_DIR/compose_ports_new"
extract_compose_ports compose-old > "$COMPOSE_PORTS_OLD"
extract_compose_ports compose-new > "$COMPOSE_PORTS_NEW"

# ─────────────────────────── PASSO 1: versão atual ───────────────────────────
say "$MARCA_PARTIDAS"
say "passo 1: subindo versão atual com cópia do dump"
ACTIVE_COMPOSE_SUBDIR="compose-old"
docker tag "$OLD_IMAGE" "$APP_TAG"
EPHEMERAL_IMAGES+=("$APP_TAG" "$PREV_TAG")
write_rehearsal_env "$APP_TAG" "$OLD_BACKUP_IMAGE"
dc compose-old up -d --no-build db backup >/dev/null
wait_db_healthy compose-old

# Restaura a cópia do dump no banco isolado do projeto separado.
dc compose-old exec -T backup sh -ec \
  'PGOPTIONS="-c log_min_messages=panic -c log_min_error_statement=panic" pg_restore --no-owner --no-privileges --exit-on-error --dbname="$PGDATABASE"' \
  < "$WORK_DIR/origem.dump" >/dev/null 2>&1 || fail "pg_restore da cópia do dump falhou"

dc compose-old up -d --no-build --remove-orphans >/dev/null
wait_stack_ready compose-old

PG_HBA_ANTES="$(dc compose-old exec -T db sh -ec 'sha256sum "$PGDATA/pg_hba.conf" | awk "{print \$1}"' 2>/dev/null)"
CUT_DATE="$(TZ=America/Sao_Paulo date +%F)"
COUNTS_ANTES="$WORK_DIR/counts_antes"
measure_counts compose-old "$COUNTS_ANTES"
COUNTS_ANTES_FILTRADO="$WORK_DIR/counts_antes_filtrado"
counts_sem_esperadas "$COUNTS_ANTES" "$COUNTS_ANTES_FILTRADO"
HASH_ANTES="$(measure_totals_hash compose-old "$CUT_DATE" "$COUNTS_ANTES_FILTRADO")"
NUM_TABELAS_ANTES="$(wc -l < "$COUNTS_ANTES" | tr -d '[:space:]')"
[ "${NUM_TABELAS_ANTES:-0}" -ge 1 ] || fail "nenhuma tabela medida na versão atual"
say "passo 1 (versao atual): pass (tabelas=${NUM_TABELAS_ANTES})"

detecta_partida
if [ "$PARTIDA" = fase-0 ]; then
  ACESSO_ANTES="$WORK_DIR/acesso_antes"
  retrato_acesso compose-old "$ACESSO_ANTES"
  IMAGENS_ANTES="$(app_worker_imagens compose-old)"
fi

# ─────────────────────────── PASSO 4b: publicação que falha e volta, com o script do deploy ───────────────────────────
# Roda aqui (e não depois do passo 4) porque precisa do banco como a versão atual o deixou: sem os papéis (partida antes
# da fase 0) ou com os papéis da versão atual (partida da fase 0). Critério: se o banco não for atualizado, a versão nova
# não entra e app/worker antigos continuam os mesmos contêineres, rodando e respondendo.
if [ "$PARTIDA" = fase-0 ]; then
  say "passo 4b: publicação que falha e volta automática (executado depois do passo 1; banco com os papéis da versão atual)"
else
  say "passo 4b: publicação que falha e volta automática (executado depois do passo 1; banco ainda sem papéis)"
  [ "$(roles_count compose-old)" = 0 ] || fail "passo 4b: o banco já tem papéis antes da hora"
fi
IDS_4B_ANTES="$(app_worker_ids compose-old)"
if grep -Fq 'ausente' <<<"$IDS_4B_ANTES"; then fail "passo 4b: app ou worker não encontrado antes do teste"; fi
SHA_COMPOSE_OLD="$(file_sha256_or_absent "$WORK_DIR/compose-old/docker-compose.yml")"

# Falhas forçadas por um Compose extra só do ensaio: senha errada em um dos dois acessos do migrate.
cat > "$WORK_DIR/compose.falha-roles.yml" <<EOF
services:
  migrate:
    environment:
      ADMIN_DATABASE_URL: postgres://${ENS_PG_USER}:senha-errada-ensaio@db:5432/${ENS_PG_DB}
EOF
cat > "$WORK_DIR/compose.falha-migrate.yml" <<EOF
services:
  migrate:
    environment:
      PROVISIONER_DATABASE_URL: postgres://finah_provisioner:senha-errada-ensaio@db:5432/${ENS_PG_DB}
EOF

confere_intactos() {
  local ids
  ids="$(app_worker_ids compose-old)"
  [ "$ids" = "$IDS_4B_ANTES" ] || fail "$1: app/worker foram recriados (não falhou fechado)"
  while read -r svc cid; do
    container_running "$cid" || fail "$1: $svc não está rodando depois da falha do migrate"
  done <<<"$ids"
  wait_health_quiet || fail "$1: /api/health não respondeu 200 depois da falha do migrate"
}

# publica_com_falha <passo> <compose extra> <o que quebrou> <arquivo para o log do migrate>
publica_com_falha() {
  antes_de_publicar
  if publica compose-new "$NEW_IMAGE" "$2"; then
    fail "$1: a publicação deveria falhar com $3 quebrado"
  fi
  # O log do migrate que falhou é conferido agora e de novo na prova 7.
  cp "$MIGRATE_LOG_FILE" "$4"
  chmod 600 "$4"
  if logs_expoem_senhas < "$4"; then
    fail "$1: senha do ensaio apareceu nos logs do migrate que falhou"
  fi
  EXIT_FALHA="$(publica_migrate_exit)"
  case "$EXIT_FALHA" in
    0|'') fail "$1: migrate deveria terminar com exit diferente de 0 (exit=${EXIT_FALHA:-nao rodou})" ;;
  esac
  confere_intactos "$1"
}

migrate_started_at() {
  local cid
  cid="$(dc compose-old ps -a -q migrate 2>/dev/null | head -n 1 || true)"
  [ -z "$cid" ] || docker inspect -f '{{.State.StartedAt}}' "$cid" 2>/dev/null || true
}

# A volta real do deploy. Antes da fase 0, saída 3 é a esperada: o Compose anterior ainda usa o superusuário.
# Partindo da fase 0 a volta tem de ser completa e sem ressalva: só 0.
roda_volta() {
  VOLTA_CODE=0
  guarda rollback || VOLTA_CODE=$?
  case "$PARTIDA $VOLTA_CODE" in
    'fase-0 0' | 'antes-da-fase-0 0' | 'antes-da-fase-0 3') ;;
    *) fail "$1: a volta do deploy-guard falhou (saida=$VOLTA_CODE)" ;;
  esac
}
volta_pela_guarda() {
  roda_volta "$1"
  [ "$(file_sha256_or_absent "$LIVE/docker-compose.yml")" = "$SHA_COMPOSE_OLD" ] \
    || fail "$1: o Compose anterior não voltou"
  confere_intactos "$1"
  wait_stack_ready compose-old
}

# 4b.1: o primeiro roles.mjs falha. Os papéis continuam ausentes (ou, partindo da fase 0, idênticos aos de antes) e
# app/worker nem são tocados.
ACTIVE_COMPOSE_SUBDIR="compose-new"
write_rehearsal_env "$APP_TAG" "$NEW_BACKUP_IMAGE"
LOGS_4B1="$WORK_DIR/logs_4b1_migrate"
publica_com_falha "passo 4b.1" ../compose.falha-roles.yml roles.mjs "$LOGS_4B1"
if [ "$PARTIDA" = fase-0 ]; then
  confere_acesso "passo 4b.1" compose-new
  PAPEIS_4B1=iguais
else
  [ "$(roles_count compose-new)" = 0 ] || fail "passo 4b.1: papéis apareceram apesar da falha do roles.mjs"
  PAPEIS_4B1=0
fi
say "  4b.1_falha_roles_falha_fechada: pass (migrate_exit=${EXIT_FALHA} papeis=${PAPEIS_4B1} app_worker=intactos)"

# 4b.2: a volta automática repõe Compose e imagem anteriores sem recriar app/worker.
T0="$(date +%s)"
volta_pela_guarda "passo 4b.2"
TEMPO_VOLTA_4B2="$(( $(date +%s) - T0 ))"
if [ "$PARTIDA" = fase-0 ]; then
  confere_acesso "passo 4b.2" compose-old
  TEMPO_VOLTA_4B2="tempo_volta_sem_troca_s=${TEMPO_VOLTA_4B2}"
else
  [ "$(roles_count compose-old)" = 0 ] || fail "passo 4b.2: papéis apareceram durante a volta"
  TEMPO_VOLTA_4B2="tempo_volta_completa_sem_papeis_s=${TEMPO_VOLTA_4B2}"
fi
say "  4b.2_volta_real_pela_guarda: pass (saida_guarda=${VOLTA_CODE} app_worker=intactos) ${TEMPO_VOLTA_4B2}"

# 4b.3: o roles.mjs passa e o acesso do finah_provisioner falha (desde a EDU-210, o primeiro a usá-lo é o
# `central migrate`, antes do migrate.mjs). Mesmo critério, e a volta outra vez.
LOGS_4B3="$WORK_DIR/logs_4b3_migrate"
publica_com_falha "passo 4b.3" ../compose.falha-migrate.yml "o acesso do finah_provisioner" "$LOGS_4B3"
volta_pela_guarda "passo 4b.3"
[ "$PARTIDA" != fase-0 ] || confere_acesso "passo 4b.3" compose-old
say "  4b.3_falha_migrate_e_volta: pass (migrate_exit=${EXIT_FALHA} saida_guarda=${VOLTA_CODE} app_worker=intactos)"

# 4b.4: o migrate passa, os serviços são trocados e a versão nova não responde. A volta sobe a anterior.
cat > "$WORK_DIR/compose.falha-app.yml" <<EOF
services:
  app:
    command: [sleep, infinity]
EOF
antes_de_publicar
publica compose-new "$NEW_IMAGE" ../compose.falha-app.yml || fail "passo 4b.4: a publicação deveria chegar à troca"
LOGS_4B4="$WORK_DIR/logs_4b4_migrate"
cp "$MIGRATE_LOG_FILE" "$LOGS_4B4"
chmod 600 "$LOGS_4B4"
IDS_4B4_NOVOS="$(app_worker_ids compose-new)"
[ "$IDS_4B4_NOVOS" != "$IDS_4B_ANTES" ] || fail "passo 4b.4: app/worker não foram trocados"
[ "$(health_code)" != 200 ] || fail "passo 4b.4: a versão quebrada respondeu 200"
MIGRATE_ANTES_DA_VOLTA="$(migrate_started_at)"
T0="$(date +%s)"
roda_volta "passo 4b.4"
[ "$(file_sha256_or_absent "$LIVE/docker-compose.yml")" = "$SHA_COMPOSE_OLD" ] \
  || fail "passo 4b.4: o Compose anterior não voltou"
[ "$(app_worker_ids compose-old)" != "$IDS_4B4_NOVOS" ] || fail "passo 4b.4: a volta não recriou app/worker"
[ "$(migrate_started_at)" = "$MIGRATE_ANTES_DA_VOLTA" ] || fail "passo 4b.4: a volta rodou o migrate"
wait_stack_ready compose-old
[ "$PARTIDA" != fase-0 ] || confere_versao_atual_no_ar "passo 4b.4"
say "  4b.4_falha_depois_da_troca_e_volta: pass (saida_guarda=${VOLTA_CODE}) tempo_volta_apos_troca_s=$(( $(date +%s) - T0 ))"
ACTIVE_COMPOSE_SUBDIR="compose-old"
say "passo 4b (publicacao que falha e volta): pass"

# ─────────────────────────── PASSO 2: aplica fase 0 + provas ───────────────────────────
say "passo 2: aplicando fase 0 e conferindo igualdade e provas da Cibersecurity"
ACTIVE_COMPOSE_SUBDIR="compose-new"
write_rehearsal_env "$APP_TAG" "$NEW_BACKUP_IMAGE"
antes_de_publicar
publica compose-new "$NEW_IMAGE" || fail "passo 2: migrate não terminou com exit=0 (exit=$(publica_migrate_exit))"
wait_stack_ready compose-new
[ "$(publica_migrate_exit)" = 0 ] || fail "passo 2: migrate não terminou com exit=0"
LOGS_P2="$WORK_DIR/logs_p2_migrate"
cp "$MIGRATE_LOG_FILE" "$LOGS_P2"
chmod 600 "$LOGS_P2"
say "migrate_exit: pass (exit=0)"

guarda mark || fail "passo 2: deploy-guard mark falhou"
IDS_P2="$(app_worker_ids compose-new)"
if [ "$PARTIDA" = fase-0 ]; then
  # A versão atual já usa finah_app: a volta não é recusada, então tem de acontecer de verdade. Depois publica outra vez,
  # e os passos seguintes continuam sobre essa segunda publicação.
  [ "$(app_worker_imagens compose-new)" != "$IMAGENS_ANTES" ] || fail "passo 2: app/worker não estão na imagem nova"
  MIGRATE_ANTES_DA_VOLTA="$(migrate_started_at)"
  T0="$(date +%s)"
  roda_volta "passo 2"
  ACTIVE_COMPOSE_SUBDIR="compose-old"
  [ "$(file_sha256_or_absent "$LIVE/docker-compose.yml")" = "$SHA_COMPOSE_OLD" ] || fail "passo 2: o Compose anterior não voltou"
  IDS_P2_VOLTA="$(app_worker_ids compose-old)"
  while read -r svc cid; do
    ! grep -Fqx "$svc $cid" <<<"$IDS_P2" || fail "passo 2: a volta não recriou $svc"
  done <<<"$IDS_P2_VOLTA"
  [ "$(migrate_started_at)" = "$MIGRATE_ANTES_DA_VOLTA" ] || fail "passo 2: a volta rodou o migrate"
  wait_stack_ready compose-old
  confere_versao_atual_no_ar "passo 2"
  say "  volta_para_a_versao_atual: pass (saida_guarda=${VOLTA_CODE}) tempo_volta_versao_atual_s=$(( $(date +%s) - T0 ))"

  ACTIVE_COMPOSE_SUBDIR="compose-new"
  antes_de_publicar
  publica compose-new "$NEW_IMAGE" || fail "passo 2: a publicação refeita falhou (exit=$(publica_migrate_exit))"
  cat "$MIGRATE_LOG_FILE" >> "$LOGS_P2"
  wait_stack_ready compose-new
  [ "$(publica_migrate_exit)" = 0 ] || fail "passo 2: migrate da publicação refeita não terminou com exit=0"
  [ "$(app_worker_imagens compose-new)" != "$IMAGENS_ANTES" ] || fail "passo 2: a publicação refeita não pôs a imagem nova"
  guarda mark || fail "passo 2: deploy-guard mark falhou na publicação refeita"
  confere_acesso "passo 2, publicação refeita" compose-new migrado
  say "  publicacao_refeita: pass (migrate_exit=0)"
else
  # Com a fase 0 publicada, a guarda grava a marca e recusa a volta que devolveria o superusuário.
  VOLTA_CODE=0
  guarda rollback || VOLTA_CODE=$?
  [ "$VOLTA_CODE" = 2 ] || fail "passo 2: a guarda deveria recusar a volta ao superusuário (saida=$VOLTA_CODE)"
  [ "$(app_worker_ids compose-new)" = "$IDS_P2" ] || fail "passo 2: app/worker mudaram na volta recusada"
  say "  volta_ao_superusuario_recusada: pass"
fi

COUNTS_DEPOIS="$WORK_DIR/counts_depois"
measure_counts compose-new "$COUNTS_DEPOIS"
COUNTS_DEPOIS_FILTRADO="$WORK_DIR/counts_depois_filtrado"
counts_sem_esperadas "$COUNTS_DEPOIS" "$COUNTS_DEPOIS_FILTRADO"
HASH_DEPOIS="$(measure_totals_hash compose-new "$CUT_DATE" "$COUNTS_DEPOIS_FILTRADO")"
confere_mudancas_esperadas "$COUNTS_ANTES" "$COUNTS_DEPOIS"

if diff -u "$COUNTS_ANTES_FILTRADO" "$COUNTS_DEPOIS_FILTRADO" >/dev/null 2>&1; then
  say "contagens_tabelas: igual ($(wc -l < "$COUNTS_ANTES_FILTRADO" | tr -d '[:space:]') tabelas)"
else
  say "contagens_tabelas: diferente"
  awk '
    NR == FNR { a[$1] = $2; next }
    { b[$1] = $2 }
    END {
      for (t in a) if (!(t in b) || a[t] != b[t]) printf "[ensaio-f0]   dif %s antes=%s depois=%s\n", t, a[t], (t in b ? b[t] : "ausente")
      for (t in b) if (!(t in a)) printf "[ensaio-f0]   dif %s antes=ausente depois=%s\n", t, b[t]
    }
  ' "$COUNTS_ANTES_FILTRADO" "$COUNTS_DEPOIS_FILTRADO"
  fail "contagens diferiram após aplicar fase 0"
fi

if [ "$HASH_ANTES" = "$HASH_DEPOIS" ]; then
  say "hash_totais: igual"
else
  say "hash_totais: diferente"
  fail "hash de saldos/totais diferiu após aplicar fase 0"
fi

# Prova 2: pg_roles e privilégios CONNECT.
ROLES_OUT="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "
  select rolname || '|' || rolcanlogin || '|' || rolsuper || '|' || rolcreatedb || '|' || rolcreaterole || '|' || rolbypassrls || '|' || rolreplication
  from pg_roles
  where rolname in ('finah_app', 'finah_provisioner', 'finah_admin')
  order by rolname
" 2>/dev/null)"
PUBLIC_CONN="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "select has_database_privilege('public', current_database(), 'CONNECT')" 2>/dev/null)"
ADMIN_CONN="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "select has_database_privilege('finah_admin', current_database(), 'CONNECT')" 2>/dev/null)"

PROVA2_OK=1
grep -qx 'finah_app|true|false|false|false|false|false' <<<"$ROLES_OUT" || PROVA2_OK=0
grep -qx 'finah_provisioner|true|false|true|false|false|false' <<<"$ROLES_OUT" || PROVA2_OK=0
grep -qx 'finah_admin|false|false|false|false|false|false' <<<"$ROLES_OUT" || PROVA2_OK=0
[ "$PUBLIC_CONN" = f ] || PROVA2_OK=0
[ "$ADMIN_CONN" = f ] || PROVA2_OK=0
while IFS='|' read -r rn rlog rsup rcdb rcrl rbyp rrep; do
  [ -n "$rn" ] || continue
  say "  pg_roles: ${rn} login=${rlog} super=${rsup} createdb=${rcdb} createrole=${rcrl} bypassrls=${rbyp} repl=${rrep}"
done <<<"$ROLES_OUT"
say "  db_connect: public=${PUBLIC_CONN} finah_admin=${ADMIN_CONN}"
[ "$PROVA2_OK" = 1 ] || fail "prova 2 (pg_roles/CONNECT) falhou"
say "prova_2_pg_roles: pass"

# Prova 3: donos, permissões e recusas reais conectado como finah_app.
OWN_APP_PUB="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "
  select
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_roles r on r.oid = c.relowner
      where n.nspname in ('public', 'drizzle') and r.rolname = 'finah_app')
  + (select count(*) from pg_namespace n join pg_roles r on r.oid = n.nspowner
      where n.nspname in ('public', 'drizzle') and r.rolname = 'finah_app')
  + (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles r on r.oid = p.proowner
      where n.nspname in ('public', 'drizzle') and r.rolname = 'finah_app')
" 2>/dev/null)"
PGBOSS_OWNER="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "
  select coalesce((select r.rolname from pg_namespace n join pg_roles r on r.oid = n.nspowner where n.nspname = 'pgboss'), 'ausente')
" 2>/dev/null)"
PUBLIC_GRANTS="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "
  select count(*) from information_schema.role_table_grants
  where grantee = 'PUBLIC' and table_schema not in ('pg_catalog', 'information_schema')
" 2>/dev/null)"
APP_EXTRA_GRANTS="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "
  select count(*) from information_schema.role_table_grants
  where grantee = 'finah_app' and table_schema in ('public', 'drizzle')
    and privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
" 2>/dev/null)"
AUDIT_EXTRA_GRANTS="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "
  select count(*) from information_schema.role_table_grants
  where grantee = 'finah_app' and table_schema = 'public' and table_name = 'audit_log'
    and privilege_type not in ('SELECT', 'INSERT')
" 2>/dev/null)"

# Testes negativos reais como finah_app.
app_sql_must_fail() {
  local label="$1" sql="$2" recusa="$3" err rc=0
  err="$(dc compose-new exec -T -e PGUSER=finah_app -e PGPASSWORD="$ENS_APP_PASS" backup \
      psql -X -q -v ON_ERROR_STOP=1 -c "$sql" 2>&1 >/dev/null)" || rc=$?
  if [ "$rc" = 0 ]; then
    say "  negativo_${label}: fail (era esperado recusar)"
    return 1
  fi
  # Só conta a recusa do objeto testado; senha errada, queda de conexão ou recusa de outra coisa não provam nada.
  if ! grep -Eq "ERROR: +${recusa}\b" <<<"$err"; then
    say "  negativo_${label}: fail (falhou por outro motivo, não por permissão)"
    return 1
  fi
  say "  negativo_${label}: pass (recusado por permissão)"
}

PROVA3_OK=1
[ "$OWN_APP_PUB" = 0 ] || PROVA3_OK=0
[ "$PGBOSS_OWNER" = finah_app ] || PROVA3_OK=0
[ "$PUBLIC_GRANTS" = 0 ] || PROVA3_OK=0
[ "$APP_EXTRA_GRANTS" = 0 ] || PROVA3_OK=0
[ "$AUDIT_EXTRA_GRANTS" = 0 ] || PROVA3_OK=0
# Nada pode ter nascido com outro dono enquanto a versão anterior rodava sobre o banco novo.
DONOS_ERRADOS="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "
  select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_roles r on r.oid = c.relowner
  where c.relkind in ('r', 'p', 'v', 'm', 'S')
    and ((n.nspname in ('public', 'drizzle') and r.rolname <> 'finah_provisioner')
      or (n.nspname = 'pgboss' and r.rolname <> 'finah_app'))
" 2>/dev/null)"
[ "$DONOS_ERRADOS" = 0 ] || PROVA3_OK=0
say "  donos_inesperados: ${DONOS_ERRADOS}"
say "  donos_permissoes: finah_app_em_public_drizzle=${OWN_APP_PUB} pgboss_owner=${PGBOSS_OWNER} grants_public=${PUBLIC_GRANTS} grants_extras_app=${APP_EXTRA_GRANTS} grants_extras_audit=${AUDIT_EXTRA_GRANTS}"
app_sql_must_fail create_table 'create table public._ensaio_f0_proibido (id int)' \
  'permission denied for schema public' || PROVA3_OK=0
app_sql_must_fail drop_transactions 'drop table public.transactions' \
  'must be owner of table transactions' || PROVA3_OK=0
app_sql_must_fail update_audit_log 'update public.audit_log set action = action where false' \
  'permission denied for table audit_log' || PROVA3_OK=0
app_sql_must_fail delete_audit_log 'delete from public.audit_log where false' \
  'permission denied for table audit_log' || PROVA3_OK=0
[ "$PROVA3_OK" = 1 ] || fail "prova 3 (donos/permissões/recusas) falhou"
say "prova_3_donos_permissoes: pass"

# Prova 4: pg_stat_activity + ausência de credenciais privilegiadas em app e worker.
check_pg_stat_activity_no_super compose-new || fail "prova 4 (pg_stat_activity) falhou"
ENV_LEAK=0
for svc in app worker; do
  cid="$(dc compose-new ps -q "$svc" 2>/dev/null | head -n 1 || true)"
  [ -n "$cid" ] || fail "container $svc não encontrado"
  env_dump="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$cid" 2>/dev/null)"
  if grep -Fqf <(printf '%s\n' "$ENS_PG_PASS" "$ENS_PROV_PASS") <<<"$env_dump"; then
    say "  env_${svc}: fail (credencial privilegiada presente)"
    ENV_LEAK=1
  elif ! grep -Eq '^DATABASE_URL=postgres(ql)?://finah_app:' <<<"$env_dump"; then
    say "  env_${svc}: fail (DATABASE_URL não usa finah_app)"
    ENV_LEAK=1
  else
    say "  env_${svc}: pass (finah_app; sem superusuário nem provisioner)"
  fi
done
[ "$ENV_LEAK" = 0 ] || fail "prova 4 (ambiente app/worker) falhou"
say "prova_4_env_containers: pass"

# Prova 7: password_encryption, log_statement e ausência de senhas nos logs.
PWD_ENC="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "show password_encryption" 2>/dev/null)"
LOG_STMT="$(dc compose-new exec -T backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "show log_statement" 2>/dev/null)"
LOGS_ALL="$(dc compose-new logs db migrate app worker 2>&1 || true; cat "$LOGS_P2")"
PROVA7_OK=1
[ "$PWD_ENC" = scram-sha-256 ] || PROVA7_OK=0
case "$LOG_STMT" in ddl|all) PROVA7_OK=0 ;; esac
if grep -Eqi '(create|alter)[[:space:]]+role.*password' <<<"$LOGS_ALL"; then
  say "  logs_create_role_password: fail (encontrado)"
  PROVA7_OK=0
else
  say "  logs_create_role_password: pass (0 ocorrencias)"
fi
if logs_expoem_senhas <<<"$LOGS_ALL" || logs_expoem_senhas < "$LOGS_4B1" || logs_expoem_senhas < "$LOGS_4B3" \
  || logs_expoem_senhas < "$LOGS_4B4"; then
  say "  logs_senhas_ensaio: fail (encontrada)"
  PROVA7_OK=0
else
  say "  logs_senhas_ensaio: pass (0 ocorrencias)"
fi
say "  postgres_config: password_encryption=${PWD_ENC} log_statement=${LOG_STMT}"
[ "$PROVA7_OK" = 1 ] || fail "prova 7 (senhas e logs) falhou"
say "prova_7_senhas_logs: pass"

# Prova 8: nada novo exposto (portas do host, compose config, db loopback, nginx, pg_hba).
PORTS_DEPOIS="$WORK_DIR/ports_depois"
masked_host_ports > "$PORTS_DEPOIS"
NGINX_SHA_DEPOIS="$(file_sha256_or_absent "$NGINX_CONF")"
PG_HBA_DEPOIS="$(dc compose-new exec -T db sh -ec 'sha256sum "$PGDATA/pg_hba.conf" | awk "{print \$1}"' 2>/dev/null)"
PROVA8_OK=1
if diff -u "$PORTS_ANTES" "$PORTS_DEPOIS" >/dev/null 2>&1; then
  say "  portas_host: igual"
else
  say "  portas_host: diferente"
  PROVA8_OK=0
fi
if diff -u "$COMPOSE_PORTS_OLD" "$COMPOSE_PORTS_NEW" >/dev/null 2>&1; then
  say "  compose_ports: igual"
else
  say "  compose_ports: diferente"
  PROVA8_OK=0
fi
DB_PORT_MAP="$(dc compose-new port db 5432 2>/dev/null || true)"
if [[ "$DB_PORT_MAP" == "127.0.0.1:${ENS_DB_PORT}" ]]; then
  say "  db_sem_porta_publica: pass"
else
  say "  db_sem_porta_publica: fail"
  PROVA8_OK=0
fi
if [ "$NGINX_SHA_ANTES" = "ausente" ] && [ "$NGINX_SHA_DEPOIS" = "ausente" ]; then
  say "  nginx_config: ausente"
elif [ "$NGINX_SHA_ANTES" = "$NGINX_SHA_DEPOIS" ]; then
  say "  nginx_config: igual"
else
  say "  nginx_config: diferente"
  PROVA8_OK=0
fi
if [ "$PG_HBA_ANTES" = "$PG_HBA_DEPOIS" ]; then
  say "  pg_hba: igual"
else
  say "  pg_hba: diferente"
  PROVA8_OK=0
fi
[ "$PROVA8_OK" = 1 ] || fail "prova 8 (exposição/portas/nginx/pg_hba) falhou"
say "prova_8_exposicao: pass"

# Prova 9: db:seed recusado (ou removido) em produção.
if ! dc compose-new run --rm --no-deps --entrypoint sh app -c 'test -f /app/dist/seed.mjs' >/dev/null 2>&1; then
  say "prova_9_db_seed_producao: pass (ausente_na_imagem)"
else
  if dc compose-new run --rm --no-deps -e NODE_ENV=production app node dist/seed.mjs >/dev/null 2>&1; then
    say "prova_9_db_seed_producao: fail (rodou em producao)"
    fail "prova 9 (db:seed em produção) falhou"
  else
    say "prova_9_db_seed_producao: pass (recusado)"
  fi
fi

say "passo 2 (fase 0 + provas): pass"

# ─────────────────────────── PASSO 3: login, DML, geração diária e backup ───────────────────────────
say "passo 3: testando login 2FA, DML (lançamento/importação), geração diária e backup"

# Cria usuário sintético na cópia isolada com 4 códigos de recuperação (passos 3, 4, 5 e 6).
ENS_PASS_HASH="$(dc compose-new exec -T -e P="$ENS_LOGIN_PASS" app node -e '
  const c = require("node:crypto");
  const salt = c.randomBytes(16);
  const hash = c.argon2Sync("argon2id", { message: process.env.P, nonce: salt, parallelism: 1, passes: 2, memory: 19456, tagLength: 32 });
  const b64 = (b) => b.toString("base64").replace(/=+$/, "");
  process.stdout.write("$argon2id$v=19$m=19456,t=2,p=1$" + b64(salt) + "$" + b64(hash));
' 2>/dev/null)"
[ -n "$ENS_PASS_HASH" ] || fail "não consegui gerar hash argon2id para usuário sintético"

hash_rc() { printf '%s' "$1" | tr -d '-' | sha256sum | awk '{ print $1 }'; }
RC1="ensa-ioaa"; RC2="ensa-iobb"; RC3="ensa-iocc"; RC4="ensa-iodd"
H1="$(hash_rc "$RC1")"; H2="$(hash_rc "$RC2")"; H3="$(hash_rc "$RC3")"; H4="$(hash_rc "$RC4")"

ENS_USER_ID="$(dc compose-new exec -T -e PGUSER=finah_app -e PGPASSWORD="$ENS_APP_PASS" backup \
  psql -X -q -tA -v ON_ERROR_STOP=1 \
  -v name="$ENS_LOGIN_NAME" -v email="$ENS_LOGIN_EMAIL" -v phash="$ENS_PASS_HASH" \
  -v h1="$H1" -v h2="$H2" -v h3="$H3" -v h4="$H4" 2>/dev/null <<'SQL'
insert into public.users (name, email, password_hash, totp_enabled_at, totp_secret, recovery_code_hashes)
values (:'name', :'email', :'phash', now(), 'v1:ensaio-f0', array[:'h1', :'h2', :'h3', :'h4'])
returning id;
SQL
)"
[ -n "$ENS_USER_ID" ] || fail "falha ao criar usuário sintético como finah_app"

smoke_login "$RC1"
say "  login_2fa: pass"

# DML como finah_app: cria e apaga lançamento + lote/linha de importação + INSERT em audit_log.
DML_STATUS="$(dc compose-new exec -T -e PGUSER=finah_app -e PGPASSWORD="$ENS_APP_PASS" backup \
  psql -X -q -tA -v ON_ERROR_STOP=1 -v uid="$ENS_USER_ID" -v day="$CUT_DATE" 2>/dev/null <<'SQL'
select set_config('finah.ens_uid', :'uid', false) as ignorado \gset
select set_config('finah.ens_day', :'day', false) as ignorado \gset
do $$
declare
  v_uid uuid := current_setting('finah.ens_uid')::uuid;
  v_day date := current_setting('finah.ens_day')::date;
  v_acc uuid;
  v_cat uuid;
  v_tx uuid;
  v_batch uuid;
  v_sha text := md5(random()::text || clock_timestamp()::text) || md5(clock_timestamp()::text || random()::text);
begin
  select id into v_acc from public.bank_accounts order by is_primary desc, created_at asc limit 1;
  select id into v_cat from public.categories where kind = 'EXPENSE' and archived_at is null limit 1;
  if v_acc is null or v_cat is null then
    raise exception 'ensaio: sem conta ou categoria para testar o DML';
  end if;

  insert into public.transactions (
    kind, status, description, amount_cents, payment_method, bank_account_id,
    category_id, transaction_date, posted_date, due_date, created_by_user_id
  ) values (
    'EXPENSE', 'POSTED', 'Ensaio F0 sintetico', 100, 'PIX', v_acc,
    v_cat, v_day, v_day, v_day, v_uid
  ) returning id into v_tx;

  insert into public.audit_log (user_id, entity, entity_id, action, after)
  values (v_uid, 'transactions', v_tx, 'CREATE', '{"source":"ensaio_f0"}'::jsonb);

  delete from public.transactions where id = v_tx;

  insert into public.import_batches (
    kind, format, file_name, file_sha256, bank_account_id, uploaded_by_user_id
  ) values (
    'BANK_STATEMENT', 'CSV', 'ensaio-f0.csv', v_sha, v_acc, v_uid
  ) returning id into v_batch;

  insert into public.import_lines (
    batch_id, bank_account_id, dedup_key, line_date, amount_cents, raw_description
  ) values (
    v_batch, v_acc, 'ensaio-f0-dedup-' || v_sha, v_day, -100, 'Linha sintetica ensaio F0'
  );

  delete from public.import_batches where id = v_batch;
end $$;
select 'ok';
SQL
)"
[ "$DML_STATUS" = ok ] || fail "DML de lançamento/importação como finah_app falhou"
say "  dml_lancamento_importacao_audit: pass"

# Geração diária + backup local (sem Drive) + ensaio de restauração.
dc compose-new exec -T backup backup.sh >/dev/null 2>&1 || fail "backup.sh falhou na fase 0"
ENSAIO_OUT="$(dc compose-new exec -T backup ensaio.sh 2>&1)" || fail "ensaio.sh falhou na fase 0"
grep -Eq 'saldos: [0-9]+ conferidos, passou' <<<"$ENSAIO_OUT" || fail "ensaio.sh não confirmou saldos"
SALDOS_CONFERIDOS="$(grep -Eo 'saldos: [0-9]+ conferidos' <<<"$ENSAIO_OUT" | head -n 1)"
OPS_RES="$(curl -s -w ' HTTP=%{http_code}' -H "@$WORK_DIR/ops.hdr" "$BASE/api/health/ops" || true)"
grep -q 'HTTP=200' <<<"$OPS_RES" || fail "/api/health/ops não respondeu 200 após backup e ensaio"
grep -q '"ok":true' <<<"$OPS_RES" || fail "/api/health/ops não retornou ok:true"
grep -q '"jobs":{"ok":true,"status":"ok"' <<<"$OPS_RES" || fail "geração diária não está ok"
grep -q '"restore":{"ok":true,"status":"ok"' <<<"$OPS_RES" || fail "restore drill não está ok"
say "  geracao_diaria: pass"
say "  backup_e_ensaio: pass (${SALDOS_CONFERIDOS})"
say "passo 3 (login, DML, geracao, backup): pass"

# Retrato das contagens e do hash ao fim do passo 3: o passo 6 precisa voltar exatamente a ele.
COUNTS_P3="$WORK_DIR/counts_passo3"
COUNTS_P3_SEM_AUDIT="$WORK_DIR/counts_passo3_sem_audit"
measure_counts compose-new "$COUNTS_P3"
counts_sem_audit "$COUNTS_P3" "$COUNTS_P3_SEM_AUDIT"
HASH_P3="$(measure_totals_hash compose-new "$CUT_DATE" "$COUNTS_P3_SEM_AUDIT")"
AUDIT_P3="$(audit_log_count "$COUNTS_P3")"

# ─────────────────────────── PASSO 4: volta só imagem (Compose novo) ───────────────────────────
say "passo 4: voltando só a imagem anterior com o Compose novo"
T0="$(date +%s)"
ACTIVE_COMPOSE_SUBDIR="compose-new"
write_rehearsal_env "$OLD_IMAGE" "$NEW_BACKUP_IMAGE"
dc compose-new up -d --no-build --remove-orphans >/dev/null
wait_stack_ready compose-new
TEMPO_VOLTA_IMG="$(( $(date +%s) - T0 ))"

# O migrate do Compose novo com a imagem anterior tem que terminar com exit 0.
MIGRATE_EXIT_P4="$(migrate_exit_code compose-new)"
[ "$MIGRATE_EXIT_P4" = 0 ] || fail "passo 4: migrate não terminou com exit=0 (exit=$MIGRATE_EXIT_P4)"
say "  passo4_migrate_exit: pass (exit=0)"

# Marca da guarda: imagem sem dist/roles.mjs pula os papéis e avisa; imagem com o arquivo não passa pela guarda.
if docker run --rm --entrypoint sh "$OLD_IMAGE" -c 'test -f /app/dist/roles.mjs' >/dev/null 2>&1; then
  say "  guarda_roles_ausente: n/a (imagem anterior já tem dist/roles.mjs)"
else
  if dc compose-new logs --no-color migrate 2>/dev/null | grep -Fq 'dist/roles.mjs ausente'; then
    say "  guarda_roles_ausente: sim"
  else
    say "  guarda_roles_ausente: nao"
    fail "passo 4: imagem anterior sem dist/roles.mjs, mas o migrate não registrou a guarda"
  fi
fi

# app e worker na volta só de imagem continuam sem a credencial do superusuário nem do provisioner.
for svc in app worker; do
  cid="$(dc compose-new ps -q "$svc" 2>/dev/null | head -n 1 || true)"
  [ -n "$cid" ] || fail "passo 4: container $svc não encontrado"
  container_has_privileged_env "$cid" && fail "passo 4: $svc recebeu credencial privilegiada na volta só de imagem"
done
say "  passo4_env_app_worker: pass (sem credencial privilegiada)"
smoke_login "$RC2"
say "  imagem_antiga_com_esquema_migrado: pass (login com a imagem anterior sobre o esquema da fase 0, papéis presentes)"
say "passo 4 (volta so imagem): pass tempo_volta_imagem_s=${TEMPO_VOLTA_IMG}"

# ─────────────────────────── PASSO 5: volta imagem e Compose anteriores ───────────────────────────
say "passo 5: voltando imagem e Compose anteriores"
T0="$(date +%s)"
ACTIVE_COMPOSE_SUBDIR="compose-old"
write_rehearsal_env "$OLD_IMAGE" "$OLD_BACKUP_IMAGE"
dc compose-old up -d --no-build --remove-orphans >/dev/null
wait_stack_ready compose-old
TEMPO_VOLTA_COMPLETA="$(( $(date +%s) - T0 ))"
[ "$PARTIDA" != fase-0 ] || confere_versao_atual_no_ar "passo 5"
smoke_login "$RC3"
say "  imagem_antiga_com_esquema_migrado_compose_antigo: pass (login, papéis presentes)"
say "passo 5 (volta imagem e compose): pass tempo_volta_completa_s=${TEMPO_VOLTA_COMPLETA}"

# ─────────────────────────── PASSO 6: reaplica fase 0 ───────────────────────────
say "passo 6: reaplicando fase 0 (idempotência)"
ACTIVE_COMPOSE_SUBDIR="compose-new"
write_rehearsal_env "$APP_TAG" "$NEW_BACKUP_IMAGE"
antes_de_publicar
publica compose-new "$NEW_IMAGE" || fail "passo 6: migrate não terminou com exit=0 (exit=$(publica_migrate_exit))"
wait_stack_ready compose-new
[ "$(publica_migrate_exit)" = 0 ] || fail "passo 6: migrate não terminou com exit=0"
check_pg_stat_activity_no_super compose-new || fail "pg_stat_activity falhou após reaplicação"
smoke_login "$RC4"

# Nova busca de senhas nos logs: o roles.mjs rodou de novo (idempotência) depois da prova 7.
LOGS_P6="$(dc compose-new logs --no-color db migrate app worker 2>&1 || true; cat "$MIGRATE_LOG_FILE")"
if logs_expoem_senhas <<<"$LOGS_P6"; then
  say "  logs_senhas_passo6: fail (encontrada)"
  fail "passo 6: senha do ensaio apareceu nos logs depois da reaplicação"
fi
say "  logs_senhas_passo6: pass (0 ocorrencias)"

# Contagens e hash iguais aos do passo 3 (audit_log fica de fora da igualdade: cada login grava uma linha; só pode crescer).
COUNTS_P6="$WORK_DIR/counts_passo6"
COUNTS_P6_SEM_AUDIT="$WORK_DIR/counts_passo6_sem_audit"
measure_counts compose-new "$COUNTS_P6"
counts_sem_audit "$COUNTS_P6" "$COUNTS_P6_SEM_AUDIT"
HASH_P6="$(measure_totals_hash compose-new "$CUT_DATE" "$COUNTS_P6_SEM_AUDIT")"
AUDIT_P6="$(audit_log_count "$COUNTS_P6")"
NUM_TABELAS_P6="$(wc -l < "$COUNTS_P6_SEM_AUDIT" | tr -d '[:space:]')"
if diff -u "$COUNTS_P3_SEM_AUDIT" "$COUNTS_P6_SEM_AUDIT" >/dev/null 2>&1; then
  say "  contagens_tabelas: igual (${NUM_TABELAS_P6} tabelas, sem audit_log)"
else
  say "  contagens_tabelas: diferente"
  fail "passo 6: contagens diferiram do passo 3"
fi
if [ "$HASH_P3" = "$HASH_P6" ]; then
  say "  hash_totais: igual"
else
  say "  hash_totais: diferente"
  fail "passo 6: hash de saldos/totais diferiu do passo 3"
fi
if [ -n "$AUDIT_P3" ] && [ -n "$AUDIT_P6" ] && [ "$AUDIT_P6" -ge "$AUDIT_P3" ]; then
  say "  audit_log: pass (nao diminuiu)"
else
  say "  audit_log: fail"
  fail "passo 6: audit_log diminuiu ou não foi medido"
fi
[ "$PARTIDA" != fase-0 ] || confere_acesso "passo 6" compose-new migrado
say "passo 6 (reaplicacao fase 0): pass"

RESULT_OK=1
# Passo 7 roda no trap EXIT e confirma 0 containers e 0 volumes remanescentes.
