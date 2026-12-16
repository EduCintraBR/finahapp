#!/bin/sh
# Backup do Postgres (central e cada Família, em pastas separadas):
#   /backups/central/{daily,weekly}/
#   /backups/households/<household_id>/{daily,weekly}/
# (e no Drive sob /central/ e /households/<household_id>/, sempre cifrado com age).
# Backups legados do banco único em /backups/{daily,weekly}/ permanecem intactos (local e remoto).
# Retenção local por pasta de BACKUP_KEEP_DAILY diários e BACKUP_KEEP_WEEKLY semanais (somente após dump validado),
# cópia off-site opcional via rclone copy (nunca sync/purge) e retenção remota por pasta (REMOTE_RETENTION_DAYS,
# padrão 60 dias, piso rígido 14 dias, mantendo as 7 cópias mais novas, exigindo cópia < 48 h e --drive-use-trash=false).
# A cópia off-site é SEMPRE cifrada com age para a chave pública BACKUP_AGE_RECIPIENT: o Drive/B2 só vê
# arquivos .dump.age e .retrato.age. A chave privada fica com o dono (fora da VPS). Sem a chave pública, nada é enviado.
# Rodar na mão: docker compose exec backup backup.sh
#
# Cada dump ganha ao lado um .retrato (contagens — e saldos para bancos de Família — do mesmo instante, 0600),
# que o ensaio.sh confere. Em claro ele nunca sai da VPS (no off-site vai só o .retrato.age, apagado junto do dump)
# e o dump continua valendo se ele falhar.
#
# As somas SHA-256 do .dump, do .dump.age e do .retrato.age ficam em <pasta do alvo>/somas/<db>-<data>-<hora>.sha256
# (formato do sha256sum, 0600). Nunca vão para o off-site, são gravadas uma vez só e a retenção não as apaga.
#
# Status para a monitoria (BACKUP_STATUS_FILE, ex.: /ops-status/backup/backup-status.json, lido pelo GET /api/health/ops):
#   {"status":"ok"|"error","timestamp":<epoch>,"offsite":"ok"|"skipped"|"error","last_ok":<epoch>|null}
# Em erro de um ou mais alvos, acrescenta apenas "failed_count" e "failed_targets" (central/legado/<uuid>, sem db_name).
# Gravado de forma atômica (mktemp na própria pasta, só do root, + mv). "ok" só no fim, depois de todos os bancos
# e do off-site quando RCLONE_REMOTE está definido; qualquer falha grava "error". last_ok guarda o último sucesso.
#
# Código de saída: 0 = tudo certo; 75 = dumps locais gerados e validados (e cifrados, com off-site), mas falhou o
# retrato cifrado, o envio/retenção off-site ou a gravação da soma (o deploy avisa e segue); qualquer outro = sem backup confiável (o deploy para).
set -eu
# Dumps, cópias cifradas e temporários só para o root (0600); o status é liberado para leitura logo abaixo.
umask 077

BIN_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$BIN_DIR/banco-novo.sh"

STATUS_FILE="${BACKUP_STATUS_FILE:-}"
offsite=skipped
[ -n "${RCLONE_REMOTE:-}" ] && offsite=error # só vira "ok" depois do envio e retenção off-site

REMOTE_MIN_KEEP=7
REMOTE_FRESH_MAX_AGE=172800 # 48 horas em segundos

CUR_DUMP_PARTIAL=""
CUR_RETRATO_PARTIAL=""
CUR_ENC_PARTIAL=""
CUR_SOMA_PARTIAL=""
CUR_PRUNE_TMP=""
CUR_FILTER_TMP=""

# O que o backup do alvo atual terminou de gerar (entra no arquivo de somas).
FEITO_DUMP=""
FEITO_ENC=""
FEITO_RETRATO_ENC=""

offsite_failed=0
soma_failed=0

failed_count=0
failed_targets=""

add_failed_target() { # add_failed_target <central|legado|uuid>
  case " $failed_targets " in
    *" $1 "*) return 0 ;;
  esac
  failed_targets="${failed_targets:+$failed_targets }$1"
  failed_count=$((failed_count + 1))
}

