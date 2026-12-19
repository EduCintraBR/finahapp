# Antes de colar: export ARQ='<o mesmo arquivo .dump do bloco 1>'
# Uma cópia nova do banco EM USO (o que está com erro) e proteção das duas cópias que a volta usa.
# Só rode uma vez, com o bloco 1 em OK, fora das janelas de 00h05 e 03h.
set -u
export LC_ALL=C
APP=/opt/finah
ARQ="${ARQ:-}"
cd "$APP" || { echo "PAROU: não achei $APP"; exit 1; }
h="$(TZ=America/Sao_Paulo date +%H%M)"
if { [ "$h" -ge 0 ] && [ "$h" -le 30 ]; } || { [ "$h" -ge 0245 ] && [ "$h" -le 0330 ]; }; then echo "PAROU: agora é $h; janela da geração diária ou da cópia das 03h. Espere."; exit 1; fi
echo "Volta do dado, bloco 1b (backup do banco com erro + proteção das cópias): $(date '+%d/%m/%Y %H:%M:%S')"
umask 077
log="${HOME:-/root}/finah-volta-backup-atual.log"
: >"$log"
inicio="$(date +%s)"
code=0
timeout 1200 docker compose exec -T backup backup.sh >"$log" 2>&1 </dev/null || code=$?
case "$code" in
  0) echo "OK      backup do banco em uso terminou com código 0" ;;
  75) echo "AVISO   cópia local feita e validada; só o envio ao Drive falhou (código 75). A volta usa a cópia local: pode seguir, mas avise o CEO." ;;
  *) echo "PAROU: backup saiu com código $code. Não repita em seguida: mande só este texto ao DevOps (log só no servidor: $log)"; exit 1 ;;
esac

docker compose exec -T backup sh -s -- "$ARQ" "$inicio" <<'EOS'
set -eu
umask 077
fail() { echo "NÃO OK  $*"; exit 1; }
arq="${1:-}"
inicio="${2:-0}"
case "$arq" in */* | *..* | *' '*) fail "nome de arquivo inválido" ;; finah-*.dump) ;; *) fail "ARQ inválido (finah-AAAA....dump)" ;; esac
usada="/backups/daily/$arq"
[ -f "$usada" ] || fail "a cópia da ordem não está em /backups/daily"
atual="$(ls -1t /backups/daily/finah-*.dump | head -n 1)"
[ -n "$atual" ] && [ "$(stat -c %Y "$atual")" -ge "$inicio" ] || fail "não achei o backup que acabou de ser feito"
for f in "$atual" "$usada"; do pg_restore --list "$f" >/dev/null 2>&1 || fail "$(basename "$f") não abre (pg_restore --list)"; done
# Fora de daily/ e weekly/: a limpeza automática (por quantidade de arquivos) não alcança esta pasta.
mkdir -p /backups/volta
chmod 700 /backups/volta
for f in "$atual" "$usada"; do
  cp -p "$f" /backups/volta/
  [ ! -f "${f%.dump}.retrato" ] || cp -p "${f%.dump}.retrato" /backups/volta/
done
chown -R root:root /backups/volta
chmod 600 /backups/volta/*
echo "OK      copias protegidas em /backups/volta (0600, root, fora da limpeza automática):"
ls -l /backups/volta | awk 'NR > 1 { print "        " $5 " bytes  " $9 }'
echo "PRONTO  anote os dois nomes; o CEO decide a data para apagar."
EOS
