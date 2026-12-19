# SÓ com ordem escrita do CEO, depois da volta conferida e de decidido o destino do banco guardado.
# Antes de colar: export APAGAR='<nome exato do banco guardado, ordem do CEO>'
set -u
export LC_ALL=C
APP=/opt/finah
para() { echo "PAROU: $*"; exit 1; }
cd "$APP" || para "não achei $APP"
dc() { timeout 120 docker compose "$@" </dev/null 2>/dev/null; }
psql_db() { dc exec -T db sh -c 'psql -X -q -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "$2"' sh "$@"; }
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco ilegível" ;; esac
APAGAR="${APAGAR:-}"
[[ "$APAGAR" =~ ^${DB}_(volta|antes_volta_[0-9]{12}|falhou_[0-9]{12})$ ]] || para "só apago ${DB}_volta, ${DB}_antes_volta_* ou ${DB}_falhou_*"
[ "$(psql_db postgres "select count(*) from pg_database where datname = '$APAGAR'")" = 1 ] || para "não achei $APAGAR"
[ "$(psql_db postgres "select count(*) from pg_stat_activity where backend_type = 'client backend' and datname = '$APAGAR'")" = 0 ] || para "há conexões em $APAGAR"
tam="$(psql_db postgres "select pg_size_pretty(pg_database_size('$APAGAR'))")"
echo "Apagando $APAGAR ($tam), por ordem escrita do CEO: $(date '+%d/%m/%Y %H:%M:%S')"
psql_db postgres "drop database \"$APAGAR\"" >/dev/null && echo "OK      apagado" || echo "NÃO OK  não consegui apagar"
