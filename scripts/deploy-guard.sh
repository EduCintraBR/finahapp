#!/usr/bin/env bash
# Travas do deploy de produção (EDU-114): senhas dos papéis, cópia do Compose para a volta completa,
# marca da fase 0 e volta automática (imagem + Compose juntos, ou nada).
#
# Uso (o deploy.yml manda este arquivo pelo SSH com `bash -s -- <comando> <APP_DIR> <STATE_DIR>`):
#   check-branch    <repo_dir>                 no runner: o ramo traz o roles.mjs (senão falha fechada)
#   check-passwords <APP_DIR>                  senhas do .env: formato, tamanho e distintas
#   prepare-state   <APP_DIR> <STATE_DIR>      guarda cópia do Compose ao vivo + hash (antes do envio do código)
#   start-publish   <APP_DIR> <STATE_DIR>      marca "publicação em andamento" (antes do envio do código)
#   mark            <APP_DIR> <STATE_DIR>      depois de um deploy bom: grava a marca da fase 0 e fecha a publicação
#   rollback        <APP_DIR> <STATE_DIR>      volta imagem + Compose guardados, ou recusa e deixa tudo como está
#
# A volta só sobe serviços se o publicar.sh chegou a trocá-los (marca `troca-iniciada`), sem o migrate e com
# --no-deps (EDU-151). Antes da troca, voltam só a etiqueta da imagem e o Compose: nenhum contêiner é tocado.
#
# Modo ensaio: GUARD_ENSAIO, GUARD_PROJECT, GUARD_IMAGE e GUARD_PREVIOUS_IMAGE. Exige projeto de ensaio e
# etiquetas próprias, fora das pastas da produção, e recusa antes de qualquer comando docker.
#
# O log do Actions é público: este script NUNCA imprime valor de senha, tamanho de senha nem o Compose renderizado
# (`docker compose config` mostra as senhas). Só passou/falhou e o nome da variável.
#
# Códigos de saída: 0 ok · 1 falha fechada (na volta, se o `up` falhar, imagem e Compose já voltaram) · 2 volta recusada (nada foi alterado)
#                   3 a volta devolveu um Compose sem finah_app (superusuário): vermelho, nova tentativa só com o Eduardo.
set -eu
set +x

MARK_FILE="fase0-aplicada"
LOCK_FILE="rollback-travado"
PENDING_FILE="publicacao-pendente"
COPY_FILE="compose.previous.yml"
HASH_FILE="compose.previous.sha256"
HISTORY_FILE="historico.log"
SWAP_FILE="troca-iniciada"
MIN_PASSWORD_LENGTH=32
# Projeto e etiquetas da imagem. Só o ensaio da fase 0 troca, para nunca tocar na produção (ver ensaio_ok).
IMAGE="${GUARD_IMAGE:-finah:local}"
PREVIOUS="${GUARD_PREVIOUS_IMAGE:-finah:previous}"

dc() { docker compose ${GUARD_PROJECT:+-p "$GUARD_PROJECT"} "$@"; }

