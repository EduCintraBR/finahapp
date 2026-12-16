#!/usr/bin/env bash
# Deploy da dev do lado do servidor. NÃO é chamado pelo repositório: uma cópia fica instalada fora dele
# (/usr/local/bin/finah-dev-deploy) e é o "forced command" da chave SSH do deploy (authorized_keys com
# restrict,command="/usr/local/bin/finah-dev-deploy"). Quem tem a chave só consegue pedir "publique o commit X".
# Passo a passo em docs/DEPLOY-DEV.md. Mudou este arquivo? Reinstale a cópia no servidor (o merge não atualiza).
#
# Entrada: SSH_ORIGINAL_COMMAND = SHA completo (40 hex) do commit que é o TOPO atual da `origin/dev`.
# Faz: trava (um deploy por vez) → fetch do repositório público → confere que o SHA é o topo (sem replay/downgrade) →
# guarda imagem e commit atuais → checkout → limpa arquivos não rastreados → build + up (migrações antes do app) → espera /api/health e os
# healthchecks → volta atrás se falhar.
# O stdout vai para o log do GitHub Actions, que é PÚBLICO (repo público): nunca imprimir logs dos containers aqui;
# só estado e código de saída. Para investigar: SSH no servidor e `docker compose -p finah-dev logs`.
set -euo pipefail

REPO_URL=https://github.com/EduCintraBR/finahapp.git
APP_DIR=/opt/finah-dev
BRANCH=dev
PROJECT=finah-dev
IMAGE=finah-dev:local
HEALTH_URL=http://127.0.0.1:3001/api/health
LOGIN_URL=http://127.0.0.1:3001/login
compose() { docker compose -p "$PROJECT" "$@"; }
# git sem hooks nem fsmonitor: nada do repositório ou do .git local roda código durante o deploy.
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
# Arquivos só do servidor que o `git clean` nunca apaga, mesmo que o .gitignore mude um dia: segredos, backups,
# config do rclone (token do Drive) e a trava deste script. Sem -x, o que o .gitignore ignora também fica
# (node_modules, .next).
KEEP=(-e .env -e '.env.*' -e /backups/ -e /docker/backup/rclone/ -e rclone.conf -e /.deploy.lock)
# Remove o que não é do commit atual (ex.: sobras da época do rsync, como arquivos que o git já apagou e que o
# build ainda compilaria). Mostra só a contagem: os nomes ficariam no log público do Actions.
clean_untracked() {
  local n
  n="$(g clean -nd "${KEEP[@]}" | wc -l)" || return 1
  [ "$n" -gt 0 ] && log "removendo $n arquivo(s)/pasta(s) não rastreado(s)"
  g clean -fdq "${KEEP[@]}"
}
log() { printf '[deploy-dev] %s\n' "$*"; }
die() { printf '[deploy-dev] ERRO: %s\n' "$*" >&2; exit 2; }

sha="${SSH_ORIGINAL_COMMAND:-${1:-}}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "uso: informe só o SHA completo (40 caracteres hex) de um commit da $BRANCH"

cd "$APP_DIR" || die "$APP_DIR não existe"

# Um deploy por vez (o workflow também tem concurrency; isto cobre execuções manuais).
exec 9> "$APP_DIR/.deploy.lock"
flock -w 900 9 || die "outro deploy está rodando há mais de 15 min"

# 1ª execução: transforma a pasta (antes copiada por rsync) num checkout git. .env, backups e rclone.conf
# ficam onde estão (.gitignore + KEEP); o que sobrou do rsync e não está no commit sai no clean_untracked.
if [ ! -d .git ]; then
  log "iniciando o checkout git em $APP_DIR"
  g init -q
  g remote add origin "$REPO_URL"
fi
g remote set-url origin "$REPO_URL"

log "buscando a $BRANCH"
g fetch -q --depth=1 origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
tip="$(g rev-parse "origin/$BRANCH")"
if [ "$sha" != "$tip" ]; then
  # Só o topo é publicado: um commit antigo (replay/downgrade) é recusado. Num push rápido em sequência, o
  # deploy do commit mais novo publica o topo; este termina sem mexer em nada.
  log "ignorado: $sha não é o topo atual da $BRANCH ($tip); nada foi alterado"
  exit 0
fi

prev_sha="$(g rev-parse -q --verify HEAD 2>/dev/null || true)"
if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  docker tag "$IMAGE" finah-dev:previous
else
  log "sem imagem anterior"
fi

