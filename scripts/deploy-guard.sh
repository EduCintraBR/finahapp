#!/usr/bin/env bash
# Travas do deploy de produção (EDU-114): senhas dos papéis, cópia do Compose para a volta completa,
# marca da fase 0 e volta automática (imagem + Compose juntos, ou nada).
#
# Uso (o deploy.yml manda este arquivo pelo SSH com `bash -s -- <comando> <APP_DIR> <STATE_DIR>`):
#   check-window                               no runner, só variáveis de ambiente: horário, tentativa e origem da publicação
#   check-commit-date                          no runner (Deploy dev), só informa: a data do commit passa na regra?
#   check-branch    <repo_dir>                 no runner: o ramo traz o roles.mjs (senão falha fechada)
#   check-passwords <APP_DIR> <STATE_DIR>      senhas como o Compose a publicar as resolve: formato, tamanho e distintas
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
NEXT_FILE="compose.next.yml"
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

# Compose $1 renderizado com o .env do servidor, em JSON. `docker compose config` mostra as senhas: só vai por pipe.
render() {
  # Só DOCKER_HOST e DOCKER_CONTEXT passam (qual Docker usar, o mesmo do ensaio); o resto do ambiente fica limpo.
  local docker_env=()
  [ -z "${DOCKER_HOST:-}" ] || docker_env+=("DOCKER_HOST=$DOCKER_HOST")
  [ -z "${DOCKER_CONTEXT:-}" ] || docker_env+=("DOCKER_CONTEXT=$DOCKER_CONTEXT")
  env -i PATH="$PATH" HOME="${HOME:-/}" ${docker_env[@]+"${docker_env[@]}"} docker compose ${GUARD_PROJECT:+-p "$GUARD_PROJECT"} --project-directory "$APP" --env-file "$APP/.env" \
    -f "$1" config --format json 2>/dev/null </dev/null
}

# 0 se, no Compose renderizado de $1, app e worker só têm credencial do finah_app no banco; 3 se não; outro código se
# não deu para conferir. Não imprime nada do Compose: o JSON só passa por um pipe para o python3 (-I: sem sitecustomize
# nem diretório atual).
compose_usa_finah_app() {
  need_python
  (
    set -o pipefail
    render "$1" | python3 -I -c '
import json, sys
from urllib.parse import parse_qs, urlsplit

PROIBIDAS = {"POSTGRES_PASSWORD", "ADMIN_DATABASE_URL", "PROVISIONER_DATABASE_URL", "FINAH_PROVISIONER_DB_PASSWORD",
             "PGUSER", "PGPASSWORD", "PGPASSFILE", "PGSERVICE", "PGSERVICEFILE"}
ESQUEMAS = ("postgres", "postgresql")
try:
    services = json.load(sys.stdin)["services"]
    segredos = {
        (services.get(s, {}).get("environment") or {}).get(v)
        for s, v in (("db", "POSTGRES_PASSWORD"), ("migrate", "FINAH_PROVISIONER_DB_PASSWORD"))
    } - {None, ""}
    for name in ("app", "worker"):
        env = services.get(name, {}).get("environment") or {}
        if not env.get("DATABASE_URL"):
            sys.exit(3)
        for key, value in env.items():
            if not value:
                continue
            if key in PROIBIDAS or value in segredos:
                sys.exit(3)
            if key.endswith("DATABASE_URL") or value.split("://")[0].lower() in ESQUEMAS:
                url = urlsplit(value)
                query = parse_qs(url.query)
                if url.scheme not in ESQUEMAS or url.username != "finah_app" or url.password in segredos:
                    sys.exit(3)
                if "user" in query or "password" in query:
                    sys.exit(3)
except Exception:
    sys.exit(2)
' >/dev/null 2>&1
  )
}

