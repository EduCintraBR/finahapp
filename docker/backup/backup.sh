#!/bin/sh
# Backup do Postgres (central e cada Família, em pastas separadas):
#   /backups/central/{daily,weekly}/
#   /backups/households/<household_id>/{daily,weekly}/
# (e no Drive sob /central/ e /households/<household_id>/, sempre cifrado com age).
# Backups legados do banco único em /backups/{daily,weekly}/ permanecem intactos.
# Retenção local por pasta de BACKUP_KEEP_DAILY diários e BACKUP_KEEP_WEEKLY semanais (somente após dump validado),
# e cópia off-site opcional via rclone copy (nunca sync/delete/purge).
# A cópia off-site é SEMPRE cifrada com age para a chave pública BACKUP_AGE_RECIPIENT: o Drive/B2 só vê
# arquivos .dump.age. A chave privada fica com o dono (fora da VPS). Sem a chave pública, ou com ela
# inválida, nada é enviado: as cópias locais de todos os bancos são feitas e o backup termina com erro.
# Se a cópia local de um banco falhar, os outros seguem (cópia, cifra e envio), as cópias anteriores dele ficam
# intactas e o backup termina com erro.
# Rodar na mão: docker compose exec backup backup.sh
#
# Cada dump ganha ao lado um .retrato (contagens — e saldos para bancos de Família — do mesmo instante, 0600),
# que o ensaio.sh confere. O retrato nunca sai da VPS e o dump continua valendo se ele falhar.
#
# Status para a monitoria (BACKUP_STATUS_FILE, ex.: /ops-status/backup/backup-status.json, lido pelo GET /api/health/ops):
#   {"status":"ok"|"error","timestamp":<epoch>,"offsite":"ok"|"skipped"|"error","last_ok":<epoch>|null}
# Gravado de forma atômica (mktemp na própria pasta, só do root, + mv). "ok" só no fim, depois de todos os bancos
# e do off-site quando RCLONE_REMOTE está definido; qualquer falha (inclusive RCLONE_REMOTE sem BACKUP_AGE_RECIPIENT)
# grava "error". last_ok guarda o último sucesso.
#
# Código de saída: 0 = tudo certo; 75 = dumps locais gerados, validados e cifrados, mas o envio off-site falhou (o deploy
# avisa e segue); qualquer outro = falta a cópia de algum banco, ou chave de cifra ausente/inválida (o deploy para).
set -eu
# Dumps, cópias cifradas e temporários só para o root (0600); o status é liberado para leitura logo abaixo.
umask 077

BIN_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$BIN_DIR/banco-novo.sh"

STATUS_FILE="${BACKUP_STATUS_FILE:-}"
offsite=skipped
[ -n "${RCLONE_REMOTE:-}" ] && offsite=error # só vira "ok" depois do rclone

CUR_DUMP_PARTIAL=""
CUR_RETRATO_PARTIAL=""
CUR_ENC_PARTIAL=""

cleanup_partials() {
  [ -z "$CUR_DUMP_PARTIAL" ] || rm -f "$CUR_DUMP_PARTIAL" "$CUR_DUMP_PARTIAL.ok"
  [ -z "$CUR_RETRATO_PARTIAL" ] || rm -f "$CUR_RETRATO_PARTIAL"
  [ -z "$CUR_ENC_PARTIAL" ] || rm -f "$CUR_ENC_PARTIAL"
  CUR_DUMP_PARTIAL=""
  CUR_RETRATO_PARTIAL=""
  CUR_ENC_PARTIAL=""
}

write_status() { # write_status <ok|error>
  [ -n "$STATUS_FILE" ] || return 0
  now="$(date +%s)"
  last_ok="$(sed -n 's/.*"last_ok":\([0-9][0-9]*\).*/\1/p' "$STATUS_FILE" 2>/dev/null || true)"
  [ "$1" = ok ] && last_ok="$now"
  status_dir="$(dirname "$STATUS_FILE")"
  mkdir -p "$status_dir" && chmod 755 "$status_dir" # o app (outro usuário, só leitura) precisa entrar
  tmp="$(mktemp "$status_dir/.backup-status.XXXXXX")"
  printf '{"status":"%s","timestamp":%s,"offsite":"%s","last_ok":%s}\n' "$1" "$now" "$offsite" "${last_ok:-null}" > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$STATUS_FILE"
}

on_exit() {
  code=$?
  cleanup_partials
  if [ "$code" -ne 0 ]; then
    echo "[backup] $(date -Iseconds) FALHOU (código $code)"
    write_status error || echo "[backup] não consegui gravar $STATUS_FILE"
  fi
}
trap on_exit EXIT
trap 'exit 130' INT TERM

