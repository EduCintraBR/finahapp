set -u
export LC_ALL=C
APP=/opt/finah
cd "$APP" || { echo "PAROU: não achei $APP"; exit 1; }
h="$(TZ=America/Sao_Paulo date +%H%M)"
if { [ "$h" -ge 0 ] && [ "$h" -le 30 ]; } || { [ "$h" -ge 0245 ] && [ "$h" -le 0330 ]; }; then echo "PAROU: agora é $h; janela da geração diária ou da cópia das 03h. Espere."; exit 1; fi
echo "Volta do dado, bloco 5 (UMA cópia nova do estado conferido; não repita): $(date '+%d/%m/%Y %H:%M:%S')"
umask 077
log="${HOME:-/root}/finah-volta-backup.log"
: >"$log"
code=0
timeout 1200 docker compose exec -T backup backup.sh >"$log" 2>&1 </dev/null || code=$?
case "$code" in
  0) echo "OK      backup terminou com código 0" ;;
  75) echo "AVISO   cópia local feita e validada; só o envio ao Drive falhou (código 75). Avise o CEO." ;;
  *) echo "NÃO OK  backup saiu com código $code. Não repita em seguida: mande só este texto ao DevOps (log só no servidor: $log)" ;;
esac