# Data do commit do push (EDU-232): formato, no máximo 4 horas e no máximo 5 min no futuro.
check_commit_date() {
  local agora="$1" no="$2" commit idade
  [[ "${COMMIT_EM:-}" =~ ^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:]{8}(Z|[+-][0-9]{2}:[0-9]{2})$ ]] &&
    commit="$(date -d "$COMMIT_EM" +%s)" || die "$no data do commit inválida."
  idade=$((10#$agora - commit))
  [ "$idade" -ge -300 ] && [ "$idade" -le 14400 ] || die "$no data do commit fora do limite (4 horas)."
}

# Só informa (Deploy dev): a data que o GitHub manda no push passa na mesma regra da produção?
cmd_check_commit_date() {
  printf 'Data recebida: %q\n' "${COMMIT_EM:-}"
  check_commit_date "$(date +%s)" "Data recusada:"
  echo "Data do commit aceita."
}

# Janela de publicação e tentativa única (EDU-232). Ver "Publicação recusada" no docs/GUIA.md.
# AGORA_S (relógio em segundos) existe só para os testes: o deploy.yml não a define.
cmd_check_window() {
  local no="Publicação recusada:" agora="${AGORA_S:-$(date +%s)}" hora urgente=nao
  [ "${TENTATIVA:-}" = 1 ] || die "$no run repetida; é preciso ordem nova."
  [ "${REF:-}" = refs/heads/main ] || die "$no ramo diferente da main."
  [[ "${SHA:-}" =~ ^[0-9a-f]{40}$ ]] || die "$no SHA inválido."
  # Conferido antes de qualquer conta: o bash executa comando escondido em valor usado dentro de $(( )).
  [[ "$agora" =~ ^[0-9]{10}$ ]] || die "$no relógio inválido."
  case "${EVENTO:-}" in
    push)
      # Run presa na CI ou na fila não publica horas depois sem ordem nova.
      check_commit_date "$agora" "$no"
      ;;
    workflow_dispatch)
      [ "${SHA_DIGITADO:-}" = "$SHA" ] || die "$no SHA digitado diferente do topo da main."
      [ "${URGENCIA:-}" != true ] || urgente=sim
      ;;
    *) die "$no evento desconhecido." ;;
  esac
  hora="$(TZ='<-03>3' date -d "@$agora" +%H%M)"
  if [ "$urgente" = nao ] && { [ "$((10#$hora))" -ge 2115 ] || [ "$((10#$hora))" -lt 330 ]; }; then
    die "$no fora do horário (21h15 a 03h30, Brasília)."
  fi
  echo "Horário e tentativa conferidos."
}

cmd_check_branch() {
  local repo="${1:?repo_dir}"
  grep -Eq "roles:[[:space:]]*'src/db/roles\.ts'" "$repo/scripts/build-scripts.mjs" 2>/dev/null &&
    [ -f "$repo/src/db/roles.ts" ] ||
    die "Este ramo não gera o dist/roles.mjs (papéis do banco). Deploy recusado antes de mexer na VPS (falha fechada, EDU-114)."
  echo "Ramo traz o roles.mjs."
}

