# Antes de colar: export ARQ='<nome do arquivo .dump da ordem do CEO>'
set -u
export LC_ALL=C
APP=/opt/finah
ARQ="${ARQ:-}"
cd "$APP" || { echo "PAROU: não achei $APP"; exit 1; }
echo "Volta do dado, bloco 1 (restaura numa cópia separada; o banco em uso NÃO muda): $(date '+%d/%m/%Y %H:%M:%S')"

docker compose run --rm --no-deps -T --entrypoint sh backup -s -- "$ARQ" <<'EOS'
set -eu
umask 077
fail() { echo "NÃO OK  $*"; exit 1; }
arq="${1:-}"
case "$arq" in */* | *..* | *' '*) fail "nome de arquivo inválido" ;; finah-*.dump) ;; *) fail "o nome precisa ser finah-AAAA....dump, igual ao da ordem" ;; esac
f="/backups/daily/$arq"
retrato="${f%.dump}.retrato"
[ -f "$f" ] || fail "dump não encontrado em /backups/daily"
[ -f "$retrato" ] || fail "dump sem retrato: não dá para conferir"
data="$(sed -n 's/^data //p' "$retrato")"
[ -n "$data" ] && grep -q '^tabela ' "$retrato" || fail "retrato incompleto"
db="$PGDATABASE"
novo="${db}_volta"
[ "$(psql -X -tAq -d postgres -c "select count(*) from pg_database where datname = '$novo'")" = 0 ] ||
  fail "já existe o banco $novo; não mexi nele (decida com o CEO)"
# Espaço: o dobro do banco em uso + 1 GB de folga (a mesma conta do ensaio mensal).
bytes="$(psql -X -tAq -d postgres -c "select pg_database_size('$db')")"
case "$bytes" in '' | *[!0-9]*) fail "não consegui medir o banco em uso" ;; esac
need=$((bytes / 524288 + 1024))
free=$(($(df -Pk /backups | awk 'NR == 2 { print $4 }') / 1024))
[ "$free" -ge "$need" ] || fail "sem espaço: livre ${free} MB, preciso de ${need} MB"
echo "OK      cópia escolhida e espaço conferidos"

case "$novo" in finah_ensaio | finah_restore | hh_*) fail "nome $novo proibido" ;; esac
psql -X -q -d postgres -c "create database \"$novo\"" >/dev/null 2>&1 || fail "não consegui criar $novo"
# Nasce fechado: ninguém além do superusuário conecta antes de receber dados (o roles.mjs dá o acesso certo depois).
psql -X -q -d postgres -c "revoke connect on database \"$novo\" from public" >/dev/null 2>&1 || fail "não consegui fechar o acesso a $novo"
# panic: nem o servidor registra o erro da restauração (a mensagem pode citar um valor de linha).
if ! PGOPTIONS='-c log_min_messages=panic -c log_min_error_statement=panic' \
  pg_restore --no-owner --no-privileges --exit-on-error --dbname="$novo" "$f" >/dev/null 2>&1; then
  # A cópia incompleta é só desta tentativa; o banco em uso nunca é tocado aqui.
  psql -X -q -d postgres -c "drop database if exists \"$novo\"" >/dev/null 2>&1 || true
  fail "o arquivo não restaurou (apaguei só a cópia incompleta $novo)"
fi
echo "OK      restaurado em $novo"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
{
  echo "data $data"
  psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$data" -d "$novo" -f /usr/local/bin/retrato.sql
} >"$WORK/restaurado" 2>/dev/null || fail "não consegui ler $novo"
# Igual ao ensaio mensal: só tabela, contagem e passou/falhou. Saldos: só quantos conferem.
awk '
  { k = $1 " " $2; if (!(k in seen)) { seen[k] = 1; keys[++n] = k } }
  NR == FNR { a[k] = $3; next }
  { b[k] = $3 }
  END {
    for (i = 1; i <= n; i++) {
      k = keys[i]; split(k, p, " ")
      ok = (k in a) && (k in b) && a[k] == b[k]
      if (!ok) bad = 1
      if (p[1] == "tabela") {
        if (!(k in b)) print "[volta] " p[2] ": retrato " a[k] " linhas, tabela ausente, falhou"
        else if (!(k in a)) print "[volta] " p[2] ": " b[k] " linhas, fora do retrato, falhou"
        else if (ok) print "[volta] " p[2] ": " b[k] " linhas, passou"
        else print "[volta] " p[2] ": retrato " a[k] " linhas, restaurado " b[k] ", falhou"
      } else if (p[1] != "data") { saldos++; if (!ok) diferentes++ }
    }
    print "[volta] saldos: " saldos + 0 " conferidos, " (diferentes ? diferentes " diferentes, falhou" : "passou")
    exit bad
  }
' "$retrato" "$WORK/restaurado" || fail "contagens ou saldos da cópia não batem com o retrato; NÃO troque o banco"
echo "OK      $novo bate com o retrato do mesmo instante da cópia"
# Estatísticas do planejador: banco recém-restaurado nasce sem elas; sem isso as primeiras telas ficam lentas.
psql -X -q -d "$novo" -c "analyze" >/dev/null 2>&1 && echo "OK      estatísticas atualizadas" || echo "AVISO   analyze não rodou (o autovacuum faz depois)"
echo "PRONTO  $novo está conferido. O banco em uso não mudou."
EOS
code=$?
[ "$code" = 0 ] && echo "Bloco 1: OK. Pode ir ao bloco 2 só com a ordem escrita do CEO." || echo "Bloco 1: NÃO OK (saída $code). Nada mudou no banco em uso. Mande só este texto ao DevOps."
