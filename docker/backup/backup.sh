#!/bin/sh
# Backup do Postgres (central e cada Família, em pastas separadas):
#   /backups/central/{daily,weekly}/
#   /backups/households/<household_id>/{daily,weekly}/
# (e no Drive sob /central/ e /households/<household_id>/, sempre cifrado com age).
# Backups legados do banco único em /backups/{daily,weekly}/ permanecem intactos.
# Retenção local por pasta de BACKUP_KEEP_DAILY diários e BACKUP_KEEP_WEEKLY semanais (somente após dump validado e,
# com RCLONE_REMOTE, só depois do envio completo daquele alvo: falha de envio, de cifra ou de configuração não poda nada),
# cópia off-site opcional via rclone copy (nunca sync/purge) e retenção remota por pasta (REMOTE_RETENTION_DAYS,
# padrão 60 dias, piso rígido 14 dias, mantendo as 7 cópias mais novas, exigindo cópia < 48 h e --drive-use-trash=false).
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
#   {"status":"ok"|"error","timestamp":<epoch>,"local":"ok"|"error","offsite":"ok"|"skipped"|"error","last_ok":<epoch>|null}
# local é o resultado das cópias locais (antes do envio). Em erro de um ou mais alvos, acrescenta apenas
# "failed_count" e "failed_targets" (central/legado/<uuid>, sem db_name).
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
local_status=error # só vira "ok" quando as cópias locais de todos os bancos terminam
offsite=skipped
[ -n "${RCLONE_REMOTE:-}" ] && offsite=error # só vira "ok" depois do envio e da retenção off-site

REMOTE_MIN_KEEP=7
REMOTE_FRESH_MAX_AGE=172800 # 48 horas em segundos

CUR_DUMP_PARTIAL=""
CUR_RETRATO_PARTIAL=""
CUR_ENC_PARTIAL=""
CUR_PRUNE_TMP=""
CUR_FILTER_TMP=""

failed_count=0
failed_targets=""

add_failed_target() { # add_failed_target <central|legado|uuid>
  case " $failed_targets " in
    *" $1 "*) return 0 ;;
  esac
  failed_targets="${failed_targets:+$failed_targets }$1"
  failed_count=$((failed_count + 1))
}

alvo_id_de() { # alvo_id_de <tipo_alvo> <subpasta>: central, legado ou o UUID da Família (sem nome de banco)
  case "$1" in
    central) echo central ;;
    familia) echo "${2#households/}" ;;
    *) echo legado ;;
  esac
}

cleanup_partials() {
  [ -z "$CUR_DUMP_PARTIAL" ] || rm -f "$CUR_DUMP_PARTIAL" "$CUR_DUMP_PARTIAL.ok"
  [ -z "$CUR_RETRATO_PARTIAL" ] || rm -f "$CUR_RETRATO_PARTIAL"
  [ -z "$CUR_ENC_PARTIAL" ] || rm -f "$CUR_ENC_PARTIAL"
  [ -z "$CUR_PRUNE_TMP" ] || rm -f "$CUR_PRUNE_TMP"
  [ -z "$CUR_FILTER_TMP" ] || rm -f "$CUR_FILTER_TMP"
  CUR_DUMP_PARTIAL=""
  CUR_RETRATO_PARTIAL=""
  CUR_ENC_PARTIAL=""
  CUR_PRUNE_TMP=""
  CUR_FILTER_TMP=""
}

