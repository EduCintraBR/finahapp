#!/bin/sh
# Backup do Postgres (central e cada Família): dump diário (formato custom), cópia semanal aos domingos,
# retenção por banco de BACKUP_KEEP_DAILY diários e BACKUP_KEEP_WEEKLY semanais,
# e cópia off-site opcional via rclone (RCLONE_REMOTE, ex.: "b2:finah-backups").
# A cópia off-site é SEMPRE cifrada com age para a chave pública BACKUP_AGE_RECIPIENT: o Drive/B2 só vê
# arquivos .dump.age. A chave privada fica com o dono (fora da VPS). Sem a chave pública, nada é enviado.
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
# avisa e segue); qualquer outro = sem backup confiável (o deploy para).
set -eu
# Dumps, cópias cifradas e temporários só para o root (0600); o status é liberado para leitura logo abaixo.
umask 077

BIN_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$BIN_DIR/banco-novo.sh"

STATUS_FILE="${BACKUP_STATUS_FILE:-}"
offsite=skipped
[ -n "${RCLONE_REMOTE:-}" ] && offsite=error # só vira "ok" depois do rclone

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

KEEP_DAILY="${BACKUP_KEEP_DAILY:-14}"
KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-8}"
DIR=/backups
mkdir -p "$DIR/daily" "$DIR/weekly" "$DIR/offsite/daily" "$DIR/offsite/weekly"
# Permissões explícitas a cada execução (além do umask 077): pastas 0700 e dumps/cópias/retratos 0600, só o root lê.
# Também corrige dumps antigos que nasceram 0644. Só muda permissão: nada é apagado aqui.
chmod 700 "$DIR" "$DIR/daily" "$DIR/weekly" "$DIR/offsite" "$DIR/offsite/daily" "$DIR/offsite/weekly"
find "$DIR" -type f \( -name '*.dump' -o -name '*.dump.age' -o -name '*.retrato' \) ! -perm 600 -exec chmod 600 {} +
# Sobra de backup que morreu no meio (.partial com mais de 1 dia): a retenção não olha para ela.
find "$DIR" -type f -name '*.partial' -mtime +0 -exec rm -f {} +

bancos="$(listar_bancos)"
[ -n "$bancos" ] || { echo "[backup] ERRO: nenhum banco listado"; exit 1; }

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

prune() { # prune <dir> <prefixo_banco> <quantos manter>
  ls -1t "$1"/"$2"-*.dump 2>/dev/null | tail -n "+$(($3 + 1))" | while read -r old; do
    rm -f "$old" "${old%.dump}.retrato"
    echo "[backup] removido $old"
  done
}

pruneage() { # pruneage <dir> <prefixo_banco> <quantos manter>
  ls -1t "$1"/"$2"-*.dump.age 2>/dev/null | tail -n "+$(($3 + 1))" | while read -r old; do
    rm -f "$old"
  done
}

backup_banco() { # backup_banco <db>
  db="$1"
  file="$DIR/daily/$db-$stamp.dump"
  retrato="${file%.dump}.retrato"
  if [ "$db" = "$CENTRAL_DB" ]; then
    tipo=central
    sql_retrato="$BIN_DIR/retrato-tabelas.sql"
  else
    tipo=familia
    sql_retrato="$BIN_DIR/retrato.sql"
  fi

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
    echo "[backup] aviso: não consegui gravar o retrato de $db; o ensaio deste backup vai falhar"
  fi
  # O backup nunca depende do retrato: sem a marca de dump terminado, gera de novo do jeito simples.
  if [ -f "$DUMP.ok" ]; then
    rm -f "$DUMP.ok"
  else
    rm -f "$retrato.partial"
    pg_dump --dbname="$db" --format=custom --no-owner --no-privileges --file="$file.partial"
  fi
  # Garante que o arquivo é legível pelo pg_restore antes de considerá-lo válido.
  pg_restore --list "$file.partial" > /dev/null
  # O retrato entra antes: o ensaio.sh nunca vê um dump novo ainda sem o retrato dele.
  if [ -f "$retrato.partial" ]; then
    chmod 600 "$retrato.partial"
    mv "$retrato.partial" "$retrato"
  fi
  mv "$file.partial" "$file"
  chmod 600 "$file"

  if [ "$dow" = "7" ]; then
    cp "$file" "$DIR/weekly/"
    chmod 600 "$DIR/weekly/$(basename "$file")"
    echo "[backup] cópia semanal criada ($db)"
  fi

  prune "$DIR/daily" "$db" "$KEEP_DAILY"
  prune "$DIR/weekly" "$db" "$KEEP_WEEKLY"

  if [ -n "${RCLONE_REMOTE:-}" ]; then
    enc="$DIR/offsite/daily/$(basename "$file").age"
    age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$enc.partial" "$file"
    mv "$enc.partial" "$enc"
    chmod 600 "$enc"
    if [ "$dow" = "7" ]; then
      cp "$enc" "$DIR/offsite/weekly/"
      chmod 600 "$DIR/offsite/weekly/$(basename "$enc")"
    fi
    pruneage "$DIR/offsite/daily" "$db" "$KEEP_DAILY"
    pruneage "$DIR/offsite/weekly" "$db" "$KEEP_WEEKLY"
  fi

  echo "[backup] ok $db ($(du -h "$file" | cut -f1))"
}

count=0
for db in $bancos; do
  backup_banco "$db"
  count=$((count + 1))
done

if [ -n "${RCLONE_REMOTE:-}" ]; then
  # copy (não sync): um disco local vazio nunca apaga os backups remotos. Só a pasta cifrada sai.
  # 75 (EX_TEMPFAIL) é fixo: os códigos do próprio rclone (1 a 10) se confundiriam com os dos outros comandos.
  if ! rclone copy "$DIR/offsite" "$RCLONE_REMOTE" --config /config/rclone/rclone.conf; then
    echo "[backup] ERRO: o envio off-site falhou; os backups locais estão em $DIR/daily"
    exit 75
  fi
  echo "[backup] cópias cifradas enviadas para $RCLONE_REMOTE ($count banco(s))"
  offsite=ok
fi

write_status ok
echo "[backup] ok ($count banco(s))"
