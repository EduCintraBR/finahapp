#!/usr/bin/env bash
# Backup antes do deploy de produção, com a saída resumida.
# O deploy.yml manda este arquivo por SSH: ssh vps "bash -s -- <app_dir>" < scripts/backup-deploy.sh
#
# O log do GitHub Actions é público. Daqui só saem: a linha de total do backup.sh, o código e avisos fixos deste arquivo.
# É uma lista do que pode sair: linha nova ou desconhecida não aparece. A saída completa (normal e de erro) vai para o
# registro do contêiner backup, como no backup da noite.
#
# Código de saída: o mesmo do backup.sh (0 segue; 75 = só o envio da cópia externa falhou; qualquer outro para o deploy).
set -euo pipefail

APP_DIR="${1:?uso: backup-deploy.sh <app_dir>}"

# Roda dentro do contêiner, em sh simples (sem pipefail): o código do backup.sh sai pelo descritor 4, não pelo tee.
# Se o registro do contêiner não aceitar a escrita, o backup segue e o código continua o dele.
# shellcheck disable=SC2016 # expande só dentro do contêiner
NO_CONTEINER='
exec 3>&1
code="$({ { backup.sh 2>&1; echo "$?" >&4; } | tee -a /proc/1/fd/1 >&3 2>/dev/null; } 4>&1)"
exit "${code:-1}"
'

code=0
# </dev/null: o script chega pela entrada padrão (bash -s), e o exec leria o resto dele.
saida="$({ cd "$APP_DIR" && docker compose exec -T backup sh -c "$NO_CONTEINER"; } 2>&1 </dev/null)" || code=$?

case "$code" in
  0) total='\[backup\] ok \([0-9]+ banco\(s\)\)' ;;
  *) total='\[backup\] ERRO: [0-9]+ banco\(s\) falharam \([0-9]+ concluído\(s\)\)' ;;
esac

if [ "$code" -eq 75 ]; then
  echo '[backup] só o envio da cópia externa falhou'
else
  # A linha inteira tem de bater (-x).
  grep -xE "$total" <<<"$saida" | tail -n 1 || echo '[backup] saída não reconhecida'
fi
echo "[backup] código $code"
case "$code" in
  0) ;;
  # Com 75 o deploy segue e pode trocar o contêiner; nos outros códigos ele para antes disso.
  75) echo '[backup] detalhes no registro do contêiner backup, que recomeça do zero se a publicação trocar o contêiner' ;;
  *) echo '[backup] detalhes só no servidor, no registro do contêiner backup' ;;
esac
exit "$code"
