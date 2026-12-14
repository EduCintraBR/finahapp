#!/bin/sh
# Ensaio mensal de restauração: abre o backup local mais recente de cada banco (central e cada Família) num banco
# temporário, compara as contagens (e os saldos, nas Famílias) com o retrato do momento do backup (.retrato, ao lado
# do dump) e apaga o banco temporário, passe ou falhe.
#   ensaio.sh                 # ensaia o central e todas as Famílias
#   ensaio.sh <arquivo.dump>  # ensaia um arquivo específico
# Nunca conecta no banco em uso para ler dados. Log só com banco, tabela, contagem e passou/falhou: a saída de erro
# do pg_restore e do psql é descartada, porque pode trazer linha de dados. No volume de status vão só o resultado e o horário.
set -eu
umask 077
BIN_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$BIN_DIR/banco-novo.sh"

STATUS_FILE="${DRILL_STATUS_FILE:-/ops-status/backup/restore-drill.json}"
TMPDB=finah_ensaio
WORK=""
CAN_DROP=0

say() { echo "[ensaio] $*"; }
fail() { say "$*"; exit 1; }

nome_de_banco_valido "$TMPDB" || fail "nome de banco temporário inválido"
[ "$TMPDB" != "${PGDATABASE:-finah}" ] || fail "o banco em uso não pode se chamar $TMPDB"
[ "$TMPDB" != "$CENTRAL_DB" ] || fail "o banco central não pode se chamar $TMPDB"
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
  if [ "$CAN_DROP" = 1 ]; then
    drop_db || { say "ERRO: não consegui apagar o banco temporário"; code=1; }
  fi
  [ -z "$WORK" ] || rm -rf "$WORK"
  result=ok
  [ "$code" -eq 0 ] || result=error
  write_status "$result" || { say "ERRO: não consegui gravar o status"; code=1; }
  if [ "$code" -eq 0 ]; then say "$(date -Iseconds) PASSOU"; else say "$(date -Iseconds) FALHOU"; fi
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM

check_space() { # check_space <lista de bancos separados por espaço/quebra>
  max_bytes=0
  for _db in $1; do
    db_bytes="$(psql -X -tAq -d postgres -c "select pg_database_size('$_db')" 2>/dev/null)" ||
      fail "não consegui medir o banco $_db"
    case "$db_bytes" in '' | *[!0-9]*) fail "tamanho inválido ao medir o banco $_db" ;; esac
    [ "$db_bytes" -gt "$max_bytes" ] && max_bytes="$db_bytes"
  done
  # Espaço: o banco temporário fica no mesmo disco da VPS que /backups. Pede 2x o maior banco (dados + índices) + folga.
  need_mb=$((max_bytes / 524288 + ${DRILL_RESERVE_MB:-1024}))
  free_mb=$(($(df -Pk /backups | awk 'NR == 2 { print $4 }') / 1024))
  [ "$free_mb" -ge "$need_mb" ] || fail "sem espaço em disco: livre ${free_mb} MB, preciso de ${need_mb} MB"
}