# Lista explícita e --no-deps: o `up` não roda o migrate de novo (mesma forma do scripts/publicar.sh).
swapped=0
up_sem_migrate() {
  local list s app=0 worker=0 services=()
  list="$(compose config --services </dev/null)" || return 1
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
  [ "$app$worker" = 11 ] || { log "lista de serviços sem app e worker: nada foi trocado"; return 1; }
  swapped=1
  compose up -d --no-build --no-deps --remove-orphans "${services[@]}" </dev/null
}

rollback() {
  log "falhou: voltando para a versão anterior"
  # Só estado e código de saída (o log do Actions é público). Logs: SSH no servidor.
  compose ps -a --format '{{.Service}} {{.State}} {{.Health}} exit={{.ExitCode}}' || true
  log "para ver os logs: no servidor, docker compose -p $PROJECT logs --tail=100 app migrate worker"
  if [ -n "$prev_sha" ]; then g checkout -q --force --detach "$prev_sha" && clean_untracked || true; fi
  if docker image inspect finah-dev:previous >/dev/null 2>&1 </dev/null; then
    docker tag finah-dev:previous "$IMAGE" </dev/null
    # Só sobe de novo se os serviços chegaram a ser trocados; senão, a versão anterior nunca saiu do ar.
    if [ "$swapped" = 1 ]; then
      up_sem_migrate || log "os serviços da versão anterior não subiram: confira o servidor"
    else
      log "os serviços não chegaram a ser trocados: nada a subir"
    fi
  else
    log "sem imagem anterior para restaurar"
  fi
  log "as migrações do banco só andam para frente: se a nova versão tinha uma, o banco já está nela"
}

deploy() {
  log "publicando $sha (antes: ${prev_sha:-nenhum})"
  # Dentro de `if deploy`, o set -e não vale: cada passo crítico devolve erro explicitamente.
  g -c advice.detachedHead=false checkout -q --force --detach "$sha" || return 1
  clean_untracked || return 1

  # O migrate roda antes da troca, com a versão anterior no ar (mesma ordem do scripts/publicar.sh, repetida aqui
  # porque este arquivo é uma cópia instalada fora do repositório). A saída dele não vai para o log público.
  compose build </dev/null || return 1
  compose up -d --no-build --no-recreate --no-deps --wait --wait-timeout 180 db </dev/null || return 1
  local mlog="${HOME:-/tmp}/finah-dev-migrate.log"
  : >"$mlog" && chmod 600 "$mlog" || return 1
  if ! compose run --rm --no-deps -T migrate >"$mlog" 2>&1 </dev/null; then
    log "migrate falhou: app e worker não foram trocados (saída no servidor, em ~/finah-dev-migrate.log)"
    return 1
  fi
  up_sem_migrate || return 1

  local code i bad=''
  for i in $(seq 1 40); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$HEALTH_URL" || true)"
    log "app: tentativa $i: HTTP $code"
    [ "$code" = 200 ] && break
    [ "$i" = 40 ] && { log "o app não ficou saudável a tempo"; return 1; }
    sleep 5
  done

  # Todo container com healthcheck precisa sair de "starting" para "healthy"; "unhealthy" ou parado falha.
  for i in $(seq 1 36); do
    bad="$(compose ps --format '{{.Service}} {{.State}} {{.Health}}' | awk '$2 != "running" || $3 == "starting" || $3 == "unhealthy"')"
    [ -z "$bad" ] && break
    [ "$i" = 36 ] && { log "containers não ficaram saudáveis a tempo: $bad"; return 1; }
    log "containers: tentativa $i: aguardando: $bad"
    sleep 5
  done

  curl -fsS --max-time 15 "$LOGIN_URL" | grep -q Finah || { log "a tela de login não respondeu"; return 1; }
  compose ps --format '{{.Name}} {{.Status}}' || return 1
}

# Só depois de publicar com sucesso: apaga imagens sem etiqueta e cache de build com mais de 7 dias.
# `finah-dev:local` e `finah-dev:previous` têm etiqueta e ficam. Nunca `-a` nem `--volumes`.
# Saída descartada (o log do Actions é público); falha ou demora só avisa, sem voltar a versão.
limpar_docker() {
  timeout 300 docker image prune -f >/dev/null 2>&1 || log "aviso: a limpeza de imagens não terminou"
  timeout 300 docker builder prune -f --filter until=168h >/dev/null 2>&1 ||
    log "aviso: a limpeza do cache de build não terminou"
}

if deploy; then
  log "ok: $sha no ar"
  limpar_docker
else
  rollback
  exit 1
fi