KEEP_DAILY="${BACKUP_KEEP_DAILY:-14}"
KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-8}"
case "$KEEP_DAILY" in '' | *[!0-9]*) echo "[backup] ERRO: BACKUP_KEEP_DAILY inválido: $KEEP_DAILY"; exit 1 ;; esac
case "$KEEP_WEEKLY" in '' | *[!0-9]*) echo "[backup] ERRO: BACKUP_KEEP_WEEKLY inválido: $KEEP_WEEKLY"; exit 1 ;; esac
[ "$KEEP_DAILY" -ge 1 ] || { echo "[backup] ERRO: BACKUP_KEEP_DAILY deve ser >= 1"; exit 1; }
[ "$KEEP_WEEKLY" -ge 1 ] || { echo "[backup] ERRO: BACKUP_KEEP_WEEKLY deve ser >= 1"; exit 1; }

DIR=/backups

# Valida todos os alvos (inclusive household_id como UUID estrito) antes de criar qualquer pasta ou rodar dump.
alvos="$(listar_alvos)"
[ -n "$alvos" ] || { echo "[backup] ERRO: nenhum banco listado"; exit 1; }

mkdir -p "$DIR" "$DIR/offsite"
# Permissões explícitas a cada execução (além do umask 077): pastas 0700 e dumps/cópias/retratos 0600, só o root lê.
# Também corrige dumps antigos que nasceram 0644. Só muda permissão: nada é apagado aqui.
chmod 700 "$DIR" "$DIR/offsite"
find "$DIR" -type f \( -name '*.dump' -o -name '*.dump.age' -o -name '*.retrato' \) ! -perm 600 -exec chmod 600 {} +
# Sobra de backup que morreu no meio (.partial com mais de 1 dia): a retenção não olha para ela.
find "$DIR" -type f -name '*.partial' -mtime +0 -exec rm -f {} +

# Banco de ensaio que tenha sobrado (contêiner morto no meio) é apagado, se não houver ensaio rodando.
# Nunca o banco em uso nem o de uma Família não removida (inclusive em preparo ou em remoção), mesmo com esse nome.
eh_banco_ensaio=1
if protegidos="$(listar_bancos todos)"; then
  case " $(printf '%s' "$protegidos" | tr '\n' ' ') " in
    *" finah_ensaio "*) ;;
    *) eh_banco_ensaio=0 ;;
  esac
else
  echo "[backup] aviso: não conferi sobra de ensaio"
fi
if [ "${PGDATABASE:-}" != finah_ensaio ] && [ "$eh_banco_ensaio" = 0 ]; then
  PGOPTIONS='-c client_min_messages=warning' \
    flock -n /tmp/ensaio.lock psql -X -q -d postgres -c 'drop database if exists "finah_ensaio" with (force)' ||
    echo "[backup] aviso: não conferi sobra de ensaio"
fi

stamp="$(date +%Y%m%d-%H%M%S)"
today="$(date +%F)"
dow="$(date +%u)"

