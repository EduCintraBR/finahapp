#!/bin/sh
# Agenda no cron do busybox o backup.sh (BACKUP_CRON, padrão: 03:00 todo dia) e o ensaio.sh (todo dia 1 às 04:30,
# longe do backup e da geração das 00:05).
set -eu

# Tudo o que este container cria nasce só para o root (/etc/backup.env tem PGPASSWORD; os dumps herdam pelo cron).
umask 077

# Volume ops_status: raiz e /ops-status/backup são do root; /ops-status/worker é do finah (uid 1001), que grava o
# heartbeat. O worker não consegue escrever onde o backup (root) grava. 0755: o app (só leitura) lê as duas.
if [ -n "${BACKUP_STATUS_FILE:-}" ]; then
  backup_dir="$(dirname "$BACKUP_STATUS_FILE")" # /ops-status/backup
  ops_root="$(dirname "$backup_dir")"           # /ops-status
  mkdir -p "$backup_dir" "$ops_root/worker"
  chown root:root "$ops_root" "$backup_dir" && chmod 755 "$ops_root" "$backup_dir"
  chown -h "${OPS_STATUS_WORKER_OWNER:-1001:1001}" "$ops_root/worker" && chmod 755 "$ops_root/worker" \
    || echo "[backup] aviso: não consegui ajustar $ops_root/worker"

  # O provisioner grava o próprio sinal de vida; o app precisa apenas lê-lo.
  # Ajusta só a pasta, inclusive em volumes existentes, preservando o último sinal.
  provisioner_dir="$ops_root/provisioner"
  {
    [ ! -L "$provisioner_dir" ] && mkdir -p "$provisioner_dir" &&
      chmod 755 "$provisioner_dir" && chown -h 1002:1002 "$provisioner_dir"
  } || echo "[backup] aviso: não consegui preparar a pasta de estado do provisioner" >&2
fi

# O cron não herda o ambiente do container: salva as variáveis que o backup usa (0600 pelo umask).
env | grep -E '^(PG|BACKUP_|RCLONE_|REMOTE_RETENTION_|TZ=)' | sed "s/'/'\\\\''/g; s/=\(.*\)/='\1'/; s/^/export /" > /etc/backup.env

{
  echo "${BACKUP_CRON:-0 3 * * *} . /etc/backup.env && /usr/local/bin/backup.sh > /proc/1/fd/1 2>&1"
  echo "30 4 1 * * . /etc/backup.env && /usr/local/bin/ensaio.sh > /proc/1/fd/1 2>&1"
} > /etc/crontabs/root

echo "[backup] agendado: ${BACKUP_CRON:-0 3 * * *} (TZ=${TZ:-UTC}); destino /backups"
exec crond -f -l 8
