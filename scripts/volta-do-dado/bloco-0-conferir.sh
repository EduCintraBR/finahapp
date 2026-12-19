set -u
export LC_ALL=C
APP=/opt/finah
E=/var/lib/finah-deploy

bons=0
ruins=0
bom() { bons=$((bons + 1)); echo "OK      $*"; }
ruim() { ruins=$((ruins + 1)); echo "NÃO OK  $*"; }
titulo() { echo; echo "== $* =="; }
para() { echo "PAROU: $*"; exit 1; }

cd "$APP" || para "não achei $APP"
dc() { timeout 60 docker compose "$@" </dev/null 2>/dev/null; }
# psql_db <banco> <sql>: roda no contêiner do banco, como dono do Postgres; devolve só o que o SQL pedir.
psql_db() { dc exec -T db sh -c 'psql -X -q -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "$2"' sh "$@"; }

echo "Volta do dado, bloco 0 (só leitura): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"

titulo "1. Hora"
h="$(TZ=America/Sao_Paulo date +%H%M)"
if [ "$h" -ge 2230 ] || [ "$h" -le 30 ] || { [ "$h" -ge 0115 ] && [ "$h" -le 0330 ]; }; then ruim "agora é $h (Brasília): janela da geração diária (00h05) ou da cópia das 03h, espere"; else bom "fora das janelas de 00h05 e 03h (22h30 a 00h30 e 01h15 a 03h30) ($h)"; fi

titulo "2. Estado do deploy"
for f in publicacao-pendente rollback-travado; do
  if [ -e "$E/$f" ] || [ -L "$E/$f" ]; then ruim "$f EXISTE (restaurar com publicação pela metade mistura dois problemas; chame o DevOps)"; else bom "$f não existe"; fi
done

titulo "3. Banco em uso"
DB="$(dc exec -T backup sh -c 'printf %s "$PGDATABASE"')"
DB2="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in
  '' | *[!a-z0-9_]*) ruim "nome do banco ilegível pelo serviço backup" ;;
  *) bom "banco em uso (serviço backup): $DB" ;;
esac
[ -n "$DB" ] && [ "$DB" = "$DB2" ] && bom "serviço db concorda com o nome" || ruim "serviço db diz '$DB2': nomes diferentes, pare e chame o DevOps"

titulo "4. Serviços"
PS="$(dc ps -a --format '{{.Service}}|{{.State}}|{{.Health}}')"
for s in app db worker backup; do
  L="$(printf '%s\n' "$PS" | grep "^$s|" | head -n 1)"
  estado="$(printf '%s' "$L" | cut -d'|' -f2)"
  saude="$(printf '%s' "$L" | cut -d'|' -f3)"
  if [ "$estado" = running ] && { [ -z "$saude" ] || [ "$saude" = healthy ]; }; then bom "$s: no ar (${saude:-sem teste de saúde})"; else ruim "$s: ${estado:-não encontrado} ${saude}"; fi
done

titulo "5. Cópias locais (as 8 mais novas: nome, tamanho, hora, se tem retrato)"
dc exec -T backup sh -c 'cd /backups/daily && for f in $(ls -1t finah-*.dump | head -n 8); do printf "        %s  %s bytes  %s  retrato=%s\n" "$f" "$(stat -c %s "$f")" "$(date -r "$f" "+%d/%m %H:%M")" "$( [ -f "${f%.dump}.retrato" ] && echo sim || echo NAO )"; done' || ruim "não consegui listar /backups/daily"

titulo "6. Espaço (cabem dois bancos?)"
bytes="$(psql_db postgres "select pg_database_size('$DB')")"
livre="$(dc exec -T db sh -c 'df -Pk /var/lib/postgresql/data | tail -n 1 | tr -s " " | cut -d" " -f4')"
case "$bytes" in '' | *[!0-9]*) bytes="" ;; esac
case "$livre" in '' | *[!0-9]*) livre="" ;; esac
case "${bytes:+a}${livre:+b}" in
  ab)
    precisa=$((bytes / 524288 + 1024))
    livre_mb=$((livre / 1024))
    [ "$livre_mb" -ge "$precisa" ] && bom "disco: livre ${livre_mb} MB, preciso de ${precisa} MB" || ruim "disco: livre ${livre_mb} MB, preciso de ${precisa} MB"
    ;;
  *) ruim "não consegui medir o banco ou o disco" ;;
esac

titulo "7. Sobras de uma volta anterior (só nomes)"
sobras="$(psql_db postgres "select datname from pg_database where datname ~ '_(volta|antes_volta_[0-9]+|falhou_[0-9]+)\$' order by 1")"
if [ -z "$sobras" ]; then bom "nenhuma"; else
  echo "        $(printf '%s' "$sobras" | tr '\n' ' ')"
  case " $(printf '%s' "$sobras" | tr '\n' ' ') " in *" ${DB}_volta "*) ruim "já existe ${DB}_volta: o bloco 1 vai recusar (decida com o CEO o que fazer com ela)" ;; *) bom "nenhuma impede o bloco 1" ;; esac
fi

titulo "Resultado"
echo "$bons OK, $ruins NÃO OK"
[ "$ruins" = 0 ] && echo "TUDO OK para o bloco 1" || echo "HÁ NÃO OK: não siga; mande só este texto ao DevOps"
