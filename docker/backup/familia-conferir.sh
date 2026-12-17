#!/bin/sh
# Confere se as pessoas do banco de uma Família são as mesmas que têm vínculo ativo no central. Só lê.
# Sai com erro se houver diferença e mostra só ids e contagens.
#
#   docker compose exec backup familia-conferir.sh <household_id>
set -eu
BIN_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$BIN_DIR/banco-novo.sh"
. "$BIN_DIR/restauracao.sh"
. "$BIN_DIR/familia.sh"

say() { echo "[conferir] $*"; }
fail() { say "$*"; exit 1; }

[ $# -eq 1 ] && uuid_valido "$1" || fail "uso: familia-conferir.sh <household_id>"
carregar_familia "$1" || fail "não achei esta Família no central ou não consegui ler"
code=0
ler_pessoas psql_admin "$fam_banco" || code=$?
case "$code" in
  0) ;;
  2) fail "falhou: public.users não é uma tabela comum" ;;
  *) fail "falhou: não consegui ler o banco da Família" ;;
esac
cruzar_pessoas "$1" || fail "falhou: não consegui ler o banco central"
relatar_pessoas || fail "falhou: as pessoas do banco e do central são diferentes"
[ "$(quantos ativo)" != 0 ] || fail "falhou: a Família não tem nenhum vínculo ativo no central"
say "ok: as pessoas do banco são as mesmas do central"