ensaiar_arquivo() { # ensaiar_arquivo <rotulo> <arquivo.dump>
  label="$1"
  file="$2"
  [ -n "$file" ] && [ -f "$file" ] || fail "nenhum backup local encontrado ($label)"
  say "$(date -Iseconds) abrindo $file ($label)"
  retrato="${file%.dump}.retrato"
  [ -f "$retrato" ] || fail "backup sem retrato ($label): gere um novo com backup.sh"
  data="$(sed -n 's/^data //p' "$retrato" | head -n 1)"
  [ -n "$data" ] && grep -q '^tabela ' "$retrato" || fail "retrato incompleto ($label)"
  tipo="$(sed -n 's/^tipo //p' "$retrato" | head -n 1)"
  [ -n "$tipo" ] || tipo=familia
  case "$tipo" in
    central) sql_file="$BIN_DIR/retrato-tabelas.sql" ;;
    familia) sql_file="$BIN_DIR/retrato.sql" ;;
    *) fail "tipo de retrato inválido ($label)" ;;
  esac

  drop_db || fail "não consegui apagar a sobra de um ensaio anterior ($label)"
  criar_banco_fechado "$TMPDB" >/dev/null 2>&1 || fail "não consegui criar o banco temporário ($label)"
  # panic: o servidor também não registra o erro desta restauração (a mensagem pode citar um valor da linha).
  PGOPTIONS='-c log_min_messages=panic -c log_min_error_statement=panic' \
    pg_restore --no-owner --no-privileges --exit-on-error --dbname="$TMPDB" "$file" >/dev/null 2>&1 ||
    fail "o arquivo não restaurou ($label)"
  banco_fechado "$TMPDB" 2>/dev/null || fail "o banco temporário ficou aberto para PUBLIC ou finah_admin ($label)"

  WORK="$(mktemp -d)"
  {
    echo "data $data"
    echo "tipo $tipo"
    psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$data" -d "$TMPDB" -f "$sql_file"
  } > "$WORK/restaurado" 2>/dev/null || fail "não consegui ler o banco restaurado ($label)"

  # Tabelas: nome e contagem. Saldos (só nas Famílias): só quantos conferem (nenhum valor nem identificador vai para o log).
  awk -v label="$label" -v tipo="$tipo" '
    { k = $1 " " $2; if (!(k in seen)) { seen[k] = 1; keys[++n] = k } }
    NR == FNR { a[k] = $3; next }
    { b[k] = $3 }
    END {
      for (i = 1; i <= n; i++) {
        k = keys[i]; split(k, p, " ")
        if (p[1] == "data" || p[1] == "tipo") continue
        ok = (k in a) && (k in b) && a[k] == b[k]
        if (!ok) bad = 1
        if (p[1] == "tabela") {
          tabelas++
          if (!ok) tabelas_dif++
          if (!(k in b)) print "[ensaio] " label " " p[2] ": retrato " a[k] " linhas, tabela ausente, falhou"
          else if (!(k in a)) print "[ensaio] " label " " p[2] ": " b[k] " linhas, fora do retrato, falhou"
          else if (ok) print "[ensaio] " label " " p[2] ": " b[k] " linhas, passou"
          else print "[ensaio] " label " " p[2] ": retrato " a[k] " linhas, restaurado " b[k] ", falhou"
        } else { saldos++; if (!ok) diferentes++ }
      }
      if (tipo == "familia") {
        print "[ensaio] " label " saldos: " saldos + 0 " conferidos, " (diferentes ? diferentes " diferentes, falhou" : "passou")
      } else {
        print "[ensaio] " label " tabelas: " tabelas + 0 " conferidas, " (tabelas_dif ? tabelas_dif " diferentes, falhou" : "passou")
      }
      exit bad
    }
  ' "$retrato" "$WORK/restaurado"

  rm -rf "$WORK"
  WORK=""
  drop_db || fail "não consegui apagar o banco temporário ($label)"
}

alvos="$(listar_alvos 2>/dev/null)" || fail "não consegui listar os bancos"
[ -n "$alvos" ] || fail "nenhum banco listado"
bancos_protegidos="$(listar_bancos todos 2>/dev/null)" || fail "não consegui listar os bancos protegidos"
case " $(printf '%s' "$bancos_protegidos" | tr '\n' ' ') " in
  *" $TMPDB "*) fail "nenhum banco listado pode se chamar $TMPDB" ;;
esac
CAN_DROP=1

bancos_espaco="$(printf '%s\n' "$alvos" | awk '{print $2}')"
check_space "$bancos_espaco"

ensaiar_alvo() { # ensaiar_alvo <tipo> <db> <subpasta>
  _db="$2"
  _sub="$3"
  _daily="$(alvo_caminho /backups "$_sub")/daily"
  dump="$(ls -1t "$_daily"/"$_db"-*.dump 2>/dev/null | head -n 1)"
  ensaiar_arquivo "$_db" "$dump"
}

if [ $# -ge 1 ]; then
  ensaiar_arquivo "$(basename "$1")" "$1"
else
  _old_ifs="$IFS"
  IFS='
'
  set -f
  for linha in $alvos; do
    set +f
    IFS="$_old_ifs"
    [ -n "$linha" ] || {
      IFS='
'
      set -f
      continue
    }
    _l_tipo="${linha%% *}"
    _l_resto="${linha#* }"
    _l_db="${_l_resto%% *}"
    _l_sub="${_l_resto#* }"
    ensaiar_alvo "$_l_tipo" "$_l_db" "$_l_sub"
    IFS='
'
    set -f
  done
  set +f
  IFS="$_old_ifs"
fi
