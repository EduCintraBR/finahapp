# Antes de colar: export ARQ='<o mesmo arquivo .dump do bloco 1>'
# 1) protege a cópia da ordem e o .retrato dela; 2) faz uma cópia nova do banco EM USO (o que está com erro); 3) protege a cópia nova.
# A cópia da ordem é protegida ANTES do backup: a limpeza automática do backup guarda por quantidade e poderia apagá-la.
# Só rode uma vez, com o bloco 1 em OK, fora das janelas de 00h05 e 03h (22h30 a 00h30 e 01h15 a 03h30).
set -u
export LC_ALL=C
APP=/opt/finah
ARQ="${ARQ:-}"
cd "$APP" || { echo "PAROU: não achei $APP"; exit 1; }
h="$(TZ=America/Sao_Paulo date +%H%M)"
if [ "$h" -ge 2230 ] || [ "$h" -le 30 ] || { [ "$h" -ge 0115 ] && [ "$h" -le 0330 ]; }; then echo "PAROU: agora é $h; janela da geração diária ou da cópia das 03h. Espere."; exit 1; fi
echo "Volta do dado, bloco 1b (proteção das cópias + backup do banco com erro): $(date '+%d/%m/%Y %H:%M:%S')"
umask 077

# Mesmo texto nas duas passagens: $1 = modo (ordem | nova), $2 = ARQ, $3 = início do backup (só no modo nova).
proteger() {
  docker compose exec -T backup sh -s -- "$1" "$ARQ" "${2:-0}" <<'EOS'
set -eu
umask 077
fail() { echo "NÃO OK  $*"; exit 1; }
modo="${1:-}"
arq="${2:-}"
inicio="${3:-0}"
case "$arq" in */* | *..* | *' '*) fail "nome de arquivo inválido" ;; finah-*.dump) ;; *) fail "ARQ inválido (finah-AAAA....dump)" ;; esac
if [ "$modo" = ordem ]; then
  f="/backups/daily/$arq"
  [ -f "$f" ] || fail "a cópia da ordem não está em /backups/daily"
else
  f="$(ls -1t /backups/daily/finah-*.dump | head -n 1)"
  [ -n "$f" ] && [ "$(stat -c %Y "$f")" -ge "$inicio" ] || fail "não achei o backup que acabou de ser feito"
fi
r="${f%.dump}.retrato"
[ -f "$r" ] || fail "$(basename "$f") não tem .retrato: não dá para conferir a volta"
pg_restore --list "$f" >/dev/null 2>&1 || fail "$(basename "$f") não abre (pg_restore --list)"
# Fora de daily/ e weekly/: a limpeza automática (por quantidade de arquivos) não alcança esta pasta.
mkdir -p /backups/volta
chmod 700 /backups/volta
cp -p "$f" /backups/volta/ && cp -p "$r" /backups/volta/ || fail "não consegui copiar para /backups/volta"
chown root:root "/backups/volta/$(basename "$f")" "/backups/volta/$(basename "$r")"
chmod 600 "/backups/volta/$(basename "$f")" "/backups/volta/$(basename "$r")"
cmp -s "$f" "/backups/volta/$(basename "$f")" && cmp -s "$r" "/backups/volta/$(basename "$r")" || fail "a cópia em /backups/volta não é igual à original"
echo "OK      protegida em /backups/volta: $(basename "$f") e o .retrato (0600, root)"
EOS
}

echo "== 1. Protegendo a cópia da ordem"
proteger ordem || { echo "PAROU: nada mudou no banco em uso."; exit 1; }

echo "== 2. Backup do banco em uso"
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

echo "== 3. Protegendo a cópia nova"
proteger nova "$inicio" || { echo "PAROU: a cópia nova não ficou protegida."; exit 1; }
echo "OK      copias em /backups/volta:"
docker compose exec -T backup sh -c 'ls -l /backups/volta | awk "NR > 1 { print \"        \" \$5 \" bytes  \" \$9 }"'
echo "PRONTO  anote os dois nomes; o CEO decide a data para apagar."