cleanup_partials() {
  [ -z "$CUR_DUMP_PARTIAL" ] || rm -f "$CUR_DUMP_PARTIAL" "$CUR_DUMP_PARTIAL.ok"
  [ -z "$CUR_RETRATO_PARTIAL" ] || rm -f "$CUR_RETRATO_PARTIAL"
  [ -z "$CUR_ENC_PARTIAL" ] || rm -f "$CUR_ENC_PARTIAL"
  [ -z "$CUR_SOMA_PARTIAL" ] || rm -f "$CUR_SOMA_PARTIAL"
  [ -z "$CUR_PRUNE_TMP" ] || rm -f "$CUR_PRUNE_TMP"
  [ -z "$CUR_FILTER_TMP" ] || rm -f "$CUR_FILTER_TMP"
  CUR_DUMP_PARTIAL=""
  CUR_RETRATO_PARTIAL=""
  CUR_ENC_PARTIAL=""
  CUR_SOMA_PARTIAL=""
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
    printf '{"status":"%s","timestamp":%s,"offsite":"%s","last_ok":%s,"failed_count":%s,"failed_targets":%s}\n' \
      "$1" "$now" "$offsite" "${last_ok:-null}" "$failed_count" "$_ft_json" > "$tmp"
  else
    printf '{"status":"%s","timestamp":%s,"offsite":"%s","last_ok":%s}\n' \
      "$1" "$now" "$offsite" "${last_ok:-null}" > "$tmp"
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

if [ -n "${RCLONE_REMOTE:-}" ] && [ -z "${BACKUP_AGE_RECIPIENT:-}" ]; then
  echo "[backup] ERRO: RCLONE_REMOTE definido sem BACKUP_AGE_RECIPIENT; nada foi enviado (backup sem cifra não sai da VPS)"
  exit 1
fi

REMOTE_NORM=""
if [ -n "${RCLONE_REMOTE:-}" ]; then
  if ! remoto_valido "$RCLONE_REMOTE"; then
    echo "[backup] ERRO: RCLONE_REMOTE inválido (recusado vazio, raiz ou traversal)"
    exit 1
  fi
  REMOTE_NORM="$(normalizar_remoto "$RCLONE_REMOTE")"
fi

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

# Valida todos os alvos (inclusive household_id como UUID estrito) antes de criar qualquer pasta, rodar dump ou podar.
alvos="$(listar_alvos)"
[ -n "$alvos" ] || { echo "[backup] ERRO: nenhum banco listado"; exit 1; }

mkdir -p "$DIR" "$DIR/offsite"
# Permissões explícitas a cada execução (além do umask 077): pastas 0700 e dumps/cópias/retratos/somas 0600, só o root lê.
# Também corrige dumps antigos que nasceram 0644. Só muda permissão: nada é apagado aqui.
chmod 700 "$DIR" "$DIR/offsite"
find "$DIR" -type f \( -name '*.dump' -o -name '*.dump.age' -o -name '*.retrato' -o -name '*.retrato.age' -o -name '*.sha256' \) ! -perm 600 -exec chmod 600 {} +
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
    rm -f "$old" "${old%.dump}.retrato"
    echo "[backup] removido $old"
  done
}

pruneage() { # pruneage <dir> <prefixo_banco> <quantos manter>
  ls -1t "$1"/"$2"-*.dump.age 2>/dev/null | tail -n "+$(($3 + 1))" | while read -r old; do
    rm -f "$old" "${old%.dump.age}.retrato.age"
  done
}

# Somas (formato do sha256sum, só o nome do arquivo) do que este backup gerou. Fica fora de offsite/, que é o que sobe,
# e nenhuma retenção a apaga: o Drive guarda cópias por mais tempo que o disco. Gravada uma vez só, já completa.
gravar_somas() { # gravar_somas <subpasta>
  _s_dir="$(alvo_caminho "$DIR" "$1")/somas"
  mkdir -p "$_s_dir" && chmod 700 "$_s_dir" || return 1
  _s_nome="$(basename "$FEITO_DUMP")"
  CUR_SOMA_PARTIAL="$_s_dir/${_s_nome%.dump}.sha256.partial"
  for _s_arq in "$FEITO_DUMP" "$FEITO_ENC" "$FEITO_RETRATO_ENC"; do
    [ -n "$_s_arq" ] || continue
    (cd "$(dirname "$_s_arq")" && sha256sum "$(basename "$_s_arq")") || return 1
  done > "$CUR_SOMA_PARTIAL" || return 1
  chmod 600 "$CUR_SOMA_PARTIAL" && mv "$CUR_SOMA_PARTIAL" "${CUR_SOMA_PARTIAL%.partial}" || return 1
  CUR_SOMA_PARTIAL=""
}