write_status() { # write_status <ok|error>
  [ -n "$STATUS_FILE" ] || return 0
  now="$(date +%s)"
  last_ok="$(sed -n 's/.*"last_ok":\([0-9][0-9]*\).*/\1/p' "$STATUS_FILE" 2>/dev/null || true)"
  [ "$1" = ok ] && last_ok="$now"
  status_dir="$(dirname "$STATUS_FILE")"
  mkdir -p "$status_dir" && chmod 755 "$status_dir" # o app (outro usuário, só leitura) precisa entrar
  tmp="$(mktemp "$status_dir/.backup-status.XXXXXX")"
  if [ "$1" = error ] && [ "$failed_count" -gt 0 ]; then
    _ft_json="$(json_lista_alvos "$failed_targets")"
    printf '{"status":"%s","timestamp":%s,"local":"%s","offsite":"%s","last_ok":%s,"failed_count":%s,"failed_targets":%s}\n' \
      "$1" "$now" "$local_status" "$offsite" "${last_ok:-null}" "$failed_count" "$_ft_json" > "$tmp"
  else
    printf '{"status":"%s","timestamp":%s,"local":"%s","offsite":"%s","last_ok":%s}\n' \
      "$1" "$now" "$local_status" "$offsite" "${last_ok:-null}" > "$tmp"
  fi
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
# Sem dois-pontos: se REMOTE_RETENTION_DAYS vier explicitamente vazio (""), falha fechado; ausente usa 60.
RETENTION_DAYS="${REMOTE_RETENTION_DAYS-60}"
case "$KEEP_DAILY" in '' | *[!0-9]*) echo "[backup] ERRO: BACKUP_KEEP_DAILY inválido: $KEEP_DAILY"; exit 1 ;; esac
case "$KEEP_WEEKLY" in '' | *[!0-9]*) echo "[backup] ERRO: BACKUP_KEEP_WEEKLY inválido: $KEEP_WEEKLY"; exit 1 ;; esac
case "$RETENTION_DAYS" in '' | *[!0-9]* | 0*) echo "[backup] ERRO: REMOTE_RETENTION_DAYS inválido: $RETENTION_DAYS"; exit 1 ;; esac
[ "$KEEP_DAILY" -ge 1 ] || { echo "[backup] ERRO: BACKUP_KEEP_DAILY deve ser >= 1"; exit 1; }
[ "$KEEP_WEEKLY" -ge 1 ] || { echo "[backup] ERRO: BACKUP_KEEP_WEEKLY deve ser >= 1"; exit 1; }
[ "$RETENTION_DAYS" -ge 14 ] || { echo "[backup] ERRO: REMOTE_RETENTION_DAYS deve ser >= 14"; exit 1; }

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
    add_failed_target "$(alvo_id_de "$1" "$subpasta")"
    exit 1
  fi
  if ! mv "$enc.partial" "$enc" || ! chmod 600 "$enc"; then
    rm -f "$enc.partial"
    CUR_ENC_PARTIAL=""
    echo "[backup] ERRO: não consegui finalizar a cópia cifrada de $db; nada foi enviado. Os backups locais estão preservados em $DIR"
    add_failed_target "$(alvo_id_de "$1" "$subpasta")"
    exit 1
  fi
  CUR_ENC_PARTIAL=""
  if [ "$dow" = "7" ]; then
    _w="$offsite_weekly/$(basename "$enc")"
    CUR_ENC_PARTIAL="$_w.partial"
    if ! cp "$enc" "$_w.partial" || ! chmod 600 "$_w.partial" || ! mv "$_w.partial" "$_w"; then
      rm -f "$_w.partial"
      CUR_ENC_PARTIAL=""
      echo "[backup] ERRO: cópia semanal cifrada de $db falhou; nada foi enviado. Os backups locais estão preservados em $DIR"
      add_failed_target "$(alvo_id_de "$1" "$subpasta")"
      exit 1
    fi
    CUR_ENC_PARTIAL=""
  fi
}

# Retenção local (.dump/.retrato e, com off-site, a pasta cifrada) por alvo. Só roda depois do envio completo do alvo
# (ou sem RCLONE_REMOTE): com falha de envio, de cifra ou de configuração o histórico local fica intacto (K3).
podar_local() { # podar_local <tipo_alvo> <db> <subpasta> [com_offsite]
  _p_db="$2"
  _p_base="$(alvo_caminho "$DIR" "$3")"
  if ! prune "$_p_base/daily" "$_p_db" "$KEEP_DAILY" || ! prune "$_p_base/weekly" "$_p_db" "$KEEP_WEEKLY"; then
    echo "[backup] ERRO: não consegui remover cópias antigas ($_p_db)"
    local_status=error
    local_failed=$((local_failed + 1))
    ok_count=$((ok_count - 1))
    add_failed_target "$(alvo_id_de "$1" "$3")"
    return 0
  fi
  if [ -n "${4:-}" ]; then
    _p_off="$(alvo_caminho "$DIR/offsite" "$3")"
    pruneage "$_p_off/daily" "$_p_db" "$KEEP_DAILY"
    pruneage "$_p_off/weekly" "$_p_db" "$KEEP_WEEKLY"
  fi
}