garantir_pastas() { # garantir_pastas <base> <subpasta>
  _base="$1"
  _sub="$2"
  mkdir -p "$_base" && chmod 700 "$_base" || return 1
  case "$_sub" in
    .)
      mkdir -p "$_base/daily" "$_base/weekly" && chmod 700 "$_base/daily" "$_base/weekly"
      ;;
    central)
      mkdir -p "$_base/central/daily" "$_base/central/weekly" &&
        chmod 700 "$_base/central" "$_base/central/daily" "$_base/central/weekly"
      ;;
    households/*)
      _hh="${_sub#households/}"
      uuid_valido "$_hh" || { echo "[backup] ERRO: household_id inválido: $_hh"; return 1; }
      mkdir -p "$_base/$_sub/daily" "$_base/$_sub/weekly" &&
        chmod 700 "$_base/households" "$_base/$_sub" "$_base/$_sub/daily" "$_base/$_sub/weekly"
      ;;
    *)
      echo "[backup] ERRO: subpasta inválida: $_sub"
      return 1
      ;;
  esac
}

prune() { # prune <dir> <prefixo_banco> <quantos manter>
  ls -1t "$1"/"$2"-*.dump 2>/dev/null | tail -n "+$(($3 + 1))" | while read -r old; do
    rm -f "$old" "${old%.dump}.retrato" || exit 1 # sai só deste laço (pipe): a função devolve 1
    echo "[backup] removido $old"
  done
}

pruneage() { # pruneage <dir> <prefixo_banco> <quantos manter>
  ls -1t "$1"/"$2"-*.dump.age 2>/dev/null | tail -n "+$(($3 + 1))" | while read -r old; do
    rm -f "$old"
  done
}

# Chamada dentro de um "if", onde o set -e não vale: cada passo que pode falhar precisa do próprio "return 1".
backup_banco() { # backup_banco <tipo_alvo> <db> <subpasta>
  alvo_tipo="$1"
  db="$2"
  subpasta="$3"

  garantir_pastas "$DIR" "$subpasta" || { echo "[backup] ERRO: preparo de pastas falhou ($db)"; return 1; }
  base_local="$(alvo_caminho "$DIR" "$subpasta")"
  daily_dir="$base_local/daily"
  weekly_dir="$base_local/weekly"

  file="$daily_dir/$db-$stamp.dump"
  retrato="${file%.dump}.retrato"
  if [ "$alvo_tipo" = "central" ] || [ "$db" = "$CENTRAL_DB" ]; then
    tipo=central
    sql_retrato="$BIN_DIR/retrato-tabelas.sql"
  else
    tipo=familia
    sql_retrato="$BIN_DIR/retrato.sql"
  fi

  CUR_DUMP_PARTIAL="$file.partial"
  CUR_RETRATO_PARTIAL="$retrato.partial"

  echo "[backup] $(date -Iseconds) gerando $file ($db)"
  # A transação exporta o snapshot e o pg_dump lê dele: dump e retrato enxergam exatamente os mesmos dados.
  export DUMP="$file.partial"
  export DUMP_DB="$db"
  if ! psql -X -q -tA -v ON_ERROR_STOP=1 -v VERBOSITY=terse -v data="$today" -d "$db" > "$retrato.partial" <<SQL
begin isolation level repeatable read read only;
select pg_export_snapshot() as snap \gset
\setenv SNAP :snap
\! pg_dump --dbname="\$DUMP_DB" --format=custom --no-owner --no-privileges --snapshot="\$SNAP" --file="\$DUMP" && : > "\$DUMP.ok"
\echo data :data
\echo tipo $tipo
\i $sql_retrato
commit;
SQL
  then
    rm -f "$retrato.partial"
    CUR_RETRATO_PARTIAL=""
    echo "[backup] aviso: não consegui gravar o retrato de $db; o ensaio deste backup vai falhar"
  fi
  # O backup nunca depende do retrato: sem a marca de dump terminado, gera de novo do jeito simples.
  if [ -f "$DUMP.ok" ]; then
    rm -f "$DUMP.ok"
  else
    rm -f "$retrato.partial"
    CUR_RETRATO_PARTIAL=""
    if ! pg_dump --dbname="$db" --format=custom --no-owner --no-privileges --file="$file.partial"; then
      cleanup_partials
      echo "[backup] ERRO: pg_dump falhou ($db); dumps anteriores preservados"
      return 1
    fi
  fi
  # Garante que o arquivo é legível pelo pg_restore antes de considerá-lo válido (retenção só roda depois).
  if ! pg_restore --list "$file.partial" > /dev/null; then
    cleanup_partials
    echo "[backup] ERRO: validação do dump falhou ($db); dumps anteriores preservados"
    return 1
  fi
  # O retrato entra antes: o ensaio.sh nunca vê um dump novo ainda sem o retrato dele.
  if [ -f "$retrato.partial" ]; then
    if ! chmod 600 "$retrato.partial" || ! mv "$retrato.partial" "$retrato"; then
      cleanup_partials
      echo "[backup] ERRO: não consegui gravar o retrato ($db)"
      return 1
    fi
    CUR_RETRATO_PARTIAL=""
  fi
  if ! mv "$file.partial" "$file" || ! chmod 600 "$file"; then
    cleanup_partials
    echo "[backup] ERRO: não consegui finalizar o dump ($db)"
    return 1
  fi
  CUR_DUMP_PARTIAL=""

  if [ "$dow" = "7" ]; then
    if ! cp "$file" "$weekly_dir/" || ! chmod 600 "$weekly_dir/$(basename "$file")"; then
      rm -f "$weekly_dir/$(basename "$file")" # cópia pela metade não pode contar como semanal
      echo "[backup] ERRO: cópia semanal falhou ($db)"
      return 1
    fi
    echo "[backup] cópia semanal criada ($db)"
  fi

  if ! prune "$daily_dir" "$db" "$KEEP_DAILY" || ! prune "$weekly_dir" "$db" "$KEEP_WEEKLY"; then
    echo "[backup] ERRO: não consegui remover cópias antigas ($db)"
    return 1
  fi

  echo "[backup] ok $db ($(du -h "$file" | cut -f1))"
}

cifrar_banco() { # cifrar_banco <tipo_alvo> <db> <subpasta>: prepara a cópia off-site do dump desta execução
  db="$2"
  subpasta="$3"

  file="$(alvo_caminho "$DIR" "$subpasta")/daily/$db-$stamp.dump"
  garantir_pastas "$DIR/offsite" "$subpasta"
  base_offsite="$(alvo_caminho "$DIR/offsite" "$subpasta")"
  offsite_daily="$base_offsite/daily"
  offsite_weekly="$base_offsite/weekly"
  enc="$offsite_daily/$(basename "$file").age"
  CUR_ENC_PARTIAL="$enc.partial"
  if ! age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$enc.partial" "$file"; then
    echo "[backup] ERRO: a cifra de $db falhou; nada foi enviado. Os backups locais estão preservados em $DIR"
    exit 1
  fi
  mv "$enc.partial" "$enc"
  CUR_ENC_PARTIAL=""
  chmod 600 "$enc"
  if [ "$dow" = "7" ]; then
    cp "$enc" "$offsite_weekly/"
    chmod 600 "$offsite_weekly/$(basename "$enc")"
  fi
  pruneage "$offsite_daily" "$db" "$KEEP_DAILY"
  pruneage "$offsite_weekly" "$db" "$KEEP_WEEKLY"
}

copiar_banco() { # copiar_banco <tipo_alvo> <db> <subpasta>: cópia local; a falha de um banco não para os outros
  if backup_banco "$@"; then
    alvos_ok="${alvos_ok:+$alvos_ok$_nl}$1 $2 $3"
    ok_count=$((ok_count + 1))
  else
    local_failed=$((local_failed + 1))
  fi
}

para_cada_alvo() { # para_cada_alvo <lista> <função>: chama <função> <tipo_alvo> <db> <subpasta> para cada linha da lista
  _old_ifs="$IFS"
  IFS="$_nl"
  set -f
  for linha in $1; do
    set +f
    IFS="$_old_ifs"
    [ -n "$linha" ] || {
      IFS="$_nl"
      set -f
      continue
    }
    _l_tipo="${linha%% *}"
    _l_resto="${linha#* }"
    _l_db="${_l_resto%% *}"
    _l_sub="${_l_resto#* }"
    "$2" "$_l_tipo" "$_l_db" "$_l_sub"
    IFS="$_nl"
    set -f
  done
  set +f
  IFS="$_old_ifs"
}

_nl='
'
ok_count=0
local_failed=0
alvos_ok=""

# Primeiro as cópias locais de todos os bancos; só depois cifra e envia. Problema no off-site nunca tira a cópia local.
para_cada_alvo "$alvos" copiar_banco

if [ -n "${RCLONE_REMOTE:-}" ] && [ "$ok_count" -gt 0 ]; then
  # Erro de configuração, não falha de envio: sai com 1 (o deploy para), nunca com 75.
  if [ -z "${BACKUP_AGE_RECIPIENT:-}" ]; then
    echo "[backup] ERRO: RCLONE_REMOTE definido sem BACKUP_AGE_RECIPIENT; nada foi enviado (backup sem cifra não sai da VPS). Os backups locais estão preservados em $DIR"
    exit 1
  fi
  # Conferência só do formato; se a chave existe de verdade, quem diz é o age. O valor nunca vai para o log.
  case "$BACKUP_AGE_RECIPIENT" in
    age1 | *[!a-z0-9]*) formato_ok=0 ;;
    age1*) formato_ok=1 ;;
    *) formato_ok=0 ;;
  esac
  if [ "$formato_ok" = 0 ]; then
    echo "[backup] ERRO: BACKUP_AGE_RECIPIENT fora do formato (age1 seguido só de letras minúsculas e números); nada foi enviado. Os backups locais estão preservados em $DIR"
    exit 1
  fi
  para_cada_alvo "$alvos_ok" cifrar_banco
  # copy (nunca sync/delete/purge): um disco local vazio nunca apaga os backups remotos. Só .dump.age sai.
  if rclone copy "$DIR/offsite" "$RCLONE_REMOTE" --config /config/rclone/rclone.conf; then
    echo "[backup] cópias cifradas enviadas para $RCLONE_REMOTE ($ok_count banco(s))"
    offsite=ok
  else
    echo "[backup] ERRO: o envio off-site falhou; os backups locais estão preservados em $DIR"
  fi
fi

# Vem antes do 75: com banco sem cópia, o deploy tem de parar mesmo se o envio também falhou.
if [ "$local_failed" -gt 0 ]; then
  echo "[backup] ERRO: $local_failed banco(s) falharam ($ok_count concluído(s))"
  exit 1
fi
# 75 (EX_TEMPFAIL) é fixo: os códigos do próprio rclone (1 a 10) se confundiriam com os dos outros comandos.
[ "$offsite" != error ] || exit 75

write_status ok
echo "[backup] ok ($ok_count banco(s))"
