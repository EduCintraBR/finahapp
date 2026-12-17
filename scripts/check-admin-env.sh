#!/usr/bin/env bash
# Confere o .env antes de ligar o perfil `admin` do Compose (EDU-97). O painel não recebe os segredos do app, então não
# tem como saber se alguém repetiu um deles: quem compara é este script, fora do contêiner.
# Uso: bash scripts/check-admin-env.sh [arquivo .env]
# Diz só o nome da variável e o que está errado, nunca o valor.
set -euo pipefail

ENV_FILE="${1:-.env}"
[ -f "$ENV_FILE" ] || { echo "✗ arquivo $ENV_FILE não encontrado" >&2; exit 1; }

# Lê uma variável do .env sem executá-lo (o mesmo envget do compose-smoke.sh).
envget() { { grep -E "^$1=" "$ENV_FILE" || true; } | tail -n 1 | cut -d= -f2- | sed -E "s/^(['\"])(.*)\1$/\2/"; }

errors=0
bad() { printf '✗ %s\n' "$*" >&2; errors=1; }

secret="$(envget ADMIN_AUTH_SECRET)"
password="$(envget FINAH_ADMIN_DB_PASSWORD)"

[ -n "$(envget ADMIN_HOST)" ] || bad "ADMIN_HOST não definida"
[ "$(printf '%s' "$secret" | wc -c)" -ge 32 ] || bad "ADMIN_AUTH_SECRET precisa de pelo menos 32 bytes"
grep -Eq '^[A-Za-z0-9]{32,}$' <<<"$password" \
  || bad "FINAH_ADMIN_DB_PASSWORD precisa de 32 caracteres ou mais, só letras e números"

# Um segredo vazado não pode abrir outra porta: nenhum dos dois repete um do app, nem o do outro.
for other in AUTH_SECRET POSTGRES_PASSWORD FINAH_APP_DB_PASSWORD FINAH_PROVISIONER_DB_PASSWORD; do
  value="$(envget "$other")"
  [ -n "$value" ] || continue
  [ "$secret" != "$value" ] || bad "ADMIN_AUTH_SECRET igual a $other"
  [ "$password" != "$value" ] || bad "FINAH_ADMIN_DB_PASSWORD igual a $other"
done
[ -z "$secret" ] || [ "$secret" != "$password" ] || bad "ADMIN_AUTH_SECRET igual a FINAH_ADMIN_DB_PASSWORD"

[ "$errors" = 0 ] || exit 1
echo "✓ variáveis do painel conferidas"