copiar_banco() { # copiar_banco <tipo_alvo> <db> <subpasta>: cópia local; a falha de um banco não para os outros
  if backup_banco "$@"; then
    alvos_ok="${alvos_ok:+$alvos_ok$_nl}$1 $2 $3"
    ok_count=$((ok_count + 1))
  else
    local_failed=$((local_failed + 1))
    add_failed_target "$(alvo_id_de "$1" "$3")"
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

# Retenção remota segura (C13): só central/ e households/<uuid>/ (nunca raiz/legado), piso >= 14d,
# trava < 48 h com tamanho > 0, proteção das 7 cópias mais novas (daily e weekly de mesmo nome contam uma vez), rclone delete com --min-age e --drive-use-trash=false.
podar_remoto() { # podar_remoto <remote_norm> <subpasta> <alvo_id>
  _r_base="$1"
  _r_sub="$2"
  _r_id="$3"

  remoto_valido "$_r_base" || { echo "[backup] ERRO: caminho remoto inválido na retenção ($_r_id)"; return 1; }
  subpasta_remota_valida "$_r_sub" || { echo "[backup] ERRO: subpasta inválida na retenção remota ($_r_id)"; return 1; }
  case "$RETENTION_DAYS" in '' | *[!0-9]* | 0*) echo "[backup] ERRO: REMOTE_RETENTION_DAYS inválido"; return 1 ;; esac
  [ "$RETENTION_DAYS" -ge 14 ] || { echo "[backup] ERRO: REMOTE_RETENTION_DAYS abaixo do piso de 14 dias"; return 1; }

  # Defesa contra disco local vazio: exige ao menos 1 .dump.age local > 0 bytes na pasta do alvo.
  _local_daily="$(alvo_caminho "$DIR/offsite" "$_r_sub")/daily"
  _local_has_file=0
  for _lf in "$_local_daily"/*.dump.age; do
    if [ -s "$_lf" ]; then
      _local_has_file=1
      break
    fi
  done
  if [ "$_local_has_file" != 1 ]; then
    echo "[backup] alerta: retenção remota recusada ($_r_id): pasta local sem .dump.age válido; 0 arquivo(s) apagado(s)"
    return 1
  fi

  _remote_dir="$(normalizar_remoto "$_r_base")/$_r_sub"
  _list_raw="$(rclone lsf --config /config/rclone/rclone.conf --recursive --files-only --include "*.dump.age" --format "tsp" --separator "|" "$_remote_dir")" || {
    echo "[backup] ERRO: não consegui listar arquivos remotos ($_r_id)"
    return 1
  }

  _now_epoch="$(date +%s)"
  _min_age_sec=$((RETENTION_DAYS * 86400))
  _fresh_found=0
  _total_files=0
  CUR_PRUNE_TMP="$(mktemp /tmp/backup-prune-list.XXXXXX)" || return 1

  _p_ifs="$IFS"
  IFS='
'
  set -f
  for _row in $_list_raw; do
    set +f
    IFS="$_p_ifs"
    [ -n "$_row" ] || {
      IFS='
'
      set -f
      continue
    }
    _mtime="${_row%%|*}"
    _rest="${_row#*|}"
    if [ "$_mtime" = "$_row" ] || [ "$_rest" = "${_rest#*|}" ]; then
      cleanup_partials
      echo "[backup] ERRO: formato inesperado na listagem remota ($_r_id); poda abortada"
      return 1
    fi
    _size="${_rest%%|*}"
    _rel="${_rest#*|}"
    case "$_rel" in
      *'|'*)
        cleanup_partials
        echo "[backup] ERRO: formato inesperado na listagem remota ($_r_id); poda abortada"
        return 1
        ;;
    esac
    _mtime_clean="${_mtime%%.*}"
    case "$_mtime_clean" in
      [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' '[0-9][0-9]:[0-9][0-9]:[0-9][0-9]) ;;
      *)
        cleanup_partials
        echo "[backup] ERRO: data inválida na listagem remota ($_r_id); poda abortada"
        return 1
        ;;
    esac
    case "$_size" in
      '' | *[!0-9]*)
        cleanup_partials
        echo "[backup] ERRO: tamanho inválido na listagem remota ($_r_id); poda abortada"
        return 1
        ;;
    esac
    if ! rel_dump_age_valido "$_rel"; then
      cleanup_partials
      echo "[backup] ERRO: caminho relativo inválido na listagem remota ($_r_id); poda abortada"
      return 1
    fi
    _ep="$(date -d "$_mtime_clean" +%s 2>/dev/null)" || {
      cleanup_partials
      echo "[backup] ERRO: não consegui converter data remota ($_r_id); poda abortada"
      return 1
    }
    case "$_ep" in
      '' | *[!0-9]*)
        cleanup_partials
        echo "[backup] ERRO: época inválida na listagem remota ($_r_id); poda abortada"
        return 1
        ;;
    esac

    _total_files=$((_total_files + 1))
    _age=$((_now_epoch - _ep))
    if [ "$_size" -gt 0 ] && [ "$_age" -lt "$REMOTE_FRESH_MAX_AGE" ]; then
      _fresh_found=1
    fi
    printf '%s|%s\n' "$_ep" "$_rel" >> "$CUR_PRUNE_TMP"

    IFS='
'
    set -f
  done
  set +f
  IFS="$_p_ifs"

  if [ "$_fresh_found" != 1 ]; then
    cleanup_partials
    echo "[backup] alerta: retenção remota recusada ($_r_id): nenhum .dump.age remoto com menos de 48 h e tamanho > 0; 0 arquivo(s) apagado(s)"
    return 1
  fi

  if [ "$_total_files" -le "$REMOTE_MIN_KEEP" ]; then
    cleanup_partials
    echo "[backup] retenção remota $_r_id: 0 arquivo(s) apagado(s) ($_total_files cópia(s) protegida(s))"
    return 0
  fi

  _eligible="$(LC_ALL=C sort -t'|' -k1,1nr -k2,2r "$CUR_PRUNE_TMP" | awk -F'|' -v now="$_now_epoch" -v min_age="$_min_age_sec" -v keep="$REMOTE_MIN_KEEP" '
    { n = $2; sub(/.*\//, "", n); if (!(n in ordem)) ordem[n] = ++total }
    ordem[n] > keep && (now - $1) >= min_age { print $2 }
  ')"
  rm -f "$CUR_PRUNE_TMP"
  CUR_PRUNE_TMP=""

  if [ -z "$_eligible" ]; then
    echo "[backup] retenção remota $_r_id: 0 arquivo(s) apagado(s)"
    return 0
  fi

  CUR_FILTER_TMP="$(mktemp /tmp/backup-prune-filter.XXXXXX)" || return 1
  _del_count=0
  _f_ifs="$IFS"
  IFS='
'
  set -f
  for _rel in $_eligible; do
    set +f
    IFS="$_f_ifs"
    [ -n "$_rel" ] || {
      IFS='
'
      set -f
      continue
    }
    printf '+ /%s\n' "$_rel" >> "$CUR_FILTER_TMP" || return 1
    _del_count=$((_del_count + 1))
    IFS='
'
    set -f
  done
  set +f
  IFS="$_f_ifs"
  # Sem esta última linha o rclone apagaria todo o resto acima do prazo: não seguir se não gravar.
  printf -- '- *\n' >> "$CUR_FILTER_TMP" || return 1

  if ! rclone delete "$_remote_dir" \
    --config /config/rclone/rclone.conf \
    --filter-from "$CUR_FILTER_TMP" \
    --min-age "${RETENTION_DAYS}d" \
    --drive-use-trash=false; then
    cleanup_partials
    echo "[backup] ERRO: retenção remota falhou ($_r_id)"
    return 1
  fi
  rm -f "$CUR_FILTER_TMP"
  CUR_FILTER_TMP=""
  echo "[backup] retenção remota $_r_id: $_del_count arquivo(s) apagado(s)"
  return 0
}

# Envia a pasta cifrada de um alvo; só se o envio der certo roda a retenção remota DELA. Falha de um alvo não para os outros.
# Chamada fora de "if": cada passo que pode falhar fica dentro de uma condição, para o set -e não encerrar o laço.
enviar_banco() { # enviar_banco <tipo_alvo> <db> <subpasta>
  _o_sub="$3"
  _o_antes="$offsite_failed"
  _o_id="$(alvo_id_de "$1" "$_o_sub")"
  if [ "$_o_sub" = "." ]; then
    # Legado na raiz: copia só daily/ (e weekly/ se houver), sem invadir central/ nem households/ e sem poda remota (K5).
    if ! rclone copy "$DIR/offsite/daily" "$REMOTE_NORM/daily" --config /config/rclone/rclone.conf; then
      echo "[backup] ERRO: envio off-site falhou ($_o_id)"
      offsite_failed=$((offsite_failed + 1))
      add_failed_target "$_o_id"
    elif [ -n "$(ls -A "$DIR/offsite/weekly" 2>/dev/null)" ] &&
      ! rclone copy "$DIR/offsite/weekly" "$REMOTE_NORM/weekly" --config /config/rclone/rclone.conf; then
      echo "[backup] ERRO: envio semanal off-site falhou ($_o_id)"
      offsite_failed=$((offsite_failed + 1))
      add_failed_target "$_o_id"
    fi
  elif ! rclone copy "$DIR/offsite/$_o_sub" "$REMOTE_NORM/$_o_sub" --config /config/rclone/rclone.conf; then
    echo "[backup] ERRO: envio off-site falhou ($_o_id); retenção remota pulada"
    offsite_failed=$((offsite_failed + 1))
    add_failed_target "$_o_id"
  elif ! podar_remoto "$REMOTE_NORM" "$_o_sub" "$_o_id"; then
    offsite_failed=$((offsite_failed + 1))
    add_failed_target "$_o_id"
  fi
  if [ "$offsite_failed" -eq "$_o_antes" ]; then
    podar_local "$1" "$2" "$3" com_offsite
  else
    echo "[backup] poda local pulada ($_o_id): envio ou retenção off-site não terminou; histórico local intacto"
  fi
}

_nl='
'
ok_count=0
local_failed=0
offsite_failed=0
alvos_ok=""

# Primeiro as cópias locais de todos os bancos; só depois cifra e envia. Problema no off-site nunca tira a cópia local.
para_cada_alvo "$alvos" copiar_banco
[ "$local_failed" -gt 0 ] || local_status=ok
# Sem off-site a poda local segue como sempre. Com RCLONE_REMOTE ela espera o envio de cada alvo (enviar_banco).
[ -n "${RCLONE_REMOTE:-}" ] || para_cada_alvo "$alvos_ok" podar_local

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
  # Destino inválido (vazio, raiz ou com traversal) também é erro de configuração: nada é cifrado nem enviado.
  if ! remoto_valido "$RCLONE_REMOTE"; then
    echo "[backup] ERRO: RCLONE_REMOTE inválido (recusado vazio, raiz ou traversal); nada foi enviado. Os backups locais estão preservados em $DIR"
    exit 1
  fi
  REMOTE_NORM="$(normalizar_remoto "$RCLONE_REMOTE")"
  para_cada_alvo "$alvos_ok" cifrar_banco
  para_cada_alvo "$alvos_ok" enviar_banco
  if [ "$offsite_failed" -eq 0 ]; then
    echo "[backup] cópias cifradas enviadas para $REMOTE_NORM ($ok_count banco(s))"
    offsite=ok
  else
    echo "[backup] ERRO: o envio ou a retenção off-site falhou; os backups locais estão preservados em $DIR"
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