cmd_check_passwords() {
  state_ok
  need_python
  [ -f "$APP/.env" ] || die "Arquivo .env não encontrado em $APP."
  # O deploy.yml grava aqui o Compose que vai publicar: as senhas conferidas são as que o migrate dele vai receber.
  local next="$STATE/$NEXT_FILE" report status=0
  [ -f "$next" ] || die "Compose a publicar não encontrado na pasta de estado (falha fechada)."
  report="$(
    set -o pipefail
    render "$next" | MIN="$MIN_PASSWORD_LENGTH" python3 -I -c '
import json, os, re, sys

try:
    services = json.load(sys.stdin)["services"]
    migrate = services["migrate"]["environment"]
    pg = services["db"]["environment"]["POSTGRES_PASSWORD"] or ""
except Exception:
    sys.exit(2)
papeis = ("FINAH_APP_DB_PASSWORD", "FINAH_PROVISIONER_DB_PASSWORD")
app, prov = (migrate.get(v) or "" for v in papeis)
for nome, valor in zip(("POSTGRES_PASSWORD",) + papeis, (pg, app, prov)):
    if not valor:
        print(f"Defina {nome} no .env da VPS antes de publicar (ver docs/GUIA.md).")
        sys.exit(1)
formato = re.compile("[A-Za-z0-9]{%s,}" % os.environ["MIN"])
ruins = [n for n, v in zip(papeis, (app, prov)) if not formato.fullmatch(v)]
if ruins:
    print(", ".join(ruins) + " fora do formato exigido (só letras e números, tamanho mínimo; ver docs/GUIA.md). Nada foi alterado.")
    sys.exit(1)
if len({pg, app, prov}) != 3:
    print("As 3 senhas (POSTGRES_PASSWORD, FINAH_APP_DB_PASSWORD, FINAH_PROVISIONER_DB_PASSWORD) precisam ser diferentes entre si. Nada foi alterado.")
    sys.exit(1)
' 2>/dev/null
  )" || status=$?
  if [ "$status" != 0 ]; then
    [ -n "$report" ] ||
      report="Não consegui ler as senhas pelo Compose: confira no .env POSTGRES_PASSWORD, FINAH_APP_DB_PASSWORD e FINAH_PROVISIONER_DB_PASSWORD (ver docs/GUIA.md). Nada foi alterado."
    die "$report"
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
  local tmp="$STATE/.tmp.$$" live_hash
  trap "rm -f '$tmp' '$tmp.sha'" EXIT
  live_hash="$(hash_of "$APP/docker-compose.yml")"
  cp "$APP/docker-compose.yml" "$tmp"
  # O hash é o do original: a volta confere a cópia contra ele.
  printf '%s\n' "$live_hash" >"$tmp.sha"
  mv -f "$tmp" "$STATE/$COPY_FILE"
  mv -f "$tmp.sha" "$STATE/$HASH_FILE"
  history_add "compose-guardado"
  echo "Compose ao vivo guardado para a volta (com o hash do original)."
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
  local conf=0
  compose_usa_finah_app "$APP/docker-compose.yml" || conf=$?
  # Vermelho sem fechar a publicação: o próximo deploy só depois de o Eduardo conferir o servidor.
  [ "$conf" = 0 ] || [ "$conf" = 3 ] ||
    die "Não consegui conferir o Compose no ar. A publicação segue marcada como em andamento (ver docs/GUIA.md)."
  [ "$conf" = 0 ] || [ ! -f "$STATE/$MARK_FILE" ] ||
    die "A marca da fase 0 existe, mas o Compose no ar não usa só o finah_app em app e worker. A publicação segue marcada como em andamento (ver docs/GUIA.md)."
  if [ "$conf" = 0 ]; then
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
  local nada="Nada foi alterado."
  [ "$volta_super" = 0 ] ||
    nada="Imagem e Compose não mudaram, mas a trava ($LOCK_FILE) já foi gravada: deploys parados até o Eduardo liberar."
  docker tag "$PREVIOUS" "$IMAGE" </dev/null || die "Não consegui voltar a imagem. $nada"
  if ! mv -f "$staged" "$APP/docker-compose.yml"; then
    [ -z "$current_image" ] || docker tag "$current_image" "$IMAGE" </dev/null || true
    die "Não consegui voltar o Compose; a imagem foi desfeita. $nada"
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
  check-window) cmd_check_window ;;
  check-commit-date) cmd_check_commit_date ;;
  check-branch) cmd_check_branch "${2:-}" ;;
  check-passwords | prepare-state | start-publish | mark | rollback)
    APP="${2:?APP_DIR}"
    STATE="${3:-}"
    [ "$command" = check-passwords ] || [ -n "$STATE" ] || die "STATE_DIR ausente."
    ensaio_ok "$APP" ${STATE:+"$STATE"}
    "cmd_${command//-/_}"
    ;;
  *)
    echo "Uso: deploy-guard.sh check-window|check-commit-date|check-branch|check-passwords|prepare-state|start-publish|mark|rollback ..." >&2
    exit 64
    ;;
esac
