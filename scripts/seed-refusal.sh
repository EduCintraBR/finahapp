#!/usr/bin/env bash
# Conferência da recusa do seed em NODE_ENV=production, usada pelo scripts/compose-smoke.sh (EDU-122).
# Fica num arquivo próprio para ter teste (scripts/seed-refusal.test.ts) sem precisar de Docker.
#
# Uso: source scripts/seed-refusal.sh; motivo="$(seed_refusal_check <código-de-saída> <stderr>)" || fail "$motivo"
# Passa só quando o seed saiu com 1, com a mensagem da guarda e sem ter tentado conectar no banco. Qualquer outra
# falha (imagem quebrada, erro de conexão, saída 0) não conta como recusa.
SEED_REFUSAL_MSG='O seed só roda com NODE_ENV=development ou NODE_ENV=test (recebido: NODE_ENV="production")'

seed_refusal_check() {
  local rc="$1" err="$2"
  if [ "$rc" != 1 ]; then
    echo "seed com NODE_ENV=production deveria sair com 1 (saiu com $rc)"
    return 1
  fi
  case "$err" in
    *"$SEED_REFUSAL_MSG"*) ;;
    *) echo "seed com NODE_ENV=production falhou sem a mensagem de recusa da guarda"; return 1 ;;
  esac
  case "$err" in
    *'[seed] falhou'*) echo "seed com NODE_ENV=production tentou conectar antes de recusar"; return 1 ;;
  esac
  return 0
}
