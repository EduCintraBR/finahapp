#!/usr/bin/env bash
# Publica sem trocar app e worker antes de o banco estar atualizado (EDU-151).
# Um `docker compose up` sozinho recria os serviços e só depois espera o `migrate`; aqui o migrate roda antes,
# com a versão anterior no ar. Usado pelo deploy.yml (por SSH, com `bash -s`) e pelo ensaio da fase 0.
#
# Uso (na pasta do projeto): STATE_DIR=<pasta de estado do deploy> publicar.sh [--no-build]
# Ordem: build → db no ar (sem recriar) → migrate → só com sucesso, marca `troca-iniciada` e troca os serviços.
# A marca diz ao deploy-guard.sh se a volta precisa subir os serviços de novo ou se nada chegou a ser trocado.
# Saída: 0 publicado · diferente de 0 parou; se foi antes da marca, app e worker não foram tocados.
#
# Só o ensaio define GUARD_ENSAIO e GUARD_PROJECT: projeto próprio, sem build e longe das pastas da produção.
#
# O log do Actions é público: a saída do migrate não vai para a tela, fica em MIGRATE_LOG (só no servidor).
# Todo comando docker leva </dev/null: com `bash -s` o próprio script chega pela entrada padrão.
set -eu
umask 077

die() {
  echo "publicar: $*"
  exit 1
}

build=1
case "${1:-}" in
  '') ;;
  --no-build) build=0 ;;
  *) die "opção desconhecida" ;;
esac

[ -n "${STATE_DIR:-}" ] && [ -d "$STATE_DIR" ] && [ -w "$STATE_DIR" ] ||
  die "STATE_DIR ausente ou sem escrita: a volta não saberia se os serviços foram trocados. Nada foi alterado."

# Modo ensaio: tudo conferido antes do primeiro comando docker.
project=()
if [ -n "${GUARD_ENSAIO:-}${GUARD_PROJECT:-}" ]; then
  [[ "${GUARD_PROJECT:-}" =~ ^[a-z0-9][a-z0-9_-]*$ ]] && [[ "$GUARD_PROJECT" == *ensaio* ]] ||
    die "ensaio recusado: GUARD_PROJECT ausente ou sem 'ensaio' no nome."
  [ "$build" = 0 ] || die "ensaio recusado: só com --no-build."
  for dir in "$PWD" "$STATE_DIR"; do
    # sem realpath a conferência falha fechada
    dir="$(realpath -m -- "$dir")" && [ -n "$dir" ] || die "ensaio recusado: pasta da produção ou da dev."
    case "$dir/" in
      /opt/finah/* | /opt/finah-dev/* | /var/lib/finah-deploy/*) die "ensaio recusado: pasta da produção ou da dev." ;;
    esac
  done
  project=(-p "$GUARD_PROJECT")
fi
dc() { docker compose ${project[@]+"${project[@]}"} "$@" </dev/null; }

[ "$build" = 0 ] || dc build
dc up -d --no-build --no-recreate --no-deps --wait --wait-timeout 180 db

log="${MIGRATE_LOG:-${HOME:-/tmp}/finah-migrate.log}"
: >"$log"
chmod 600 "$log"
code=0
dc run --rm --no-deps -T migrate >"$log" 2>&1 || code=$?
echo "publicar: migrate exit=$code"
if [ "$code" != 0 ]; then
  echo "publicar: banco não atualizado; app e worker não foram trocados. Saída do migrate no servidor: $log"
  exit "$code"
fi

# Lista explícita e --no-deps: o `up` não roda o migrate de novo. `config --services` já respeita o perfil (Caddy).
list="$(dc config --services)"
services=()
app=0
worker=0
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
[ "$app$worker" = 11 ] || die "lista de serviços sem app e worker: nada foi trocado."

date -u +%Y-%m-%dT%H:%M:%SZ >"$STATE_DIR/troca-iniciada"
dc up -d --no-build --no-deps --remove-orphans "${services[@]}"