# Cada passo checa erro explicitamente porque backup_banco é chamada em condição (if), onde POSIX sh ignora set -e.
backup_banco() { # backup_banco <tipo_alvo> <db> <subpasta> <alvo_id>
  alvo_tipo="$1"
  db="$2"
  subpasta="$3"
  alvo_id="$4"

  garantir_pastas "$DIR" "$subpasta" || { echo "[backup] ERRO: preparo de pastas falhou ($alvo_id)"; return 1; }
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

  echo "[backup] $(date -Iseconds) gerando $alvo_id"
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
    echo "[backup] aviso: não consegui gravar o retrato ($alvo_id); o ensaio deste backup vai falhar"
  fi
  # O backup nunca depende do retrato: sem a marca de dump terminado, gera de novo do jeito simples.
  if [ -f "$DUMP.ok" ]; then
    rm -f "$DUMP.ok"
  else
    rm -f "$retrato.partial"
    CUR_RETRATO_PARTIAL=""
    if ! pg_dump --dbname="$db" --format=custom --no-owner --no-privileges --file="$file.partial"; then
      cleanup_partials
      echo "[backup] ERRO: pg_dump falhou ($alvo_id); dumps anteriores preservados"
      return 1
    fi
  fi
  # Garante que o arquivo é legível pelo pg_restore antes de considerá-lo válido (retenção só roda depois).
  if ! pg_restore --list "$file.partial" > /dev/null; then
    cleanup_partials
    echo "[backup] ERRO: validação do dump falhou ($alvo_id); dumps anteriores preservados"
    return 1
  fi
  # O retrato entra antes: o ensaio.sh nunca vê um dump novo ainda sem o retrato dele.
  if [ -f "$retrato.partial" ]; then
    if ! chmod 600 "$retrato.partial" || ! mv "$retrato.partial" "$retrato"; then
      cleanup_partials
      echo "[backup] ERRO: não consegui gravar o retrato ($alvo_id)"
      return 1
    fi
    CUR_RETRATO_PARTIAL=""
  fi
  if ! mv "$file.partial" "$file" || ! chmod 600 "$file"; then
    cleanup_partials
    echo "[backup] ERRO: não consegui finalizar o dump ($alvo_id)"
    return 1
  fi
  CUR_DUMP_PARTIAL=""
  FEITO_DUMP="$file"

  if [ "$dow" = "7" ]; then
    if ! cp "$file" "$weekly_dir/" || ! chmod 600 "$weekly_dir/$(basename "$file")"; then
      echo "[backup] ERRO: cópia semanal falhou ($alvo_id)"
      return 1
    fi
    if [ -f "$retrato" ] && { ! cp "$retrato" "$weekly_dir/" || ! chmod 600 "$weekly_dir/$(basename "$retrato")"; }; then
      echo "[backup] aviso: não consegui copiar o retrato semanal ($alvo_id)"
    fi
    echo "[backup] cópia semanal criada ($alvo_id)"
  fi

  prune "$daily_dir" "$db" "$KEEP_DAILY"
  prune "$weekly_dir" "$db" "$KEEP_WEEKLY"

  if [ -n "$REMOTE_NORM" ]; then
    if ! garantir_pastas "$DIR/offsite" "$subpasta"; then
      echo "[backup] ERRO: preparo de pasta off-site falhou ($alvo_id)"
      return 1
    fi
    base_offsite="$(alvo_caminho "$DIR/offsite" "$subpasta")"
    offsite_daily="$base_offsite/daily"
    offsite_weekly="$base_offsite/weekly"
    enc="$offsite_daily/$(basename "$file").age"
    CUR_ENC_PARTIAL="$enc.partial"
    if ! age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$enc.partial" "$file" ||
      ! mv "$enc.partial" "$enc" ||
      ! chmod 600 "$enc"; then
      cleanup_partials
      echo "[backup] ERRO: cifra off-site falhou ($alvo_id); cópias anteriores preservadas"
      return 1
    fi
    CUR_ENC_PARTIAL=""
    FEITO_ENC="$enc"
    if [ "$dow" = "7" ]; then
      if ! cp "$enc" "$offsite_weekly/" || ! chmod 600 "$offsite_weekly/$(basename "$enc")"; then
        echo "[backup] ERRO: cópia semanal off-site falhou ($alvo_id)"
        return 1
      fi
    fi
    # O retrato sobe só cifrado. Se ele falhar, é falha do off-site: o backup local e a cópia do dump seguem valendo.
    if [ -f "$retrato" ]; then
      renc="$offsite_daily/$(basename "$retrato").age"
      CUR_ENC_PARTIAL="$renc.partial"
      if age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$renc.partial" "$retrato" &&
        mv "$renc.partial" "$renc" &&
        chmod 600 "$renc"; then
        FEITO_RETRATO_ENC="$renc"
        if [ "$dow" = "7" ] &&
          { ! cp "$renc" "$offsite_weekly/" || ! chmod 600 "$offsite_weekly/$(basename "$renc")"; }; then
          echo "[backup] ERRO: cópia semanal do retrato cifrado falhou ($alvo_id)"
          offsite_failed=$((offsite_failed + 1))
          add_failed_target "$alvo_id"
        fi
      else
        rm -f "$renc.partial"
        echo "[backup] ERRO: cifra do retrato falhou ($alvo_id); o dump segue"
        offsite_failed=$((offsite_failed + 1))
        add_failed_target "$alvo_id"
      fi
      CUR_ENC_PARTIAL=""
    fi
    pruneage "$offsite_daily" "$db" "$KEEP_DAILY"
    pruneage "$offsite_weekly" "$db" "$KEEP_WEEKLY"
  fi

  echo "[backup] ok $alvo_id ($(du -h "$file" | cut -f1))"
  return 0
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
  # O retrato cifrado sai junto do dump dele e não conta nas 7 cópias nem na trava de 48 h.
  _list_raw="$(rclone lsf --config /config/rclone/rclone.conf --recursive --files-only --include "*.dump.age" --include "*.retrato.age" --format "tsp" --separator "|" "$_remote_dir")" || {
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
    if ! rel_age_valido "$_rel"; then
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

    case "$_rel" in
      *.dump.age)
        _total_files=$((_total_files + 1))
        _age=$((_now_epoch - _ep))
        if [ "$_size" -gt 0 ] && [ "$_age" -lt "$REMOTE_FRESH_MAX_AGE" ]; then
          _fresh_found=1
        fi
        ;;
    esac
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

  # Retrato: sai quando venceu e nenhum dump de mesmo nome vai ficar (inclusive o que já ficou sem dump).
  _eligible="$(LC_ALL=C sort -t'|' -k1,1nr -k2,2r "$CUR_PRUNE_TMP" | awk -F'|' -v now="$_now_epoch" -v min_age="$_min_age_sec" -v keep="$REMOTE_MIN_KEEP" '
    { n = $2; sub(/.*\//, "", n) }
    n ~ /\.dump\.age$/ {
      if (!(n in ordem)) ordem[n] = ++total
      if (ordem[n] > keep && (now - $1) >= min_age) print $2
      else fica[n] = 1
      next
    }
    { sub(/\.retrato\.age$/, ".dump.age", n); quando[$2] = $1; dump_de[$2] = n }
    END { for (r in quando) if (!(dump_de[r] in fica) && (now - quando[r]) >= min_age) print r }
  ')"
  rm -f "$CUR_PRUNE_TMP"
  CUR_PRUNE_TMP=""

  if [ -z "$_eligible" ]; then
    if [ "$_total_files" -le "$REMOTE_MIN_KEEP" ]; then
      echo "[backup] retenção remota $_r_id: 0 arquivo(s) apagado(s) ($_total_files cópia(s) protegida(s))"
    else
      echo "[backup] retenção remota $_r_id: 0 arquivo(s) apagado(s)"
    fi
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

ok_count=0
local_failed=0
offsite_targets=""
_nl='
'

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
  case "$_l_tipo" in
    central) _l_id=central ;;
    familia) _l_id="${_l_sub#households/}" ;;
    *) _l_id=legado ;;
  esac
  FEITO_DUMP=""
  FEITO_ENC=""
  FEITO_RETRATO_ENC=""
  if backup_banco "$_l_tipo" "$_l_db" "$_l_sub" "$_l_id"; then
    ok_count=$((ok_count + 1))
    offsite_targets="${offsite_targets:+$offsite_targets$_nl}$_l_tipo $_l_sub $_l_id"
  else
    local_failed=$((local_failed + 1))
    add_failed_target "$_l_id"
  fi
  # Uma gravação só, depois da cifra. Vale mesmo se um passo posterior ao dump falhou: ele fica com a linha do que há.
  if [ -n "$FEITO_DUMP" ] && ! gravar_somas "$_l_sub"; then
    cleanup_partials
    echo "[backup] aviso: não consegui gravar a soma de conferência ($_l_id); o backup local vale"
    soma_failed=$((soma_failed + 1))
    add_failed_target "$_l_id"
  fi
  IFS='
