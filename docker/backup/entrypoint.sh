#!/bin/sh
# Agenda o backup.sh no cron do busybox com o horário de BACKUP_CRON (padrão: 03:00 todo dia).
set -eu

# Volume ops_status (status do backup + heartbeat do worker): o worker roda como finah (uid 1001) e precisa gravar
# nele; o app lê. Se o volume nasceu por este container (dono root), passa o dono para o finah.
if [ -n "${BACKUP_STATUS_FILE:-}" ]; then
  ops_dir="$(dirname "$BACKUP_STATUS_FILE")"
  mkdir -p "$ops_dir"
  chown "${OPS_STATUS_OWNER:-1001:1001}" "$ops_dir" 2>/dev/null || echo "[backup] aviso: não consegui ajustar o dono de $ops_dir"
  chmod 755 "$ops_dir" 2>/dev/null || true
fi

# O cron não herda o ambiente do container: salva as variáveis que o backup usa.
env | grep -E '^(PG|BACKUP_|RCLONE_|TZ=)' | sed "s/'/'\\\\''/g; s/=\(.*\)/='\1'/; s/^/export /" > /etc/backup.env

echo "${BACKUP_CRON:-0 3 * * *} . /etc/backup.env && /usr/local/bin/backup.sh > /proc/1/fd/1 2>&1" > /etc/crontabs/root

echo "[backup] agendado: ${BACKUP_CRON:-0 3 * * *} (TZ=${TZ:-UTC}); destino /backups"
exec crond -f -l 8
