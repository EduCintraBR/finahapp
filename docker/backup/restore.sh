#!/bin/sh
# Restaura um dump num banco NOVO e compara a contagem de linhas com o banco atual.
# Nunca sobrescreve nenhum banco em uso (Família ou central).
#
#   docker compose exec backup restore.sh latest                                     # último diário da Família principal → finah_restore
#   docker compose exec backup restore.sh latest:finah_central finah_central_restore # último diário do central
#   docker compose exec backup restore.sh /backups/daily/X.dump meu_teste [origem]
#   docker compose exec -e AGE_IDENTITY=/backups/chave.txt backup restore.sh /backups/X.dump.age [destino] [origem]
#
# Para promover o restore a banco principal, veja "Restaurar" no docs/GUIA.md.
set -eu
umask 077

src="${1:?uso: restore.sh <arquivo.dump|latest|latest:banco> [banco_destino] [banco_origem]}"
target="${2:-finah_restore}"
origem="${3:-}"
. "$(dirname "$0")/banco-novo.sh"

nome_de_banco_valido "$target" || { echo "[restore] nome de banco inválido: use letras minúsculas, números e _ (até 63)"; exit 1; }
if banco_reservado "$target"; then
  echo "[restore] o destino não pode ser um banco do próprio Postgres"
  exit 1
fi
[ "$target" != "${PGDATABASE:-}" ] || { echo "[restore] o destino não pode ser o banco em uso ($PGDATABASE)"; exit 1; }
[ "$target" != "$CENTRAL_DB" ] || { echo "[restore] o destino não pode ser o banco central ($CENTRAL_DB)"; exit 1; }

if [ -n "$origem" ]; then
  nome_de_banco_valido "$origem" && ! banco_reservado "$origem" || {
    echo "[restore] banco de origem inválido: $origem"
    exit 1
  }
fi

case "$src" in
  latest)
    [ -n "$origem" ] || origem="${PGDATABASE:-finah}"
    src="$(ls -1t /backups/daily/"$origem"-*.dump 2>/dev/null | head -n 1)"
    [ -n "$src" ] || { echo "[restore] nenhum backup em /backups/daily para $origem"; exit 1; }
    ;;
  latest:*)
    db_src="${src#latest:}"
    nome_de_banco_valido "$db_src" && ! banco_reservado "$db_src" || {
      echo "[restore] nome de banco inválido em latest:<banco>: $db_src"
      exit 1
    }
    [ -n "$origem" ] || origem="$db_src"
    src="$(ls -1t /backups/daily/"$db_src"-*.dump 2>/dev/null | head -n 1)"
    [ -n "$src" ] || { echo "[restore] nenhum backup em /backups/daily para $db_src"; exit 1; }
    ;;
esac

[ -f "$src" ] || { echo "[restore] arquivo não encontrado: $src"; exit 1; }

bancos_ativos="$(listar_bancos todos)" || { echo "[restore] não consegui listar os bancos em uso"; exit 1; }
case " $(printf '%s' "$bancos_ativos" | tr '\n' ' ') " in
  *" $target "*) echo "[restore] o destino não pode ser um banco em uso ($target)"; exit 1 ;;
esac

if [ -z "$origem" ]; then
  base="$(basename "$src")"
  candidato="$(printf '%s\n' "$base" | sed -n 's/^\([a-z_][a-z0-9_]*\)-[0-9]\{8\}-[0-9]\{6\}\.dump\(\.age\)\{0,1\}$/\1/p')"
  if [ -n "$candidato" ] && nome_de_banco_valido "$candidato" && ! banco_reservado "$candidato"; then
    case " $(printf '%s' "$bancos_ativos" | tr '\n' ' ') " in
      *" $candidato "*) origem="$candidato" ;;
    esac
  fi
  [ -n "$origem" ] || origem="${PGDATABASE:-finah}"
fi

case "$src" in
  *.age)
    [ -n "${AGE_IDENTITY:-}" ] && [ -f "$AGE_IDENTITY" ] || { echo "[restore] backup cifrado: informe AGE_IDENTITY=<arquivo da chave privada>"; exit 1; }
    plain="/tmp/restore-$$.dump"
    trap 'rm -f "$plain"' EXIT
    trap 'exit 130' INT TERM
    age --decrypt --identity "$AGE_IDENTITY" --output "$plain" "$src"
    src="$plain"
    ;;
esac

echo "[restore] $src → banco limpo \"$target\" (comparado com \"$origem\")"
psql -v ON_ERROR_STOP=1 -d postgres -qc "drop database if exists \"$target\""
criar_banco_fechado "$target"
pg_restore --no-owner --no-privileges --exit-on-error -d "$target" "$src"
if ! banco_fechado "$target"; then
  psql -v ON_ERROR_STOP=1 -d postgres -qc "drop database if exists \"$target\" with (force)"
  echo "[restore] falhou: o banco \"$target\" ficou aberto para PUBLIC e foi apagado"
  exit 1
fi

LIST_TABLES_SQL="select c.relname from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and c.relpersistence <> 't' and n.nspname = 'public' order by c.relname"
t_origem="$(psql -X -tAq -v ON_ERROR_STOP=1 -d "$origem" -c "$LIST_TABLES_SQL")" || { echo "[restore] não consegui listar tabelas de $origem"; exit 1; }
t_target="$(psql -X -tAq -v ON_ERROR_STOP=1 -d "$target" -c "$LIST_TABLES_SQL")" || { echo "[restore] não consegui listar tabelas de $target"; exit 1; }
TABLES="$(printf '%s\n%s\n' "$t_origem" "$t_target" | sed '/^$/d' | LC_ALL=C sort -u)"
[ -n "$TABLES" ] || { echo "[restore] nenhuma tabela encontrada em public para comparar"; exit 1; }

status=0
printf '%-22s %10s %10s\n' tabela atual restaurado
_old_ifs="$IFS"
IFS='
'
set -f
for t in $TABLES; do
  set +f
  IFS="$_old_ifs"
  nome_de_banco_valido "$t" || { echo "[restore] nome de tabela inválido: $t"; exit 1; }
  a="$(psql -X -tAq -d "$origem" -c "select count(*) from public.\"$t\"" 2>/dev/null || echo "-")"
  b="$(psql -X -tAq -d "$target" -c "select count(*) from public.\"$t\"" 2>/dev/null || echo "-")"
  mark=""; [ "$a" = "$b" ] || { mark="  ← difere (normal se houve lançamentos depois do backup)"; status=2; }
  printf '%-22s %10s %10s%s\n' "$t" "$a" "$b" "$mark"
  IFS='
'
  set -f
done
set +f
IFS="$_old_ifs"

echo "[restore] ok: banco \"$target\" criado a partir de $(basename "$src")"
exit $status