'
  set -f
done
set +f
IFS="$_old_ifs"

if [ -n "$REMOTE_NORM" ]; then
  if [ "$ok_count" -gt 0 ]; then
    _o_ifs="$IFS"
    IFS='
'
    set -f
    for _ot in $offsite_targets; do
      set +f
      IFS="$_o_ifs"
      [ -n "$_ot" ] || {
        IFS='
'
        set -f
        continue
      }
      _o_tipo="${_ot%% *}"
      _o_resto="${_ot#* }"
      _o_sub="${_o_resto%% *}"
      _o_id="${_o_resto#* }"

      if [ "$_o_sub" = "." ]; then
        # Legado na raiz: copia apenas daily/ (e weekly/ se houver), sem invadir central/ nem households/ e sem poda remota (K5).
        if ! rclone copy "$DIR/offsite/daily" "$REMOTE_NORM/daily" --config /config/rclone/rclone.conf; then
          echo "[backup] ERRO: envio off-site falhou ($_o_id)"
          offsite_failed=$((offsite_failed + 1))
          add_failed_target "$_o_id"
        elif [ -d "$DIR/offsite/weekly" ] && [ -n "$(ls -A "$DIR/offsite/weekly" 2>/dev/null)" ]; then
          if ! rclone copy "$DIR/offsite/weekly" "$REMOTE_NORM/weekly" --config /config/rclone/rclone.conf; then
            echo "[backup] ERRO: envio semanal off-site falhou ($_o_id)"
            offsite_failed=$((offsite_failed + 1))
            add_failed_target "$_o_id"
          fi
        fi
      else
        # copy por subpasta validada (nunca sync/purge): só alvos com dump+cifra válidos sobem e passam por retenção.
        if ! rclone copy "$DIR/offsite/$_o_sub" "$REMOTE_NORM/$_o_sub" --config /config/rclone/rclone.conf; then
          echo "[backup] ERRO: envio off-site falhou ($_o_id); retenção remota pulada"
          offsite_failed=$((offsite_failed + 1))
          add_failed_target "$_o_id"
        else
          if ! podar_remoto "$REMOTE_NORM" "$_o_sub" "$_o_id"; then
            offsite_failed=$((offsite_failed + 1))
            add_failed_target "$_o_id"
          fi
        fi
      fi

      IFS='
'
      set -f
    done
    set +f
    IFS="$_o_ifs"

    if [ "$offsite_failed" -eq 0 ]; then
      echo "[backup] cópias cifradas enviadas para $REMOTE_NORM ($ok_count banco(s))"
      offsite=ok
    fi
  else
    offsite_failed=$((offsite_failed + 1))
  fi
fi

if [ "$local_failed" -gt 0 ]; then
  echo "[backup] ERRO: $local_failed banco(s) falharam ($ok_count concluído(s))"
  exit 1
fi

if [ "$offsite_failed" -gt 0 ]; then
  # 75 (EX_TEMPFAIL) é fixo: os códigos do próprio rclone (1 a 10) se confundiriam com os dos outros comandos.
  echo "[backup] ERRO: o envio ou a retenção off-site falhou; os backups locais estão preservados em $DIR"
  exit 75
fi

if [ "$soma_failed" -gt 0 ]; then
  echo "[backup] ERRO: faltou gravar soma de conferência; os backups locais estão preservados em $DIR"
  exit 75
fi

write_status ok
echo "[backup] ok ($ok_count banco(s))"