# Sem nenhuma GUARD_*, é o deploy de verdade. Com qualquer uma, só passa um ensaio completo.
ensaio_ok() {
  [ -n "${GUARD_ENSAIO:-}${GUARD_PROJECT:-}${GUARD_IMAGE:-}${GUARD_PREVIOUS_IMAGE:-}" ] || return 0
  local project="${GUARD_PROJECT:-}" dir
  [[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] && [[ "$project" == *ensaio* ]] ||
    die "Ensaio recusado: GUARD_PROJECT ausente ou sem 'ensaio' no nome."
  [[ "${GUARD_IMAGE:-}" == "$project"-* ]] && [[ "${GUARD_PREVIOUS_IMAGE:-}" == "$project"-* ]] ||
    die "Ensaio recusado: GUARD_IMAGE e GUARD_PREVIOUS_IMAGE precisam começar com o nome do projeto do ensaio."
  for dir in "$@"; do
    # sem realpath a conferência falha fechada
    dir="$(realpath -m -- "$dir")" && [ -n "$dir" ] || die "Ensaio recusado: pasta da produção ou da dev."
    case "$dir/" in
      /opt/finah/* | /opt/finah-dev/* | /var/lib/finah-deploy/*) die "Ensaio recusado: pasta da produção ou da dev." ;;
    esac
  done
}

die() {
  echo "::error::$*"
  exit 1
}

# Valor da última atribuição VAR=... do .env (sem aspas e sem CR). Nunca vai para o log.
env_val() {
  { grep -E "^[[:space:]]*$2=" "$1" || true; } | tail -n 1 | cut -d= -f2- | tr -d '\r' |
    sed -E "s/^[[:space:]]+|[[:space:]]+\$//g; s/^(['\"])(.*)\1\$/\2/"
}

hash_of() { sha256sum "$1" | cut -d' ' -f1; }

history_add() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >>"$STATE/$HISTORY_FILE"; }

# A pasta de estado fica FORA do APP_DIR (o rsync --delete não alcança), só do usuário de deploy, modo 700.
# Pasta ausente nunca vale como "primeira publicação": falha fechada.
state_ok() {
  [ -d "$STATE" ] && [ ! -L "$STATE" ] ||
    die "Pasta de estado do deploy ausente no servidor. Crie-a uma vez, conforme docs/GUIA.md, antes de publicar."
  [ "$(stat -c '%a %u' "$STATE")" = "700 $(id -u)" ] ||
    die "Pasta de estado do deploy precisa ser só do usuário de deploy, modo 700 (ver docs/GUIA.md)."
}

need_python() {
  command -v python3 >/dev/null 2>&1 || die "python3 ausente no servidor: a conferência do Compose não roda (falha fechada)."
}

# 0 se, no Compose renderizado de $1, app e worker entram como finah_app. Não imprime nada do Compose:
# o JSON só passa por um pipe para o python3 (-I: sem sitecustomize nem diretório atual).
compose_usa_finah_app() {
  need_python
  (
    set -o pipefail
    env -i PATH="$PATH" HOME="${HOME:-/}" docker compose ${GUARD_PROJECT:+-p "$GUARD_PROJECT"} --project-directory "$APP" --env-file "$APP/.env" \
      -f "$1" config --format json 2>/dev/null </dev/null |
      python3 -I -c '
import json, sys
from urllib.parse import urlsplit
try:
    services = json.load(sys.stdin)["services"]
    for name in ("app", "worker"):
        url = services[name]["environment"]["DATABASE_URL"]
        if urlsplit(url).username != "finah_app":
            sys.exit(1)
except Exception:
    sys.exit(1)
' >/dev/null 2>&1
  )
}

cmd_check_branch() {
  local repo="${1:?repo_dir}"
  grep -Eq "roles:[[:space:]]*'src/db/roles\.ts'" "$repo/scripts/build-scripts.mjs" 2>/dev/null &&
    [ -f "$repo/src/db/roles.ts" ] ||
    die "Este ramo não gera o dist/roles.mjs (papéis do banco). Deploy recusado antes de mexer na VPS (falha fechada, EDU-114)."
  echo "Ramo traz o roles.mjs."
}

cmd_check_passwords() {
  local env_file="$APP/.env" var
  [ -f "$env_file" ] || die "Arquivo .env não encontrado em $APP."
  local pg app prov
  pg="$(env_val "$env_file" POSTGRES_PASSWORD)"
  app="$(env_val "$env_file" FINAH_APP_DB_PASSWORD)"
  prov="$(env_val "$env_file" FINAH_PROVISIONER_DB_PASSWORD)"
  [ -n "$pg" ] || die "Defina POSTGRES_PASSWORD no .env da VPS antes de publicar (ver docs/GUIA.md)."
  local bad=""
  for var in FINAH_APP_DB_PASSWORD FINAH_PROVISIONER_DB_PASSWORD; do
    local val
    if [ "$var" = FINAH_APP_DB_PASSWORD ]; then val="$app"; else val="$prov"; fi
    if [ -z "$val" ]; then
      die "Defina $var no .env da VPS antes de publicar (ver docs/GUIA.md)."
    fi
    # Só letras e números (a senha entra sem codificação em URL) e mínimo de $MIN_PASSWORD_LENGTH.
    if ! printf '%s' "$val" | grep -Eq "^[A-Za-z0-9]{${MIN_PASSWORD_LENGTH},}\$"; then
      bad="${bad:+$bad, }$var"
    fi
  done
  [ -z "$bad" ] || die "$bad fora do formato exigido (só letras e números, tamanho mínimo; ver docs/GUIA.md). Nada foi alterado."
  if [ "$pg" = "$app" ] || [ "$pg" = "$prov" ] || [ "$app" = "$prov" ]; then
    die "As 3 senhas (POSTGRES_PASSWORD, FINAH_APP_DB_PASSWORD, FINAH_PROVISIONER_DB_PASSWORD) precisam ser diferentes entre si. Nada foi alterado."
  fi
  echo "Senhas dos papéis: passou."
}

cmd_prepare_state() {
  state_ok
  [ -f "$APP/docker-compose.yml" ] || die "Compose ao vivo não encontrado: sem o que guardar para a volta (falha fechada)."
  if [ -f "$STATE/$LOCK_FILE" ]; then
    die "Uma volta anterior terminou em superusuário e travou os deploys. Só o Eduardo libera, depois de conferir o servidor."
  fi
  if [ -f "$STATE/$PENDING_FILE" ]; then
    die "A publicação anterior não terminou (nem deploy bom, nem volta boa): o Compose no servidor pode nunca ter subido. Só o Eduardo libera, depois de conferir o servidor."
  fi
  need_python
  # Com a marca, o Compose ao vivo tem que ser da fase 0: é ele que vai virar a cópia da volta.
  if [ -f "$STATE/$MARK_FILE" ] && ! compose_usa_finah_app "$APP/docker-compose.yml"; then
    die "A marca da fase 0 existe, mas o Compose ao vivo não usa finah_app em app e worker. Deploy recusado."
  fi
  local tmp="$STATE/.tmp.$$" live_hash copy_hash
  trap "rm -f '$tmp' '$tmp.sha'" EXIT
  live_hash="$(hash_of "$APP/docker-compose.yml")"
  cp "$APP/docker-compose.yml" "$tmp"
  copy_hash="$(hash_of "$tmp")"
  [ "$live_hash" = "$copy_hash" ] || die "A cópia do Compose não bate com o original (hash diferente). Deploy recusado."
  printf '%s\n' "$copy_hash" >"$tmp.sha"
  mv -f "$tmp" "$STATE/$COPY_FILE"
  mv -f "$tmp.sha" "$STATE/$HASH_FILE"
  history_add "compose-guardado"
  echo "Compose ao vivo guardado para a volta (hash conferido)."
}

cmd_start_publish() {
  state_ok
  rm -f "$STATE/$SWAP_FILE"
  date -u +%Y-%m-%dT%H:%M:%SZ >"$STATE/$PENDING_FILE"
  history_add "publicacao-iniciada"
  echo "Publicação marcada como em andamento."
}

cmd_mark() {
  state_ok
  need_python
  if compose_usa_finah_app "$APP/docker-compose.yml"; then
    if [ -f "$STATE/$MARK_FILE" ]; then
      echo "Marca da fase 0 já existe."
    else
      date -u +%Y-%m-%dT%H:%M:%SZ >"$STATE/$MARK_FILE"
      history_add "marca-fase0-gravada"
      echo "Marca da fase 0 gravada (app e worker entram como finah_app)."
    fi
  else
    echo "Sem marca: o Compose no ar ainda não é o da fase 0."
  fi
  rm -f "$STATE/$PENDING_FILE"
}

# Sobe a versão que voltou, como o publicar.sh: lista explícita sem o migrate (o banco só anda para frente).
volta_up() {
  local list s app=0 worker=0 services=()
  list="$(cd "$APP" && dc config --services </dev/null)" || return 1
  while IFS= read -r s; do
    case "$s" in
      '' | migrate) ;;
      *)
        services+=("$s")
        [ "$s" != app ] || app=1
        [ "$s" != worker ] || worker=1
        ;;
    esac
  done <<<"$list"
  [ "$app$worker" = 11 ] || return 1
  (cd "$APP" && dc up -d --no-build --no-deps --remove-orphans "${services[@]}" </dev/null)
}

cmd_rollback() {
  state_ok
  local copy="$STATE/$COPY_FILE" want got
  [ -f "$copy" ] && [ -f "$STATE/$HASH_FILE" ] || die "Sem cópia do Compose guardada: volta completa impossível. Nada foi alterado."
  want="$(cut -d' ' -f1 <"$STATE/$HASH_FILE")"
  got="$(hash_of "$copy")"
  [ "$want" = "$got" ] || die "A cópia guardada do Compose não bate com o hash. Volta recusada, nada foi alterado."
  docker image inspect "$PREVIOUS" >/dev/null 2>&1 </dev/null || die "Sem imagem anterior para restaurar. Volta recusada, nada foi alterado."
  need_python
  local volta_super=0
  if ! compose_usa_finah_app "$copy"; then
    if [ -f "$STATE/$MARK_FILE" ]; then
      echo "::error::Volta RECUSADA: a fase 0 já está aplicada e o Compose guardado devolveria o superusuário a app/worker. Nada foi alterado (imagem e Compose ficam como estão)."
      history_add "volta-recusada-superusuario"
      exit 2
    fi
    volta_super=1
  fi

  # Imagem e Compose voltam juntos ou nenhum: prepara tudo antes de mexer em qualquer um.
  local staged="$APP/.docker-compose.yml.volta.$$" current_image
  trap "rm -f '$staged'" EXIT
  cp "$copy" "$staged"
  [ "$(hash_of "$staged")" = "$want" ] || die "A cópia do Compose mudou ao ser preparada. Volta recusada, nada foi alterado."
  current_image="$(docker image inspect -f '{{.Id}}' "$IMAGE" 2>/dev/null </dev/null || true)"
  # A trava vem antes de qualquer alteração: se um passo daqui em diante falhar, ela já existe.
  if [ "$volta_super" = 1 ]; then
    date -u +%Y-%m-%dT%H:%M:%SZ >"$STATE/$LOCK_FILE"
    history_add "volta-em-superusuario-travada"
    echo "::warning::A volta vai devolver um Compose anterior à fase 0. Deploys já travados: só o Eduardo libera."
  fi
  docker tag "$PREVIOUS" "$IMAGE" </dev/null || die "Não consegui voltar a imagem. Nada foi alterado."
  if ! mv -f "$staged" "$APP/docker-compose.yml"; then
    [ -z "$current_image" ] || docker tag "$current_image" "$IMAGE" </dev/null || true
    die "Não consegui voltar o Compose; a imagem foi desfeita. Nada foi alterado."
  fi
  [ "$(hash_of "$APP/docker-compose.yml")" = "$want" ] || die "O Compose restaurado não bate com a cópia guardada."
  history_add "volta-feita"
  local up=0
  if [ -f "$STATE/$SWAP_FILE" ]; then
    volta_up || up=$?
  else
    history_add "volta-sem-troca"
    echo "Os serviços não chegaram a ser trocados: voltaram só a etiqueta da imagem e o Compose, sem tocar nos contêineres."
  fi
  if [ "$up" = 0 ]; then
    rm -f "$STATE/$PENDING_FILE"
  else
    history_add "volta-up-falhou"
  fi

  if [ "$volta_super" = 0 ] && ! compose_usa_finah_app "$APP/docker-compose.yml"; then
    date -u +%Y-%m-%dT%H:%M:%SZ >"$STATE/$LOCK_FILE"
    history_add "volta-em-superusuario-travada"
    volta_super=1
  fi
  if [ "$volta_super" = 1 ]; then
    echo "::error::A volta devolveu o Compose anterior à fase 0 (superusuário em app/worker). Deploys travados: nova tentativa só com o Eduardo presente."
    [ "$up" = 0 ] || echo "::error::E os serviços não subiram: confira o servidor."
    exit 3
  fi
  [ "$up" = 0 ] || die "Imagem e Compose anteriores voltaram, mas os serviços não subiram: confira o servidor."
  echo "Volta completa feita (imagem e Compose anteriores)."
}

command="${1:-}"
case "$command" in
  check-branch) cmd_check_branch "${2:-}" ;;
  check-passwords | prepare-state | start-publish | mark | rollback)
    APP="${2:?APP_DIR}"
    STATE="${3:-}"
    [ "$command" = check-passwords ] || [ -n "$STATE" ] || die "STATE_DIR ausente."
    ensaio_ok "$APP" ${STATE:+"$STATE"}
    "cmd_${command//-/_}"
    ;;
  *)
    echo "Uso: deploy-guard.sh check-branch|check-passwords|prepare-state|start-publish|mark|rollback ..." >&2
    exit 64
    ;;
esac
