#!/usr/bin/env bash
# Ensaio da fase 1 (EDU-89) numa cópia do dump indicado em --dump, em projeto Compose separado.
# Guia: docs/ENSAIO-FASE-1.md. Nunca toca na produção.
#
# Passos: 0 travas · 1 retrato na fase 0 · 2 trava da migração que fecha a cópia · 3 cópia das contas e
#         migrate de novo · 4 corte para o banco central (4h: volta automática da EDU-82 para a EDU-81) ·
#         5 backup e ensaio de restauração (EDU-88/92) · 6 volta para a fase 0, com backup conferido ·
#         7 reaplica a fase 1 · 8 limpeza
# Três códigos: --prod-dir (fase 0), --mid-dir (até a EDU-81, sem a migração que fecha a cópia) e --new-dir (fase 1).
# Publica como o deploy (EDU-151): a partir do passo 2, roda o publicar.sh e o deploy-guard.sh do código publicado.
#
# Saída: só pass/fail, contagens e tempos. Nunca senha, hash, 2FA, e-mail, nome real nem valor financeiro.
# Códigos de saída: 0 não é usado enquanto houver passo que não se aplica · 1 falha · 2 trava · 3 PARCIAL.
# A CI confere a saída linha a linha (scripts/ci-confere-ensaio-fase-1.sh): mudou uma linha de resultado, mude lá.
#
# shortcut: travas e auxiliares repetidos de ensaio-fase-0.sh para não mexer no ensaio da fase 0;
# juntar num arquivo comum depois que a fase 0 estiver publicada.
set -Eeuo pipefail
umask 077

PROD_DIR="${PROD_DIR:-/opt/finah}"
MID_DIR="${MID_DIR:-}"
NEW_DIR="${NEW_DIR:-}"
DUMP_FILE="" # só por --dump: uma variável esquecida na sessão indicaria uma cópia antiga sem avisar
OLD_IMAGE="${OLD_IMAGE:-finah:local}"
MID_IMAGE="${MID_IMAGE:-}"
NEW_IMAGE="${NEW_IMAGE:-}"
OLD_BACKUP_IMAGE="${OLD_BACKUP_IMAGE:-finah-backup:local}"
PROJECT="${ENS_PROJECT:-${COMPOSE_PROJECT_NAME:-finah-ensaio-f1}}"
WORK_DIR_ARG="${WORK_DIR:-}"
ENS_APP_PORT="${ENS_APP_PORT:-13010}"
ENS_DB_PORT="${ENS_DB_PORT:-15433}"
NGINX_CONF="${NGINX_CONF:-/etc/nginx/sites-available/finah}"
WAIT_TRIES="${WAIT_TRIES:-60}"
WAIT_SLEEP="${WAIT_SLEEP:-2}"

usage() {
  cat <<'EOF'
Uso: sudo bash scripts/ensaio-fase-1.sh --mid-dir <pasta-edu-81> --new-dir <pasta-fase-1> --dump <arquivo> [opções]

  --prod-dir <dir>       Código/Compose da fase 0, somente leitura (padrão: /opt/finah)
  --mid-dir <dir>        Código até a EDU-81, sem o login pelo central (obrigatório)
  --new-dir <dir>        Código da fase 1 (obrigatório)
  --dump <arquivo>       Dump de origem, somente leitura (obrigatório: o script nunca escolhe sozinho)
  --old-image <img:tag>  Imagem da fase 0 (padrão: finah:local)
  --mid-image <img:tag>  Imagem pronta da EDU-81 (começa com <projeto>-; se vazia, constrói de --mid-dir)
  --new-image <img:tag>  Imagem pronta da fase 1 (começa com <projeto>-; se vazia, constrói de --new-dir)
  --old-backup-image <img:tag>  Imagem do backup da fase 0 (padrão: finah-backup:local). A nova sai de --new-dir
  --project <nome>       Projeto Compose isolado (padrão: finah-ensaio-f1)
  --work-dir <dir>       Pasta temporária nova (padrão: /tmp/finah-ensaio-f1.XXXXXX)
  --app-port <porta>     Porta 127.0.0.1 do app no ensaio (padrão: 13010)
  --db-port <porta>      Porta 127.0.0.1 do Postgres no ensaio (padrão: 15433)
  --nginx-conf <arq>     Arquivo nginx conferido antes e depois (padrão: /etc/nginx/sites-available/finah)
  -h, --help             Mostra esta ajuda
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --prod-dir) PROD_DIR="${2:?faltou valor para --prod-dir}"; shift 2 ;;
    --mid-dir) MID_DIR="${2:?faltou valor para --mid-dir}"; shift 2 ;;
    --new-dir) NEW_DIR="${2:?faltou valor para --new-dir}"; shift 2 ;;
    --dump) DUMP_FILE="${2:?faltou valor para --dump}"; shift 2 ;;
    --old-image) OLD_IMAGE="${2:?faltou valor para --old-image}"; shift 2 ;;
    --mid-image) MID_IMAGE="${2:?faltou valor para --mid-image}"; shift 2 ;;
    --new-image) NEW_IMAGE="${2:?faltou valor para --new-image}"; shift 2 ;;
    --old-backup-image) OLD_BACKUP_IMAGE="${2:?faltou valor para --old-backup-image}"; shift 2 ;;
    --project) PROJECT="${2:?faltou valor para --project}"; shift 2 ;;
    --work-dir) WORK_DIR_ARG="${2:?faltou valor para --work-dir}"; shift 2 ;;
    --app-port) ENS_APP_PORT="${2:?faltou valor para --app-port}"; shift 2 ;;
    --db-port) ENS_DB_PORT="${2:?faltou valor para --db-port}"; shift 2 ;;
    --nginx-conf) NGINX_CONF="${2:?faltou valor para --nginx-conf}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[ensaio-f1] opção desconhecida: $1" >&2; usage >&2; exit 2 ;;
  esac
done

say() { printf '[ensaio-f1] %s\n' "$*"; }
block() { printf '[ensaio-f1] TRAVA: %s\n' "$*" >&2; exit 2; }
fail() { printf '[ensaio-f1] FALHA: %s\n' "$*" >&2; exit 1; }

# docker compose sempre com ambiente limpo: variável exportada no shell vence o --env-file.
compose_clean() {
  local docker_env=()
  [ -z "${DOCKER_HOST:-}" ] || docker_env+=("DOCKER_HOST=$DOCKER_HOST")
  [ -z "${DOCKER_CONTEXT:-}" ] || docker_env+=("DOCKER_CONTEXT=$DOCKER_CONTEXT")
  env -i PATH="$PATH" HOME="${HOME:-/root}" ${docker_env[@]+"${docker_env[@]}"} docker compose "$@"
}

