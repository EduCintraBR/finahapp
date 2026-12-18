#!/bin/sh
# Ensaio mensal de restauração: abre o backup local mais recente num banco temporário, compara as contagens e os
# saldos com o retrato do momento do backup (.retrato, ao lado do dump) e apaga o banco, passe ou falhe.
#   ensaio.sh [arquivo.dump]
# Nunca conecta no banco em uso. Log só com tabela, contagem e passou/falhou: a saída de erro do pg_restore e do psql
# é descartada, porque pode trazer linha de dados. No volume de status vão só o resultado e o horário.
set -eu
umask 077
. "$(dirname "$0")/banco-novo.sh"

STATUS_FILE="${DRILL_STATUS_FILE:-/ops-status/backup/restore-drill.json}"
TMPDB=finah_ensaio
WORK=""

say() { echo "[ensaio] $*"; }
fail() { say "$*"; exit 1; }

nome_de_banco_valido "$TMPDB" || fail "nome de banco temporário inválido"
[ "$TMPDB" != "${PGDATABASE:-}" ] || fail "o banco em uso não pode se chamar $TMPDB"
# Um por vez (o backup.sh usa a mesma trava antes de apagar sobra de ensaio).
exec 9>/tmp/ensaio.lock
flock -n 9 || fail "já existe um ensaio em andamento"

drop_db() {
  PGOPTIONS='-c client_min_messages=warning' \
    psql -X -q -d postgres -c "drop database if exists \"$TMPDB\" with (force)" >/dev/null 2>&1
}

write_status() { # write_status <ok|error>
  status_dir="$(dirname "$STATUS_FILE")"
  mkdir -p "$status_dir" &&
    tmp="$(mktemp "$status_dir/.restore-drill.XXXXXX")" &&
    printf '{"status":"%s","timestamp":%s}\n' "$1" "$(date +%s)" > "$tmp" &&
    chmod 644 "$tmp" &&
    mv -f "$tmp" "$STATUS_FILE"
}

finish() {
  code=$?
  drop_db || { say "ERRO: não consegui apagar o banco temporário"; code=1; }
  [ -z "$WORK" ] || rm -rf "$WORK"
  result=ok
  [ "$code" -eq 0 ] || result=error
  write_status "$result" || { say "ERRO: não consegui gravar o status"; code=1; }
  if [ "$code" -eq 0 ]; then say "$(date -Iseconds) PASSOU"; else say "$(date -Iseconds) FALHOU"; fi
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM

file="${1:-$(ls -1t /backups/daily/finah-*.dump 2>/dev/null | head -n 1)}"
[ -n "$file" ] && [ -f "$file" ] || fail "nenhum backup local encontrado"
say "$(date -Iseconds) abrindo $file"
retrato="${file%.dump}.retrato"
[ -f "$retrato" ] || fail "backup sem retrato: gere um novo com backup.sh"
data="$(sed -n 's/^data //p' "$retrato")"
[ -n "$data" ] && grep -q '^tabela ' "$retrato" || fail "retrato incompleto"

# Espaço: o banco temporário fica no mesmo disco da VPS que /backups. Pede 2x o banco em uso (dados + índices) + folga.
db_bytes="$(psql -X -tAq -d postgres -c "select pg_database_size('$PGDATABASE')" 2>/dev/null)" ||
  fail "não consegui medir o banco"
need_mb=$((db_bytes / 524288 + ${DRILL_RESERVE_MB:-1024}))
free_mb=$(($(df -Pk /backups | awk 'NR == 2 { print $4 }') / 1024))
[ "$free_mb" -ge "$need_mb" ] || fail "sem espaço em disco: livre ${free_mb} MB, preciso de ${need_mb} MB"

drop_db || fail "não consegui apagar a sobra de um ensaio anterior"
criar_banco_fechado "$TMPDB" >/dev/null 2>&1 || fail "não consegui criar o banco temporário"
# panic: o servidor também não registra o erro desta restauração (a mensagem pode citar um valor da linha).
PGOPTIONS='-c log_min_messages=panic -c log_min_error_statement=panic' \
  pg_restore --no-owner --no-privileges --exit-on-error --dbname="$TMPDB" "$file" >/dev/null 2>&1 ||
  fail "o arquivo não restaurou"
banco_fechado "$TMPDB" 2>/dev/null || fail "o banco temporário ficou aberto para PUBLIC"

WORK="$(mktemp -d)"
{
  echo "data $data"
  psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$data" -d "$TMPDB" -f "$(dirname "$0")/retrato.sql"
} > "$WORK/restaurado" 2>/dev/null || fail "não consegui ler o banco restaurado"

# Tabelas: nome e contagem. Saldos: só quantos conferem (nenhum valor nem identificador vai para o log).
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
        if (!(k in b)) print "[ensaio] " p[2] ": retrato " a[k] " linhas, tabela ausente, falhou"
        else if (!(k in a)) print "[ensaio] " p[2] ": " b[k] " linhas, fora do retrato, falhou"
        else if (ok) print "[ensaio] " p[2] ": " b[k] " linhas, passou"
        else print "[ensaio] " p[2] ": retrato " a[k] " linhas, restaurado " b[k] ", falhou"
      } else if (p[1] != "data") { saldos++; if (!ok) diferentes++ }
    }
    print "[ensaio] saldos: " saldos + 0 " conferidos, " (diferentes ? diferentes " diferentes, falhou" : "passou")
    exit bad
  }
' "$retrato" "$WORK/restaurado"