norm_project() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/^[[:space:]]+|[[:space:]]+$//g'
}
canon_path() { realpath -m -- "$1"; }
is_same_or_inside() {
  local target base
  target="$(canon_path "$1")"
  base="$(canon_path "$2")"
  [ "$target" = "$base" ] || [[ "$target" == "$base/"* ]]
}
compose_declared_name() {
  awk '/^[[:space:]]*name:[[:space:]]*/ {
    sub(/^[[:space:]]*name:[[:space:]]*/, "");
    sub(/[[:space:]]*(#.*)?$/, "");
    gsub(/^["'\'']|["'\'']$/, "");
    print;
    exit
  }' "$1"
}
read_env_value() {
  local envf="$1" key="$2"
  [ -r "$envf" ] || return 0
  { grep -E "^${key}=" "$envf" 2>/dev/null || true; } | tail -n 1 | cut -d= -f2- | sed -E 's/^"(.*)"$/\1/; s/^'\''(.*)'\''$/\1/' | tr -d '[:space:]'
}
# Código que já tem a migração da EDU-82 (grava a marca que fecha a cópia das contas).
fecha_a_copia() { grep -qs 'backfill_closed' "$1"/drizzle-central/*.sql; }
# Código que já tem a migração que apaga public.bot_messages. Sem diário legível, as travas param antes.
diario() { printf '%s/drizzle/meta/_journal.json' "$1"; }
tem_0013() { grep -q '"tag": *"0013_tirar_bot_do_banco"' "$(diario "$1")"; }

# Roda código de uma pasta como root: a pasta tem que ser de quem roda o ensaio, sem escrita para grupo ou outros,
# e o conteúdo tem que ser um commit conhecido, sem mudança local (o que foi ensaiado é o que será publicado).
codigo_confiavel() { # <opção> <pasta>
  local opt="$1" dir="$2"
  [ "$(stat -c %u -- "$dir")" = "$(id -u)" ] || block "$opt: a pasta não é de quem roda o ensaio"
  [ -z "$(find "$dir" -maxdepth 0 \( -perm -020 -o -perm -002 \) 2>/dev/null)" ] \
    || block "$opt: a pasta aceita escrita de grupo ou de outros"
  [ "$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)" = "$(canon_path "$dir")" ] \
    || block "$opt: a pasta não é a raiz de um repositório git (commit não identificável)"
  git -C "$dir" rev-parse --verify -q HEAD >/dev/null 2>&1 || block "$opt: pasta sem commit identificável"
  [ -z "$(git -C "$dir" status --porcelain 2>/dev/null)" ] || block "$opt: pasta com mudança local; use um commit limpo"
}
commit_de() { git -C "$1" rev-parse --short=12 HEAD; }

# ─────────────────────────── 0. TRAVAS (antes de criar qualquer coisa) ───────────────────────────
guard_not_production() {
  local dir prod_declared cid cproj cdir img label prod_image wcanon prod_backup_dir port prod_port key

  PROJECT="$(norm_project "$PROJECT")"
  [[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || block "nome do projeto Compose inválido ou vazio"
  case "$PROJECT" in
    finah|finah-prod|finah_prod|finah-dev|finah_dev|production|prod)
      block "recusado rodar contra o projeto reservado/produção ($PROJECT)" ;;
  esac

  [ -n "$MID_DIR" ] || block "informe --mid-dir com o código até a EDU-81"
  [ -n "$NEW_DIR" ] || block "informe --new-dir com o código da fase 1"
  for dir in "$PROD_DIR" "$MID_DIR" "$NEW_DIR"; do
    [ -f "$dir/docker-compose.yml" ] || block "docker-compose.yml não encontrado em $dir"
  done
  ! fecha_a_copia "$PROD_DIR" || block "--prod-dir já está na fase 1: o retrato tem que partir da fase 0"
  [ -d "$MID_DIR/drizzle-central" ] || block "--mid-dir não tem o banco central (falta a EDU-81)"
  ! fecha_a_copia "$MID_DIR" || block "--mid-dir já tem a migração da EDU-82; use o código até a EDU-81"
  fecha_a_copia "$NEW_DIR" || block "--new-dir não tem a migração da EDU-82 (não é a fase 1)"
  for dir in "$PROD_DIR" "$MID_DIR" "$NEW_DIR"; do
    { [ -f "$(diario "$dir")" ] && [ -r "$(diario "$dir")" ] && [ -s "$(diario "$dir")" ]; } \
      || block "diário de migrações (drizzle/meta/_journal.json) não encontrado em $dir"
  done
  codigo_confiavel --mid-dir "$MID_DIR"
  codigo_confiavel --new-dir "$NEW_DIR"
  # Cada publicação e volta do ensaio roda os scripts do código que será publicado (EDU-151). Sem eles, não ensaia.
  local opt script
  for opt in --mid-dir --new-dir; do
    dir="$MID_DIR"; [ "$opt" = --mid-dir ] || dir="$NEW_DIR"
    for script in publicar.sh deploy-guard.sh; do
      grep -qs GUARD_ENSAIO "$dir/scripts/$script" \
        || block "$opt sem scripts/publicar.sh e scripts/deploy-guard.sh da EDU-151 (o ensaio publica como o deploy)"
    done
  done
  [ -f "$NEW_DIR/docker/backup/Dockerfile" ] || block "--new-dir sem docker/backup (falta a EDU-88)"
  # A publicação 1 sai com a mesma imagem de backup que o ensaio constrói de --new-dir.
  diff -rq "$MID_DIR/docker/backup" "$NEW_DIR/docker/backup" >/dev/null 2>&1 \
    || block "docker/backup difere entre --mid-dir e --new-dir: a imagem de backup ensaiada tem que ser a da publicação 1"
  docker image inspect "$OLD_BACKUP_IMAGE" >/dev/null 2>&1 \
    || block "imagem do backup da fase 0 não encontrada: $OLD_BACKUP_IMAGE"

  prod_declared="$(norm_project "$(compose_declared_name "$PROD_DIR/docker-compose.yml")")"
  [ "$PROJECT" != "$prod_declared" ] || block "projeto ($PROJECT) coincide com o name: do Compose de produção"

  while IFS=$'\t' read -r cid cproj cdir; do
    [ -n "$cid" ] && [ -n "$cdir" ] || continue
    if is_same_or_inside "$cdir" "$PROD_DIR" || is_same_or_inside "$cdir" /opt/finah; then
      [ "$PROJECT" != "$(norm_project "$cproj")" ] || block "projeto ($PROJECT) corresponde a contêiner da produção"
    fi
  done < <(docker ps -a --format '{{.ID}}	{{.Label "com.docker.compose.project"}}	{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null || true)
  [ -z "$(docker ps -a -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null)" ] \
    || block "projeto ($PROJECT) já possui contêineres; escolha outro nome"
  [ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null)" ] \
    || block "projeto ($PROJECT) já possui volumes; escolha outro nome"
  [[ "$PROJECT" == *ensaio* ]] || block "o nome do projeto precisa conter 'ensaio' (publicar.sh e deploy-guard.sh exigem)"

  if [ -n "$WORK_DIR_ARG" ]; then
    # A pasta é apagada no fim: só aceita uma que o próprio script cria.
    case "/$WORK_DIR_ARG/" in */../*) block "work-dir não pode ter '..' no caminho" ;; esac
    wcanon="$(canon_path "$WORK_DIR_ARG")"
    if [ -e "$WORK_DIR_ARG" ] || [ -L "$WORK_DIR_ARG" ] || [ -e "$wcanon" ]; then
      block "work-dir já existe; informe uma pasta nova"
    fi
    [ -d "$(dirname -- "$wcanon")" ] || block "pasta pai do work-dir não existe"
    case "$wcanon" in /|/opt|/etc|/var|/root|/home) block "work-dir recusado (pasta do sistema)" ;; esac
    prod_backup_dir="$(read_env_value "$PROD_DIR/.env" BACKUP_DIR)"
    for dir in "$PROD_DIR" /opt/finah "$MID_DIR" "$NEW_DIR" ${prod_backup_dir:+"$prod_backup_dir"}; do
      ! is_same_or_inside "$wcanon" "$dir" || block "work-dir não pode ficar dentro de $dir"
    done
  fi

  prod_image="$(read_env_value "$PROD_DIR/.env" FINAH_IMAGE)"
  for img in "$MID_IMAGE" "$NEW_IMAGE"; do
    [ -n "$img" ] || continue
    for label in finah:local finah:previous finah-backup:local "$prod_image" "$OLD_IMAGE" "$OLD_BACKUP_IMAGE"; do
      [ "$img" != "$label" ] || block "etiqueta de imagem reservada/produção: $img"
    done
    case "$img" in "${PROJECT}-"*) ;; *) block "imagem do ensaio deve começar com ${PROJECT}-: $img" ;; esac
    docker image inspect "$img" >/dev/null 2>&1 || block "imagem informada não existe: $img"
  done
  [ -n "$MID_IMAGE" ] || ! docker image inspect "${PROJECT}-app:mid" >/dev/null 2>&1 \
    || block "sobra de execução anterior: remova com 'docker rmi ${PROJECT}-app:mid'"
  [ -n "$NEW_IMAGE" ] || ! docker image inspect "${PROJECT}-app:new" >/dev/null 2>&1 \
    || block "sobra de execução anterior: remova com 'docker rmi ${PROJECT}-app:new'"
  for img in "${PROJECT}-backup:fase0" "${PROJECT}-backup:new" "${PROJECT}-app:live" "${PROJECT}-app:previous"; do
    ! docker image inspect "$img" >/dev/null 2>&1 \
      || block "sobra de execução anterior: remova com 'docker rmi $img'"
  done

  [ "$ENS_APP_PORT" != "$ENS_DB_PORT" ] || block "portas do app e do banco não podem ser iguais"
  for port in "$ENS_APP_PORT" "$ENS_DB_PORT"; do
    [[ "$port" =~ ^[0-9]+$ ]] && [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || block "porta inválida: $port"
    case "$port" in 3000|3001|5432|5433) block "porta reservada/produção ($port)" ;; esac
    for key in APP_PORT DB_PORT; do
      prod_port="$(read_env_value "$PROD_DIR/.env" "$key")"
      [ "$port" != "$prod_port" ] || block "porta colide com $key da produção"
    done
  done

  # Sem padrão: escolher sozinho usaria uma cópia antiga sem avisar.
  [ -n "$DUMP_FILE" ] || block "informe --dump <arquivo> com a cópia a ensaiar; o script não escolhe sozinho"
  [ -f "$DUMP_FILE" ] && [ -r "$DUMP_FILE" ] || block "dump de origem não encontrado ou ilegível"
}

guard_not_production
say "passo 0 (travas): pass (projeto=$PROJECT app_port=$ENS_APP_PORT db_port=$ENS_DB_PORT)"
say "código ensaiado: meio=$(commit_de "$MID_DIR") fase1=$(commit_de "$NEW_DIR"); a janela só publica este mesmo conteúdo"

# ─────────────────────────── ambiente isolado ───────────────────────────
WORK_DIR=""
BUILT_IMAGES=()
RESULT_OK=0

dc() { # <etapa: f0|meio|f1> <comando compose...>
  local stage="$1"; shift
  compose_clean -p "$PROJECT" --project-directory "$WORK_DIR/$stage" \
    -f "$WORK_DIR/$stage/docker-compose.yml" -f "$WORK_DIR/backup-image.yml" --env-file "$WORK_DIR/$stage/.env" "$@"
}

cleanup() {
  local code=$? clean_ok=1 img left_c left_v left_n
  trap - ERR
  if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then
    if [ -f "$WORK_DIR/f1/.env" ]; then
      dc f1 --profile backfill down -v --remove-orphans >/dev/null 2>&1 || clean_ok=0
    fi
    for img in "${BUILT_IMAGES[@]:-}"; do
      [ -z "$img" ] || docker image rm -f "$img" >/dev/null 2>&1 || clean_ok=0
    done
    rm -rf "$WORK_DIR" || clean_ok=0
  fi
  # Rede que só existe numa das etapas pode sobrar se a falha foi no meio.
  docker network ls -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null \
    | while read -r img; do docker network rm "$img" >/dev/null 2>&1 || true; done || true
  left_c="$(docker ps -a -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null | wc -l | tr -d '[:space:]')"
  left_v="$(docker volume ls -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null | wc -l | tr -d '[:space:]')"
  left_n="$(docker network ls -q --filter "label=com.docker.compose.project=${PROJECT}" 2>/dev/null | wc -l | tr -d '[:space:]')"
  if [ "$left_c$left_v$left_n" != 000 ] || [ "$clean_ok" != 1 ]; then
    say "passo 8 (limpeza): fail (containers=$left_c volumes=$left_v redes=$left_n) — ver docs/ENSAIO-FASE-1.md"
    code=1
  else
    say "passo 8 (limpeza): pass (containers=0 volumes=0 redes=0)"
  fi
  if [ "$code" -eq 0 ] && [ "$RESULT_OK" -eq 1 ]; then
    say "RESULTADO: PARCIAL (falta: passo 4g/EDU-87)"
    code=3
  else
    say "RESULTADO: FAIL"
    code=1 # o código de um comando interno não sai daqui: 2 é só trava e 3 é só PARCIAL
  fi
  exit "$code"
}

if [ -n "$WORK_DIR_ARG" ]; then
  mkdir "$(canon_path "$WORK_DIR_ARG")" || fail "não foi possível criar o work-dir"
  WORK_DIR="$(canon_path "$WORK_DIR_ARG")"
else
  WORK_DIR="$(mktemp -d /tmp/finah-ensaio-f1.XXXXXX)"
fi
trap cleanup EXIT
trap 'exit 130' INT TERM
trap 'printf "[ensaio-f1] erro inesperado na linha %s\n" "$LINENO" >&2' ERR
mkdir "$WORK_DIR/f0" "$WORK_DIR/meio" "$WORK_DIR/f1" "$WORK_DIR/backups" "$WORK_DIR/rclone"
cp -- "$DUMP_FILE" "$WORK_DIR/origem.dump"
cp -- "$PROD_DIR/docker-compose.yml" "$WORK_DIR/f0/docker-compose.yml"
cp -- "$MID_DIR/docker-compose.yml" "$WORK_DIR/meio/docker-compose.yml"
cp -- "$NEW_DIR/docker-compose.yml" "$WORK_DIR/f1/docker-compose.yml"

# Segredos efêmeros: só em arquivo do work-dir (modo 600), nunca em argumento de comando.
rand_hex() { openssl rand -hex 24; }
ENS_PG_USER=finah
ENS_PG_DB=finah
CENTRAL_DB=finah_central
ENS_PG_PASS="$(rand_hex)"
ENS_APP_PASS="$(rand_hex)"
ENS_PROV_PASS="$(rand_hex)"
ENS_AUTH_SECRET="$(openssl rand -base64 33 | tr -d '\n')"
ENS_OPS_TOKEN="$(openssl rand -hex 32)"
printf 'Authorization: Bearer %s\n' "$ENS_OPS_TOKEN" > "$WORK_DIR/ops.hdr"
printf '%s' "$(rand_hex)" > "$WORK_DIR/senha"

# Um código de recuperação por etapa de login (cada um é de uso único). O 4 é dos logins que têm que ser recusados.
CODE_HASHES=""
for k in 1 2 3 4 5 6 7 8; do
  raw=""
  while [ "${#raw}" -lt 8 ]; do raw+="$(openssl rand 256 | LC_ALL=C tr -dc 'a-z2-7' || true)"; done
  printf '%s' "${raw:0:4}-${raw:4:4}" > "$WORK_DIR/codigo-$k"
  CODE_HASHES+="${CODE_HASHES:+,}'$(printf '%s' "${raw:0:8}" | sha256sum | awk '{ print $1 }')'"
done

MID_BUILD=0; NEW_BUILD=0
if [ -z "$MID_IMAGE" ]; then MID_IMAGE="${PROJECT}-app:mid"; MID_BUILD=1; fi
if [ -z "$NEW_IMAGE" ]; then NEW_IMAGE="${PROJECT}-app:new"; NEW_BUILD=1; fi
# O Compose fixa a etiqueta finah-backup:local, que é a da produção: o ensaio usa etiquetas próprias.
BACKUP_FASE0="${PROJECT}-backup:fase0"
BACKUP_NOVO="${PROJECT}-backup:new"
printf 'services:\n  backup:\n    image: ${ENS_BACKUP_IMAGE}\n' > "$WORK_DIR/backup-image.yml"

# A publicação sobe o backup junto: o agendamento cai em 31/02 para só existir o dump que o ensaio pede.
write_env() { # <etapa> <imagem> <imagem do backup>
  cat > "$WORK_DIR/$1/.env" <<EOF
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
BACKUP_DIR=${WORK_DIR}/backups
RCLONE_CONFIG_DIR=${WORK_DIR}/rclone
RCLONE_REMOTE=
BACKUP_AGE_RECIPIENT=
BACKUP_CRON=0 0 31 2 *
FINAH_IMAGE=$2
ENS_BACKUP_IMAGE=$3
EOF
}
write_env f0 "$OLD_IMAGE" "$BACKUP_FASE0"
write_env meio "$MID_IMAGE" "$BACKUP_NOVO"
write_env f1 "$NEW_IMAGE" "$BACKUP_NOVO"

# Confere o que o Compose de fato vai montar e publicar, sem imprimir valores.
verify_rendered_isolation() { # <pasta> [etapa cujo Compose está nela]
  local stage="$1" tipo="${2:-$1}" cfg verdict
  cfg="$(dc "$stage" --profile backfill config --format json 2>/dev/null)" || fail "docker compose config falhou ($stage)"
  verdict="$(printf '%s\n' "$cfg" | python3 -I -c '
import json, os, sys
cfg = json.load(sys.stdin)
project, work, p1, p2, stage = sys.argv[1:6]
erros = []
if cfg.get("name") != project:
    erros.append("projeto renderizado difere do ensaio")
for tipo, rotulo in (("volumes", "volume"), ("networks", "rede")):
    for chave, item in (cfg.get(tipo) or {}).items():
        item = item or {}
        if item.get("external") or not str(item.get("name") or "").startswith(project + "_"):
            erros.append(rotulo + " de fora do projeto do ensaio: " + chave)
        opts = item.get("driver_opts") or {}
        if opts.get("device") or opts.get("type") in ("none", "bind") or "bind" in str(opts.get("o", "")):
            erros.append(rotulo + " com pasta do servidor (driver_opts): " + chave)
servicos = cfg.get("services") or {}
extras = sorted(set(servicos) - {"db", "migrate", "backfill", "app", "worker", "backup"})
if extras:
    erros.append("servicos fora do ensaio: " + ",".join(extras))
raiz = os.path.realpath(work)
portas = {"app": p1, "db": p2}
for nome, svc in servicos.items():
    if svc.get("network_mode"):
        erros.append(nome + ": network_mode não é permitido")
    if svc.get("privileged"):
        erros.append(nome + ": privileged não é permitido")
    for campo in ("pid", "ipc", "devices", "cap_add", "userns_mode"):
        if svc.get(campo):
            erros.append(nome + ": " + campo + " não é permitido")
    for v in svc.get("volumes") or []:
        if v.get("type") == "bind" and not os.path.realpath(v.get("source") or "").startswith(raiz + os.sep):
            erros.append(nome + ": pasta montada fora da pasta do ensaio")
    for pt in svc.get("ports") or []:
        if str(pt.get("host_ip", "")) != "127.0.0.1" or str(pt.get("published", "")) != portas.get(nome):
            erros.append(nome + ": porta publicada fora das portas do ensaio em 127.0.0.1")
    if nome == "backup" and (svc.get("environment") or {}).get("RCLONE_REMOTE"):
        erros.append("RCLONE_REMOTE não está vazio no ensaio")
    if nome == "backup" and not str(svc.get("image") or "").startswith(project + "-backup:"):
        erros.append("backup sem a imagem própria do ensaio")
if stage != "f0":
    bf = servicos.get("backfill")
    if bf is None:
        erros.append("serviço backfill ausente")
    else:
        if bf.get("profiles") != ["backfill"]:
            erros.append("backfill fora do perfil próprio")
        if set(bf.get("environment") or {}) - {"APP_DATABASE_URL", "PROVISIONER_DATABASE_URL", "TZ"}:
            erros.append("backfill recebe variável que não deveria")
print("; ".join(erros))
' "$PROJECT" "$WORK_DIR" "$ENS_APP_PORT" "$ENS_DB_PORT" "$tipo")" || fail "não foi possível conferir o Compose renderizado ($stage)"
  [ -z "$verdict" ] || fail "isolamento do Compose ($stage): $verdict"
  if dc "$stage" config --services 2>/dev/null | grep -qx backfill; then
    fail "isolamento do Compose ($stage): backfill sobe sem pedir o perfil"
  fi
}
verify_rendered_isolation f0
verify_rendered_isolation meio
verify_rendered_isolation f1

# 4g (EDU-87): o teste de criação de Família só não se aplica enquanto o código ensaiado não cria Famílias. Isso é
# conferido aqui: Compose com todos os perfis contra uma lista fechada e nenhum uso do provisionamento em src/.
exigir_sem_criacao_de_familia() {
  local servicos extras code=0
  servicos="$(dc f1 --profile '*' config --services 2>/dev/null)" || fail "passo 4g: docker compose config falhou"
  # backfill e caddy têm perfil próprio: sem eles na lista, o Compose não abriu todos os perfis.
  for extras in backfill caddy; do
    grep -qx "$extras" <<<"$servicos" || fail "passo 4g: não consegui listar os serviços de todos os perfis"
  done
  extras="$(sort -u <<<"$servicos" | awk '!/^(db|migrate|backfill|app|worker|backup|caddy)$/' | paste -sd, -)"
  [ -z "$extras" ] || fail "passo 4g: serviço fora da lista fechada ($extras); falta o teste de criação de Família (EDU-87)"
  [ -d "$NEW_DIR/src" ] || fail "passo 4g: --new-dir sem src/"
  grep -rlF --exclude='*.test.ts' --exclude='*.test.tsx' -- provision-household "$NEW_DIR/src" >/dev/null 2>&1 || code=$?
  [ "$code" != 0 ] || fail "passo 4g: src/ usa provision-household; falta o teste de criação de Família (EDU-87)"
  [ "$code" = 1 ] || fail "passo 4g: não consegui conferir src/"
}
exigir_sem_criacao_de_familia # antes dos builds; repetido no 4g

# ─────────────────────────── auxiliares ───────────────────────────
BASE="http://127.0.0.1:${ENS_APP_PORT}"

sql() { # <etapa> <banco> <sql> [usuário]; o SQL vai pela entrada padrão
  dc "$1" exec -T db psql -X -q -tA -v ON_ERROR_STOP=1 -U "${4:-$ENS_PG_USER}" -d "$2" <<<"$3" 2>/dev/null
}

wait_db_healthy() {
  local cid
  for _ in $(seq 1 "$WAIT_TRIES"); do
    cid="$(dc f0 ps -q db 2>/dev/null || true)"
    [ -n "$cid" ] && [ "$(docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null)" = healthy ] && return 0
    sleep "$WAIT_SLEEP"
  done
  fail "db não ficou saudável a tempo"
}

http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" 2>/dev/null || true; }
wait_health() {
  for _ in $(seq 1 "$WAIT_TRIES"); do
    [ "$(http_code "$BASE/api/health")" = 200 ] && return 0
    sleep "$WAIT_SLEEP"
  done
  fail "app não respondeu 200 em /api/health"
}

# Sobe a etapa e espera app, worker e geração diária ficarem ok.
subir() {
  local stage="$1" cid
  dc "$stage" up -d --no-build --remove-orphans db migrate app worker >/dev/null 2>&1 \
    || fail "up da etapa $stage falhou"
  wait_health
  cid="$(dc "$stage" ps -a -q migrate 2>/dev/null | head -n 1)"
  [ -n "$cid" ] && [ "$(docker inspect -f '{{.State.ExitCode}}' "$cid" 2>/dev/null)" = 0 ] \
    || fail "migrate da etapa $stage não terminou com exit=0"
  esperar_ops "$stage"
}
# Containers de pé, worker e geração diária ok (o que pesa quando a fila passar para o central).
esperar_ops() { # <etapa ou rótulo>
  local bad r
  for _ in $(seq 1 "$WAIT_TRIES"); do
    bad="$(dc "$1" ps --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null \
      | awk '$1 != "migrate" && ($2 != "running" || $3 == "starting" || $3 == "unhealthy")')"
    r="$(curl -s --max-time 5 -H "@$WORK_DIR/ops.hdr" "$BASE/api/health/ops" || true)"
    [ -z "$bad" ] && grep -q '"worker":{"ok":true' <<<"$r" && grep -q '"jobs":{"ok":true,"status":"ok"' <<<"$r" && return 0
    sleep "$WAIT_SLEEP"
  done
  fail "etapa $1: containers, worker ou geração diária não ficaram ok"
}

# Envia e-mail, senha e código (os dois últimos lidos de arquivo) com um cookie novo.
enviar_login() { # <jar> <usuário n> <código k>
  local csrf cod
  rm -f "$1"
  csrf="$(curl -s --max-time 10 -c "$1" -b "$1" "$BASE/api/auth/csrf" | sed -E 's/.*"csrfToken":"([^"]+)".*/\1/')"
  [ -n "$csrf" ] || fail "não obtive csrfToken"
  # Código 000 = o pedido nem chegou ao app: não pode contar como "login recusado".
  cod="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -c "$1" -b "$1" -X POST "$BASE/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" \
    --data-urlencode "email=ensaio-f1-$2@finah.invalid" \
    --data-urlencode "password@$WORK_DIR/senha" \
    --data-urlencode "code@$WORK_DIR/codigo-$3" \
    --data-urlencode "callbackUrl=$BASE/" 2>/dev/null)" || true
  [ -n "$cod" ] && [ "$cod" != 000 ] || fail "o login nem chegou ao app (usuário $2)"
}
tem_sessao() { curl -s --max-time 10 -b "$1" "$BASE/api/auth/session" 2>/dev/null | grep -q "\"name\":\"Ensaio F1 $2\""; }
cookie_home() { http_code -b "$1" "$BASE/"; }
# Uma tela só "abriu" com código 200 E corpo sem marca de erro: o Next responde 200 quando a tela falha sob
# `loading.tsx` e marca o erro no HTML com `data-dgst` (falha antes do "carregando") ou com `$RX(` (falha
# depois). Só o código HTTP não basta.
tela_abriu() { # <args do curl>: o último é a URL
  local r
  r="$(curl -s --max-time 10 -w '\n%{http_code}' "$@" 2>/dev/null)" || return 1
  [ "${r##*$'\n'}" = 200 ] && ! grep -qE 'data-dgst|\$RX\(' <<<"${r%$'\n'*}"
}
home_abriu() { tela_abriu -b "$1" "$BASE/"; }
lancamentos_abriu() { tela_abriu -b "$1" "$BASE/lancamentos"; }
# O jar só tem cookie de sessão se o login foi aceito (o cookie do csrf e o de callback têm outros nomes).
jar_tem_sessao() { grep -q 'session-token' "$1" 2>/dev/null; }
# Login que tem que ser recusado: nem cookie de sessão no jar, nem sessão, nem início aberto.
exigir_login_recusado() { # <rótulo> <jar> <usuário n> <código k>
  enviar_login "$2" "$3" "$4"
  ! jar_tem_sessao "$2" || fail "$1: login aceito (cookie de sessão emitido)"
  ! tem_sessao "$2" "$3" || fail "$1: login aceito (sessão aberta)"
}

login_todos() { # <rótulo> <código k>: cada usuário entra e abre as duas telas
  local n jar
  for n in $(seq 1 "$NUM_USERS"); do
    jar="$WORK_DIR/jar-$1-$n"
    enviar_login "$jar" "$n" "$2"
    tem_sessao "$jar" "$n" || fail "$1: login com 2FA falhou (usuário $n)"
    home_abriu "$jar" || fail "$1: início não abriu após login"
    lancamentos_abriu "$jar" || fail "$1: /lancamentos não abriu após login"
  done
}

# Lista fechada do que pode mudar entre a fase 0 e a fase 1: só a tabela public.bot_messages some, e só se a migração
# 0013 estiver no diário do meio e não no da fase 0. Nesse caso ela TEM que sumir (igual_ao_t0) e tinha que existir no T0.
# Em qualquer outro caso ela é comparada como as demais. Nunca trocar por uma regra de "tabela que sumiu".
BOT_SAI=0
if tem_0013 "$MID_DIR" && ! tem_0013 "$PROD_DIR"; then BOT_SAI=1; fi
tem_bot() { grep -q '^public\.bot_messages ' "$WORK_DIR/contagens-$1"; }

# Retrato da Família: contagem por tabela (sem audit_log, que cresce a cada login) e hash dos totais.
# `contagens` tem todas as tabelas; `comparar` é a mesma lista, sem a linha de public.bot_messages quando BOT_SAI=1.
retrato() { # <etapa> <nome>
  local stage="$1" counts="$WORK_DIR/contagens-$2" comparar="$WORK_DIR/comparar-$2"
  sql "$stage" "$ENS_PG_DB" "
select format('select %L || count(*) from only %I.%I', n.nspname || '.' || c.relname || ' ', n.nspname, c.relname)
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and c.relpersistence <> 't' and n.nspname !~ '^pg_'
  and n.nspname not in ('information_schema', 'pgboss', 'drizzle')
order by n.nspname, c.relname
\\gexec" | { grep -v '^public\.audit_log ' || true; } | sort > "$counts"
  if [ "$BOT_SAI" = 1 ]; then
    { grep -v '^public\.bot_messages ' "$counts" || true; } > "$comparar"
  else
    cp -- "$counts" "$comparar"
  fi
  [ -s "$comparar" ] || fail "nenhuma tabela medida ($2)"
  {
    cat "$comparar"
    sql "$stage" "$ENS_PG_DB" "
select 'conta ' || a.id || ' ' || (a.opening_balance_cents + coalesce(sum(case
    when t.kind in ('INCOME','TRANSFER_IN','ADJUSTMENT_IN') then t.amount_cents else -t.amount_cents end), 0))
from public.bank_accounts a
left join public.transactions t on t.bank_account_id = a.id and t.status = 'POSTED' and t.deleted_at is null
  and t.posted_date <= date '$CUT_DATE'
group by a.id
union all
select 'carteira ' || w.id || ' ' || coalesce(sum(case when t.kind = 'INCOME' then t.amount_cents else -t.amount_cents end), 0)
from public.benefit_wallets w
left join public.transactions t on t.benefit_wallet_id = w.id and t.status = 'POSTED' and t.deleted_at is null
group by w.id
union all
select 'tx_sum ' || kind::text || ' ' || status::text || ' ' || coalesce(sum(amount_cents), 0)
from public.transactions where deleted_at is null group by kind, status
order by 1;"
  } | sha256sum | awk '{ print $1 }' > "$WORK_DIR/totais-$2"
}

igual_ao_t0() { # <etapa> <nome>
  retrato "$1" "$2"
  [ "$BOT_SAI" = 0 ] || ! tem_bot "$2" || fail "$2: public.bot_messages continua no banco depois da migração 0013"
  cmp -s "$WORK_DIR/comparar-T0" "$WORK_DIR/comparar-$2" && cmp -s "$WORK_DIR/totais-T0" "$WORK_DIR/totais-$2" && return 0
  # Só nomes de tabela e contagens; nunca valores.
  diff "$WORK_DIR/comparar-T0" "$WORK_DIR/comparar-$2" >&2 || true
  [ "$(TZ=America/Sao_Paulo date +%F)" = "$CUT_DATE" ] || say "a data virou durante o ensaio; rode de novo"
  fail "$2: contagens ou totais diferentes do retrato inicial (T0)"
}

contar() { # <etapa> <banco> <sql que devolve um número>
  local n
  n="$(sql "$1" "$2" "$3" | tr -d '[:space:]')"
  [[ "$n" =~ ^[0-9]+$ ]] || fail "consulta de contagem falhou"
  printf '%s' "$n"
}

# Saída da cópia das contas não pode trazer e-mail, hash, segredo nem senha.
saida_limpa() {
  ! grep -Eq '@|\$argon2|v1:ensaio|[0-9a-f]{64}' <<<"$1" || return 1
  ! grep -Fqf <(printf '%s\n' "$ENS_PG_PASS" "$ENS_APP_PASS" "$ENS_PROV_PASS" "$ENS_AUTH_SECRET") <<<"$1"
}
backfill() { dc meio --profile backfill run --rm -T backfill "$@" </dev/null 2>&1; }
conferir_copia() { # <rótulo>
  local out
  out="$(backfill --conferir ${TITULAR[@]+"${TITULAR[@]}"})" || fail "$1: backfill --conferir falhou"
  saida_limpa "$out" || fail "$1: a saída do --conferir expôs dado sensível"
  if ! grep -qw IGUAL <<<"$out" || grep -qw DIFERENTE <<<"$out"; then fail "$1: --conferir não deu IGUAL"; fi
}
# A versão do esquema é a última migração que está dentro da imagem da etapa (não na pasta do código).
exigir_versao_da_imagem() { # <etapa> <rótulo>
  local tag
  tag="$(dc "$1" run --rm --no-deps -T migrate node -p "require('./drizzle/meta/_journal.json').entries.at(-1).tag" \
    </dev/null 2>/dev/null | tail -n 1 | tr -d '[:space:]')" || fail "$2: não consegui ler a versão da imagem"
  [[ "$tag" =~ ^[0-9]{4}_[a-z0-9_]+$ ]] || fail "$2: não consegui ler a versão da imagem"
  [ "$(contar "$1" "$CENTRAL_DB" "select count(*) from public.households where status in ('active', 'blocked') and schema_version = '$tag'")" = 1 ] \
    || fail "$2: schema_version da Família 1 diferente da versão da imagem"
}
contas_no_central() { contar f1 "$CENTRAL_DB" 'select count(*) from public.accounts'; }
digital_das_contas() {
  sql f1 "$CENTRAL_DB" "select md5(coalesce(string_agg(a::text, ',' order by a.id), '')) from public.accounts a"
}

# Encerra as sessões da fase 0/meio: app e worker parados, SQL com salto grande e conferência de linhas.
# As duas fases comparam a versão da sessão por igualdade e, na fase 1, trocar a senha ou "sair de todos" soma 1
# só no central: com `+ 1` o número de users podia cair no de um cookie da fase 1. SQL falhou: não sobe nada.
SALTO=1000000
mudar_versao_das_sessoes() { # <etapa> <rótulo> <sinal + ou -> ; o SQL conta as linhas que mudou
  local stage="$1" n_users n_upd
  n_users="$(contar "$stage" "$ENS_PG_DB" 'select count(*) from public.users')"
  n_upd="$(contar "$stage" "$ENS_PG_DB" "with u as (update public.users set session_version = session_version $3 $SALTO returning 1) select count(*) from u")" \
    || fail "$2: SQL de encerrar sessões falhou"
  { [ "$n_users" -ge 1 ] && [ "$n_upd" = "$n_users" ]; } || fail "$2: o SQL mudou $n_upd linhas, mas há $n_users usuários"
}
encerrar_sessoes() { # <etapa> <rótulo>
  local rodando
  dc "$1" stop app worker >/dev/null 2>&1 || fail "$2: não consegui parar app e worker"
  # ps que falha não conta como "parado": guarda a saída e o código.
  rodando="$(dc "$1" ps --status running -q app worker 2>/dev/null)" || fail "$2: não consegui conferir se app e worker pararam"
  [ -z "$rodando" ] || fail "$2: app ou worker continuam no ar; o SQL não roda"
  mudar_versao_das_sessoes "$1" "$2" +
}
repor_sessoes() { mudar_versao_das_sessoes "$1" "$2" -; }

# ── publicação e volta como no deploy (EDU-151) ──
# Nada é copiado para cá: publicar.sh e deploy-guard.sh saem do código publicado (--mid-dir na publicação 1,
# --new-dir na 2). `live` faz o papel de /opt/finah e `estado` o de /var/lib/finah-deploy.
APP_TAG="${PROJECT}-app:live"
PREV_TAG="${PROJECT}-app:previous"

na_producao() { # <VAR=valor...> <comando>: roda em `live`, com ambiente limpo e no modo ensaio dos scripts
  local docker_env=()
  [ -z "${DOCKER_HOST:-}" ] || docker_env+=("DOCKER_HOST=$DOCKER_HOST")
  [ -z "${DOCKER_CONTEXT:-}" ] || docker_env+=("DOCKER_CONTEXT=$DOCKER_CONTEXT")
  (cd "$WORK_DIR/live" && env -i PATH="$PATH" HOME="${HOME:-/root}" ${docker_env[@]+"${docker_env[@]}"} \
    GUARD_ENSAIO=1 GUARD_PROJECT="$PROJECT" "$@")
}
guarda() { # <pasta do código> <comando do deploy-guard.sh>
  na_producao GUARD_IMAGE="$APP_TAG" GUARD_PREVIOUS_IMAGE="$PREV_TAG" \
    bash "$1/scripts/deploy-guard.sh" "$2" "$WORK_DIR/live" "$WORK_DIR/estado" >"$WORK_DIR/guarda.log" 2>&1
}
# A mesma ordem do deploy.yml: guarda o Compose e a imagem no ar, envia a versão nova e roda o publicar.sh.
# Devolve o código do publicar.sh: a etapa 2 espera falha.
publicar() { # <pasta do código> <etapa: meio|f1>
  local img="$MID_IMAGE"
  [ "$2" = meio ] || img="$NEW_IMAGE"
  guarda "$1" prepare-state || fail "publicação ($2): deploy-guard.sh prepare-state falhou"
  docker tag "$APP_TAG" "$PREV_TAG" >/dev/null || fail "publicação ($2): não consegui guardar a imagem no ar"
  [[ " ${BUILT_IMAGES[*]} " == *" $PREV_TAG "* ]] || BUILT_IMAGES+=("$PREV_TAG")
  guarda "$1" start-publish || fail "publicação ($2): deploy-guard.sh start-publish falhou"
  cp -- "$WORK_DIR/$2/docker-compose.yml" "$WORK_DIR/live/docker-compose.yml"
  docker tag "$img" "$APP_TAG" >/dev/null || fail "publicação ($2): não consegui etiquetar a imagem nova"
  verify_rendered_isolation live "$2"
  : >"$WORK_DIR/migrate.log"
  na_producao STATE_DIR="$WORK_DIR/estado" MIGRATE_LOG="$WORK_DIR/migrate.log" \
    bash "$1/scripts/publicar.sh" --no-build >"$WORK_DIR/publicar.log" 2>&1
}
publicar_e_conferir() { # <pasta do código> <etapa>: publicação que tem que dar certo
  publicar "$1" "$2" \
    || fail "publicação ($2): publicar.sh falhou ($(grep -o 'migrate exit=[0-9]*' "$WORK_DIR/publicar.log" || echo 'antes do migrate'))"
  wait_health
  esperar_ops "$2"
}
# Religa app e worker sem o migrate, como manda o guia: a volta segue a mesma regra da publicação.
religar() {
  dc live up -d --no-build --no-deps app worker >/dev/null 2>&1 || fail "não consegui religar app e worker"
  wait_health
  esperar_ops live
}
# Contêiner no ar do serviço (vazio se não está rodando).
cid_no_ar() { dc live ps -q "$1" 2>/dev/null | head -n 1; }
id_imagem() { docker image inspect -f '{{.Id}}' "$1" 2>/dev/null; }
exigir_volta() { # <rótulo>: depois do rollback, Compose e imagem da publicação 1
  cmp -s "$WORK_DIR/live/docker-compose.yml" "$WORK_DIR/meio/docker-compose.yml" \
    || fail "$1: a volta não repôs o Compose da publicação 1"
  [ "$(id_imagem "$APP_TAG")" = "$(id_imagem "$MID_IMAGE")" ] || fail "$1: a volta não repôs a imagem da publicação 1"
}

# ── backup: os dumps ficam em $WORK_DIR/backups, o mesmo /backups do contêiner ──
subir_backup() { # <etapa> <rótulo>
  dc "$1" up -d --no-build --no-deps --force-recreate backup >/dev/null 2>&1 || fail "$2: o serviço backup não subiu"
}
parar_backup() { dc "$1" stop backup >/dev/null 2>&1 || fail "$2: não consegui parar o backup"; }
dumps() { # <subpasta> <banco>: um caminho por linha
  { find "$WORK_DIR/backups/$1" -maxdepth 1 -type f -name "$2-*.dump" -size +0 2>/dev/null || true; } | sort
}
quantos_dumps() { dumps "$1" "$2" | wc -l | tr -d '[:space:]'; }
# O backup.sh só avisa quando o retrato falha; sem ele o ensaio de restauração não confere nada.
exigir_dump_novo() { # <rótulo> <subpasta> <banco> <quantos havia antes>
  local novo
  [ "$(quantos_dumps "$2" "$3")" = "$(($4 + 1))" ] || fail "$1: backup.sh não gerou um dump novo de $3 em $2"
  novo="$(dumps "$2" "$3" | tail -n 1)"
  [ -s "${novo%.dump}.retrato" ] || fail "$1: dump de $3 sem retrato"
}
rodar_backup() { # <etapa> <rótulo>
  local out
  out="$(dc "$1" exec -T backup backup.sh </dev/null 2>&1)" || fail "$2: backup.sh falhou"
  saida_limpa "$out" || fail "$2: a saída do backup expôs dado sensível"
}
# Deixa a saída em ENSAIO_OUT. Se reprovar, mostra o que não passou (nomes de tabela, contagens, falta de espaço).
rodar_ensaio() { # <etapa> <rótulo>
  if ! ENSAIO_OUT="$(dc "$1" exec -T backup ensaio.sh </dev/null 2>&1)"; then
    ! saida_limpa "$ENSAIO_OUT" || grep -v ', passou$' <<<"$ENSAIO_OUT" >&2 || true
    fail "$2: ensaio.sh reprovou"
  fi
  saida_limpa "$ENSAIO_OUT" || fail "$2: a saída do ensaio.sh expôs dado sensível"
  grep -q ' PASSOU$' <<<"$ENSAIO_OUT" || fail "$2: ensaio.sh não terminou com PASSOU"
  [ "$(contar "$1" postgres "select count(*) from pg_database where datname = 'finah_ensaio'")" = 0 ] \
    || fail "$2: o banco temporário do ensaio.sh sobrou"
}
conferidos() { # <regex da linha do ensaio.sh, com o número em \1>: devolve o número, ou vazio
  sed -nE "s/^\[ensaio\] $1, passou\$/\1/p" <<<"$ENSAIO_OUT"
}
# Layout da EDU-88/92: central/ e households/<id>/. ensaio.sh tem que restaurar os dois.
backup_fase1() { # <etapa> <rótulo>
  local n_central n_familia
  n_central="$(quantos_dumps central/daily "$CENTRAL_DB")"
  n_familia="$(quantos_dumps "households/$HH_ID/daily" "$ENS_PG_DB")"
  rodar_backup "$1" "$2"
  exigir_dump_novo "$2" central/daily "$CENTRAL_DB" "$n_central"
  exigir_dump_novo "$2" "households/$HH_ID/daily" "$ENS_PG_DB" "$n_familia"
  rodar_ensaio "$1" "$2"
  N_TABELAS="$(conferidos "$CENTRAL_DB tabelas: ([1-9][0-9]*) conferidas")"
  [ -n "$N_TABELAS" ] || fail "$2: ensaio.sh não conferiu o banco central"
  N_SALDOS="$(conferidos "$ENS_PG_DB saldos: ([1-9][0-9]*) conferidos")"
  [ -n "$N_SALDOS" ] || fail "$2: ensaio.sh não conferiu a Família 1"
}

# ─────────────────────────── imagens ───────────────────────────
if [ "$MID_BUILD" = 1 ]; then
  docker build -q -t "$MID_IMAGE" "$MID_DIR" >/dev/null || fail "build da imagem da EDU-81 falhou"
  BUILT_IMAGES+=("$MID_IMAGE")
fi
if [ "$NEW_BUILD" = 1 ]; then
  docker build -q -t "$NEW_IMAGE" "$NEW_DIR" >/dev/null || fail "build da imagem da fase 1 falhou"
  BUILT_IMAGES+=("$NEW_IMAGE")
fi
# Só cria outra etiqueta para a imagem da fase 0; a original não muda.
docker tag "$OLD_BACKUP_IMAGE" "$BACKUP_FASE0" >/dev/null || fail "não consegui copiar a imagem do backup da fase 0"
BUILT_IMAGES+=("$BACKUP_FASE0")
docker build -q -t "$BACKUP_NOVO" "$NEW_DIR/docker/backup" >/dev/null || fail "build da imagem de backup da fase 1 falhou"
BUILT_IMAGES+=("$BACKUP_NOVO")

nginx_sha() { if [ -r "$NGINX_CONF" ]; then sha256sum "$NGINX_CONF" | awk '{ print $1 }'; else echo ausente; fi; }
NGINX_ANTES="$(nginx_sha)"

# ─────────────────────────── 1. retrato na fase 0 ───────────────────────────
say "passo 1: subindo a fase 0 com a cópia do dump"
dc f0 up -d --no-build db >/dev/null 2>&1 || fail "up do banco falhou"
wait_db_healthy
# shellcheck disable=SC2016 # as variáveis são do contêiner, não do host
dc f0 exec -T db sh -ec \
  'PGOPTIONS="-c log_min_messages=panic -c log_min_error_statement=panic" pg_restore --no-owner --no-privileges --exit-on-error --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"' \
  < "$WORK_DIR/origem.dump" >/dev/null 2>&1 || fail "pg_restore da cópia do dump falhou"
rm -f -- "$WORK_DIR/origem.dump" # dados reais saem do disco assim que a cópia está no banco do ensaio
subir f0

# A cópia só tem usuários sintéticos daqui em diante. Não cria usuário: a cópia das contas recusa um terceiro.
NUM_USERS="$(contar f0 "$ENS_PG_DB" 'select count(*) from public.users')"
[ "$NUM_USERS" -ge 1 ] && [ "$NUM_USERS" -le 2 ] || fail "a cópia precisa ter 1 ou 2 usuários (tem $NUM_USERS)"
# Mesmo created_at nos dois usuários: a cópia não adivinha quem é o titular (EDU-148). Na saída, só sim ou não.
EMPATE="$(contar f0 "$ENS_PG_DB" 'select count(*) - count(distinct created_at) from public.users')"
TITULAR=()
if [ "$EMPATE" = 0 ]; then
  say "  empate: não"
else
  say "  empate: sim"
  # O e-mail real não serve: os usuários da cópia ganham e-mails de teste logo abaixo.
  TITULAR=(--titular ensaio-f1-1@finah.invalid)
fi
# shellcheck disable=SC2016 # código JavaScript
PASS_HASH="$(dc f0 exec -T app node -e '
  const c = require("node:crypto");
  const salt = c.randomBytes(16);
  const hash = c.argon2Sync("argon2id", { message: require("node:fs").readFileSync(0), nonce: salt, parallelism: 1, passes: 2, memory: 19456, tagLength: 32 });
  const b64 = (b) => b.toString("base64").replace(/=+$/, "");
  process.stdout.write("$argon2id$v=19$m=19456,t=2,p=1$" + b64(salt) + "$" + b64(hash));
' < "$WORK_DIR/senha" 2>/dev/null)"
[ -n "$PASS_HASH" ] || fail "não consegui gerar o hash da senha efêmera"
sql f0 "$ENS_PG_DB" "
update public.users u
set name = 'Ensaio F1 ' || s.n, email = 'ensaio-f1-' || s.n || '@finah.invalid', password_hash = '$PASS_HASH',
    totp_enabled_at = now(), totp_secret = 'v1:ensaio-f1', recovery_code_hashes = array[$CODE_HASHES]
from (select id, row_number() over (order by id) as n from public.users) s
where u.id = s.id;" >/dev/null || fail "não consegui trocar os dados dos usuários da cópia"

login_todos fase0 1
CUT_DATE="$(TZ=America/Sao_Paulo date +%F)"
[ "$(TZ=America/Sao_Paulo date +%H)" != 23 ] || say "aviso: perto da meia-noite; se a data virar, os totais podem mudar"
retrato f0 T0
[ "$BOT_SAI" = 0 ] || tem_bot T0 || fail "passo 1: a fase 0 não tem a migração 0013, mas public.bot_messages já não existe"
say "passo 1 (retrato na fase 0): pass (usuarios=$NUM_USERS tabelas=$(wc -l < "$WORK_DIR/contagens-T0" | tr -d '[:space:]'))"

# Daqui em diante publica como o deploy. Ponto de partida: a produção de hoje, fase 0 no ar e marcada.
mkdir "$WORK_DIR/live" "$WORK_DIR/estado"
chmod 700 "$WORK_DIR/estado"
write_env live "$APP_TAG" "$BACKUP_NOVO"
cp -- "$WORK_DIR/backup-image.yml" "$WORK_DIR/live/docker-compose.override.yml"
cp -- "$WORK_DIR/f0/docker-compose.yml" "$WORK_DIR/live/docker-compose.yml"
docker tag "$OLD_IMAGE" "$APP_TAG" >/dev/null || fail "não consegui etiquetar a imagem da fase 0"
BUILT_IMAGES+=("$APP_TAG")
guarda "$MID_DIR" mark || fail "deploy-guard.sh mark falhou na fase 0"
[ -f "$WORK_DIR/estado/fase0-aplicada" ] || fail "o deploy-guard.sh não reconheceu a fase 0 no ponto de partida"

# ─────────────────────────── 2. trava da migração que fecha a cópia ───────────────────────────
publicar_e_conferir "$MID_DIR" meio
guarda "$MID_DIR" mark || fail "passo 2: deploy-guard.sh mark falhou depois da publicação 1"
login_todos edu81 2
# Publicação 2 antes da hora: o migrate falha, app e worker não são trocados e a volta não toca neles (EDU-151).
CID_APP="$(cid_no_ar app)"; CID_WORKER="$(cid_no_ar worker)"
[ -n "$CID_APP" ] && [ -n "$CID_WORKER" ] || fail "passo 2: app ou worker fora do ar antes da publicação"
exigir_mesmos_containers() { # <o que aconteceu>
  [ "$(cid_no_ar app)" = "$CID_APP" ] && [ "$(cid_no_ar worker)" = "$CID_WORKER" ] \
    || fail "passo 2: $1 e app ou worker foram trocados"
}
if publicar "$NEW_DIR" f1; then
  fail "passo 2: a migração da fase 1 passou antes da cópia das contas"
fi
TRAP_OUT="$(cat "$WORK_DIR/migrate.log")"
grep -q 'banco central recusada' <<<"$TRAP_OUT" || fail "passo 2: migrate falhou por outro motivo"
saida_limpa "$TRAP_OUT" || fail "passo 2: a saída da migração recusada expôs dado sensível"
exigir_mesmos_containers "o migrate falhou"
wait_health
home_abriu "$WORK_DIR/jar-edu81-1" || fail "passo 2: o app parou de atender depois do migrate que falhou"
guarda "$NEW_DIR" rollback || fail "passo 2: a volta (deploy-guard.sh rollback) falhou"
exigir_volta "passo 2"
exigir_mesmos_containers "a volta rodou"
wait_health
[ "$(contar meio "$CENTRAL_DB" "select count(*) from public.central_meta where key = 'backfill_closed'")" = 0 ] \
  || fail "passo 2: a cópia foi fechada apesar da recusa"
say "passo 2 (migracao recusada antes da copia): pass (app e worker nao trocados; volta sem tocar neles)"

# ─────────────────────────── 3. cópia das contas (EDU-81) ───────────────────────────
if [ ${#TITULAR[@]} -gt 0 ]; then
  if OUT="$(backfill)"; then fail "passo 3: com empate, a cópia sem --titular passou"; fi
  grep -q 'titular' <<<"$OUT" || fail "passo 3: com empate, a cópia sem --titular falhou por outro motivo"
  saida_limpa "$OUT" || fail "passo 3: a saída da cópia recusada expôs dado sensível"
  [ "$(contas_no_central)" = 0 ] && [ "$(contar meio "$CENTRAL_DB" 'select count(*) from public.memberships')" = 0 ] \
    || fail "passo 3: com empate, a cópia recusada gravou no central"
  say "  3_empate_sem_titular_recusado: pass"
fi
OUT="$(backfill ${TITULAR[@]+"${TITULAR[@]}"})" || fail "passo 3: backfill falhou${TITULAR:+ (com empate, --mid-dir precisa da EDU-148)}"
saida_limpa "$OUT" || fail "passo 3: a saída do backfill expôs dado sensível"
conferir_copia "passo 3"
[ "$(contas_no_central)" = "$NUM_USERS" ] || fail "passo 3: contas no central diferentes dos usuários"
OUT="$(backfill ${TITULAR[@]+"${TITULAR[@]}"})" || fail "passo 3: 2ª execução do backfill falhou"
grep -q 'novas: 0 contas, 0 vínculos' <<<"$OUT" || fail "passo 3: 2ª execução do backfill não foi idempotente"
[ "$(contas_no_central)" = "$NUM_USERS" ] || fail "passo 3: 2ª execução mudou o número de contas"
# A cópia não grava households.schema_version: sem o migrate de novo a Família 1 fica nula, o app mostra
# "Em manutenção" e o worker a pula. É o mesmo comando da janela.
OUT="$(dc meio run --rm --no-deps -T migrate </dev/null 2>&1)" || fail "passo 3: o migrate depois da cópia falhou"
saida_limpa "$OUT" || fail "passo 3: a saída do migrate depois da cópia expôs dado sensível"
exigir_versao_da_imagem meio "passo 3"
conferir_copia "passo 3 (depois do migrate)"
[ "$(contas_no_central)" = "$NUM_USERS" ] || fail "passo 3: o migrate depois da cópia mudou o número de contas"
say "passo 3 (copia das contas): pass (conferir=IGUAL contas=$NUM_USERS schema_version=da_imagem)"

# ─────────────────────────── 4. corte para o central ───────────────────────────
T_INI="$(date +%s)"
publicar_e_conferir "$NEW_DIR" f1
TEMPO_CORTE="$(( $(date +%s) - T_INI ))"
# A publicação 2 pode trazer migração nova: a Família tem que sair na versão da imagem da fase 1.
exigir_versao_da_imagem f1 "passo 4"

# 4a: depois da migração 0003 a cópia recusa e não grava.
ANTES="$(digital_das_contas)"
if OUT="$(dc f1 --profile backfill run --rm -T backfill </dev/null 2>&1)"; then
  fail "passo 4a: backfill rodou depois de a cópia ser fechada"
fi
grep -q 'Cópia fechada' <<<"$OUT" || fail "passo 4a: backfill falhou por outro motivo"
saida_limpa "$OUT" || fail "passo 4a: a saída do backfill recusado expôs dado sensível"
[ "$(digital_das_contas)" = "$ANTES" ] || fail "passo 4a: backfill recusado alterou as contas"
say "  4a_copia_fechada: pass"

# 4b/4c: login pelo central; o código usado sai do central, não de users. O cookie fica guardado para o passo 6.
login_todos fase1 3
CODIGOS_USERS="$(contar f1 "$ENS_PG_DB" 'select coalesce(sum(cardinality(recovery_code_hashes)), 0) from public.users')"
CODIGOS_CENTRAL="$(contar f1 "$CENTRAL_DB" 'select coalesce(sum(cardinality(recovery_code_hashes)), 0) from public.accounts')"
[ "$CODIGOS_CENTRAL" -lt "$CODIGOS_USERS" ] || fail "passo 4b: o login não gravou no central"
igual_ao_t0 f1 T1
say "  4b_login_pelo_central_e_totais: pass"
[ "$BOT_SAI" = 0 ] \
  || say "  4b_bot_messages_apagada_pela_0013: pass (linhas_antes=$(awk '$1 == "public.bot_messages" { print $2 }' "$WORK_DIR/contagens-T0"))"

# 4d: app e worker só com finah_app, sem superusuário nem provisioner (EDU-124 item 2).
for svc in app worker; do
  cid="$(dc f1 ps -q "$svc" 2>/dev/null | head -n 1)"
  [ -n "$cid" ] || fail "passo 4d: container $svc não encontrado"
  env_dump="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$cid" 2>/dev/null)"
  ! grep -Fqf <(printf '%s\n' "$ENS_PG_PASS" "$ENS_PROV_PASS") <<<"$env_dump" \
    || fail "passo 4d: $svc recebeu credencial privilegiada"
  grep -q '^DATABASE_URL=postgres://finah_app:' <<<"$env_dump" || fail "passo 4d: DATABASE_URL de $svc não usa finah_app"
  grep -q '^CENTRAL_DATABASE_URL=postgres://finah_app:' <<<"$env_dump" \
    || fail "passo 4d: CENTRAL_DATABASE_URL de $svc não usa finah_app"
done
say "  4d_env_app_worker: pass"

# 4e (B1): central fora do ar = login e sessão recusados, sem cair para users.
JAR1="$WORK_DIR/jar-fase1-1"
JARR="$WORK_DIR/jar-recusado"
sql f1 "$ENS_PG_DB" "
alter database $CENTRAL_DB with allow_connections false;
select count(pg_terminate_backend(pid)) from pg_stat_activity where datname = '$CENTRAL_DB';" >/dev/null \
  || fail "passo 4e: não consegui derrubar o central"
[ "$(http_code "$BASE/api/health")" = 503 ] || fail "passo 4e: /api/health deveria responder 503 sem o central"
! home_abriu "$JAR1" || fail "passo 4e: sessão aceita com o central fora"
exigir_login_recusado "passo 4e (login aceito com o central fora)" "$JARR" 1 4
sql f1 "$ENS_PG_DB" "alter database $CENTRAL_DB with allow_connections true;" >/dev/null \
  || fail "passo 4e: não consegui religar o central"
wait_health
esperar_ops f1
home_abriu "$JAR1" || fail "passo 4e: sessão não voltou com o central religado"
! jar_tem_sessao "$JARR" && ! home_abriu "$JARR" \
  || fail "passo 4e: o login recusado passou a valer depois de religar o central"
say "  4e_central_fora: pass"

# 4f (B2): conta ou Família bloqueada é recusada.
sql f1 "$CENTRAL_DB" "update public.accounts set status = 'blocked' where email = 'ensaio-f1-1@finah.invalid';" >/dev/null \
  || fail "passo 4f: não consegui bloquear a conta"
[[ "$(cookie_home "$JAR1")" == 30* ]] || fail "passo 4f: sessão de conta bloqueada não foi recusada"
exigir_login_recusado "passo 4f (conta bloqueada conseguiu entrar)" "$JARR" 1 4
sql f1 "$CENTRAL_DB" "update public.accounts set status = 'active' where email = 'ensaio-f1-1@finah.invalid';" >/dev/null \
  || fail "passo 4f: não consegui desbloquear a conta"
! jar_tem_sessao "$JARR" && ! home_abriu "$JARR" \
  || fail "passo 4f: o login recusado passou a valer depois do desbloqueio"
sql f1 "$CENTRAL_DB" "update public.households set status = 'blocked';" >/dev/null \
  || fail "passo 4f: não consegui bloquear a Família"
# Cada tela tem que falhar (não abrir) e deixar uma linha nova de recusa no log do app.
linhas_recusa() { dc f1 logs --no-color app 2>&1 | grep -c 'recusada: status blocked' || true; }
R0="$(linhas_recusa)"
! home_abriu "$JAR1" || fail "passo 4f: Família bloqueada abriu o início"
R1="$(linhas_recusa)"
[ "$R1" -gt "$R0" ] || fail "passo 4f: Família bloqueada não foi recusada no início (sem linha nova no log)"
! lancamentos_abriu "$JAR1" || fail "passo 4f: Família bloqueada abriu /lancamentos"
R2="$(linhas_recusa)"
[ "$R2" -gt "$R1" ] || fail "passo 4f: Família bloqueada não foi recusada em /lancamentos (sem linha nova no log)"
sql f1 "$CENTRAL_DB" "update public.households set status = 'active';" >/dev/null \
  || fail "passo 4f: não consegui desbloquear a Família"
home_abriu "$JAR1" || fail "passo 4f: sessão não voltou após o desbloqueio"
say "  4f_bloqueios: pass"
exigir_sem_criacao_de_familia
say "  4g_provisioner: não se aplica (o código ensaiado não cria Família; EDU-87)"

# 4h: a publicação da EDU-82 falhou depois da troca e o deploy voltou sozinho para a EDU-81 (versão do meio). Essa
# volta não roda o migrate nem encerra sessões; quem encerra é o SQL abaixo, com app e worker parados (adendo A1/A2).
# Antes, ainda na fase 1, sobe a versão da sessão no central (o que "sair de todos" faz) e emite o cookie de
# prova: só ele pega o salto errado.
sql f1 "$CENTRAL_DB" 'update public.accounts set session_version = session_version + 1;' >/dev/null \
  || fail "passo 4h: não consegui subir a versão da sessão no central"
for n in $(seq 1 "$NUM_USERS"); do
  [[ "$(cookie_home "$WORK_DIR/jar-fase1-$n")" == 30* ]] \
    || fail "passo 4h: o cookie da etapa 4 continuou valendo no central depois de subir a versão"
done
login_todos novo 5
CID_APP="$(cid_no_ar app)"; CID_WORKER="$(cid_no_ar worker)"
guarda "$NEW_DIR" rollback || fail "passo 4h: a volta automática (deploy-guard.sh rollback) falhou"
exigir_volta "passo 4h"
[ "$(cid_no_ar app)" != "$CID_APP" ] && [ "$(cid_no_ar worker)" != "$CID_WORKER" ] \
  || fail "passo 4h: a volta não trocou app e worker"
wait_health
esperar_ops meio
# Controle: sem o SQL o cookie da etapa 4 ainda vale na versão do meio; senão a prova seguinte não prova nada.
for n in $(seq 1 "$NUM_USERS"); do
  home_abriu "$WORK_DIR/jar-fase1-$n" || fail "passo 4h: controle falhou (cookie já recusado antes do SQL)"
done
encerrar_sessoes live "passo 4h"
religar
for n in $(seq 1 "$NUM_USERS"); do
  for jar in "jar-fase1-$n" "jar-novo-$n"; do
    [[ "$(cookie_home "$WORK_DIR/$jar")" == 30* ]] || fail "passo 4h: sessão da fase 1 continuou valendo após a volta para a EDU-81"
  done
done
login_todos meio 6
igual_ao_t0 meio T4H
say "  4h_volta_automatica_para_edu81: pass"
# Só no ensaio: devolve users ao valor de antes do 4h, para o passo 6 provar o salto sozinho.
repor_sessoes f1 "passo 4h"
publicar_e_conferir "$NEW_DIR" f1
guarda "$NEW_DIR" mark || fail "passo 4h: deploy-guard.sh mark falhou"
for n in $(seq 1 "$NUM_USERS"); do
  home_abriu "$WORK_DIR/jar-novo-$n" || fail "passo 4h: o cookie novo não voltou a valer na fase 1 (o central não mudou)"
done
say "passo 4 (corte para o central): pass tempo_publicacao_fase1_s=${TEMPO_CORTE}"

# ─────────────────────────── 5. backup e ensaio de restauração (EDU-88/92) ───────────────────────────
# backup.sh e ensaio.sh são os da imagem construída de --new-dir, sem envio externo.
HH_ID="$(sql f1 "$CENTRAL_DB" 'select id from public.households' | tr -d '[:space:]')"
[[ "$HH_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] \
  || fail "passo 5: não identifiquei a Família 1"
T_INI="$(date +%s)"
subir_backup f1 "passo 5"
backup_fase1 f1 "passo 5"
# Dump solto em daily/ = a Família não foi reconhecida e o backup caiu no formato antigo.
[ "$(quantos_dumps daily "$ENS_PG_DB")" = 0 ] || fail "passo 5: a Família 1 foi guardada no formato antigo"
parar_backup f1 "passo 5"
say "passo 5 (backup e restauracao): pass (tabelas_central=$N_TABELAS saldos_familia=$N_SALDOS tempo_s=$(( $(date +%s) - T_INI )))"

# ─────────────────────────── 6. volta para a fase 0 ───────────────────────────
# O cookie de prova (jar-novo) foi emitido no 4h, depois de subir a versão do central: com `+ 1` ele voltaria a valer.
T_INI="$(date +%s)"
dc live stop app worker >/dev/null 2>&1 || fail "passo 6: não consegui parar app e worker"
cp -- "$WORK_DIR/f0/docker-compose.yml" "$WORK_DIR/live/docker-compose.yml"
docker tag "$OLD_IMAGE" "$APP_TAG" >/dev/null || fail "passo 6: não consegui voltar a imagem da fase 0"
verify_rendered_isolation live f0
religar
# Controle: sem o SQL o cookie da etapa 4 ainda vale na fase 0; senão a prova seguinte não prova nada.
for n in $(seq 1 "$NUM_USERS"); do
  home_abriu "$WORK_DIR/jar-fase1-$n" || fail "passo 6: controle falhou (cookie já recusado antes do SQL)"
done
encerrar_sessoes live "passo 6"
religar
for n in $(seq 1 "$NUM_USERS"); do
  for jar in "jar-fase1-$n" "jar-novo-$n"; do
    [[ "$(cookie_home "$WORK_DIR/$jar")" == 30* ]] || fail "passo 6: sessão da fase 1 continuou valendo após a volta"
  done
done
login_todos volta 7
TEMPO_VOLTA="$(( $(date +%s) - T_INI ))"
igual_ao_t0 f0 T2
# Adendo A5: a publicação reconstrói finah-backup:local, e a volta tem que terminar com backup conferido.
# A volta automática do deploy devolve só o app e o Compose: a imagem de backup nova fica.
write_env f0 "$OLD_IMAGE" "$BACKUP_NOVO"
verify_rendered_isolation f0
subir_backup f0 "passo 6 (backup novo com o Compose da fase 0)"
backup_fase1 f0 "passo 6 (backup novo com o Compose da fase 0)"
say "  6a_backup_novo_no_compose_fase0: pass"
# O plano de volta manual devolve a imagem de backup guardada antes da janela.
write_env f0 "$OLD_IMAGE" "$BACKUP_FASE0"
verify_rendered_isolation f0
subir_backup f0 "passo 6 (backup da fase 0)"
N_ANTES="$(quantos_dumps daily "$ENS_PG_DB")"
rodar_backup f0 "passo 6 (backup da fase 0)"
exigir_dump_novo "passo 6 (backup da fase 0)" daily "$ENS_PG_DB" "$N_ANTES"
rodar_ensaio f0 "passo 6 (backup da fase 0)"
[ -n "$(conferidos 'saldos: ([1-9][0-9]*) conferidos')" ] || fail "passo 6 (backup da fase 0): ensaio.sh não conferiu os saldos"
parar_backup f0 "passo 6"
say "  6b_imagem_de_backup_da_fase0: pass"
say "passo 6 (volta para a fase 0): pass tempo_volta_s=${TEMPO_VOLTA}"

# ─────────────────────────── 7. reaplica a fase 1 ───────────────────────────
publicar_e_conferir "$NEW_DIR" f1
login_todos reaplicado 8
DML="$(sql f1 "$ENS_PG_DB" "
do \$\$
declare
  v_uid uuid := (select id from public.users order by id limit 1);
  v_day date := date '$CUT_DATE';
  v_acc uuid;
  v_cat uuid;
  v_tx uuid;
  v_batch uuid;
  v_sha text := md5(random()::text) || md5(clock_timestamp()::text);
begin
  select id into v_acc from public.bank_accounts order by is_primary desc, created_at asc limit 1;
  select id into v_cat from public.categories where kind = 'EXPENSE' and archived_at is null limit 1;
  if v_acc is null or v_cat is null then
    raise exception 'ensaio: sem conta ou categoria para testar o DML';
  end if;
  insert into public.transactions (kind, status, description, amount_cents, payment_method, bank_account_id,
    category_id, transaction_date, posted_date, due_date, created_by_user_id)
  values ('EXPENSE', 'POSTED', 'Ensaio F1 sintetico', 100, 'PIX', v_acc, v_cat, v_day, v_day, v_day, v_uid)
  returning id into v_tx;
  insert into public.audit_log (user_id, entity, entity_id, action, after)
  values (v_uid, 'transactions', v_tx, 'CREATE', '{\"source\":\"ensaio_f1\"}'::jsonb);
  delete from public.transactions where id = v_tx;
  insert into public.import_batches (kind, format, file_name, file_sha256, bank_account_id, uploaded_by_user_id)
  values ('BANK_STATEMENT', 'CSV', 'ensaio-f1.csv', v_sha, v_acc, v_uid)
  returning id into v_batch;
  insert into public.import_lines (batch_id, bank_account_id, dedup_key, line_date, amount_cents, raw_description)
  values (v_batch, v_acc, 'ensaio-f1-' || v_sha, v_day, -100, 'Linha sintetica ensaio F1');
  delete from public.import_batches where id = v_batch;
end \$\$;
select 'ok';" finah_app)" || fail "passo 7: DML como finah_app falhou"
[ "$DML" = ok ] || fail "passo 7: DML como finah_app não confirmou"
igual_ao_t0 f1 T3
[ "$(nginx_sha)" = "$NGINX_ANTES" ] || fail "passo 7: configuração do nginx mudou"
say "passo 7 (reaplica a fase 1): pass (login, DML, geracao diaria, totais iguais, nginx=$([ "$NGINX_ANTES" = ausente ] && echo ausente || echo igual))"

RESULT_OK=1
# O passo 8 roda no trap EXIT.
