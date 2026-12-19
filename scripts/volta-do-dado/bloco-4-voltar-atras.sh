# Antes de colar: export VELHO='<nome que o bloco 2 mostrou, ex.: ..._antes_volta_AAAAMMDDHHMM>'
set -u
export LC_ALL=C
APP=/opt/finah

bons=0
ruins=0
bom() { bons=$((bons + 1)); echo "OK      $*"; }
ruim() { ruins=$((ruins + 1)); echo "NÃO OK  $*"; }
para() { echo "PAROU: $*"; exit 1; }

cd "$APP" || para "não achei $APP"
dc() { timeout 120 docker compose "$@" </dev/null 2>/dev/null; }
psql_db() { dc exec -T db sh -c 'psql -X -q -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "$2"' sh "$@"; }
sobe() { dc up -d --no-build --no-deps app worker backup >/dev/null; echo "app, worker e backup mandados subir de novo."; }
existe() { [ "$(psql_db postgres "select count(*) from pg_database where datname = '$1'")" = 1 ]; }

echo "Volta do dado, bloco 4 (voltar atrás: devolve o banco antigo): $(date '+%d/%m/%Y %H:%M:%S')"
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco ilegível" ;; esac
VELHO="${VELHO:-}"
[[ "$VELHO" =~ ^${DB}_antes_volta_[0-9]{12}$ ]] || para "VELHO inválido: use o nome que o bloco 2 mostrou"
FALHOU="${DB}_falhou_$(date +%Y%m%d%H%M)"
case "$FALHOU" in *finah_ensaio* | *finah_restore* | *hh_*) para "nome proibido" ;; esac
existe "$VELHO" || para "não achei $VELHO: nada a devolver (chame o DevOps)"
existe "$DB" || para "não achei o banco em uso"
existe "$FALHOU" && para "já existe $FALHOU"

echo "== Parando app, worker e backup"
dc stop app worker backup >/dev/null
em_pe="$(dc ps --format '{{.Service}}|{{.State}}' | grep -E '^(app|worker|backup)\|running' || true)"
[ -z "$em_pe" ] || para "algum serviço não parou ($em_pe); nada foi renomeado"

echo "== Conferindo zero conexões"
n=1
for i in $(seq 1 20); do
  n="$(psql_db postgres "select count(*) from pg_stat_activity where backend_type = 'client backend' and datname in ('$DB', '$VELHO')")"
  [ "$n" = 0 ] && break
  sleep 1
done
[ "$n" = 0 ] || para "ainda há conexões abertas ($n); nada foi renomeado; app/worker/backup seguem parados"

echo "== Renomeando de volta"
psql_db postgres "alter database \"$DB\" rename to \"$FALHOU\"" >/dev/null || para "não consegui renomear o banco novo; nada mudou; serviços seguem parados"
if ! psql_db postgres "alter database \"$VELHO\" rename to \"$DB\"" >/dev/null; then
  psql_db postgres "alter database \"$FALHOU\" rename to \"$DB\"" >/dev/null || para "A SEGUNDA TROCA FALHOU e não consegui desfazer a primeira. Chame o DevOps agora (banco novo: $FALHOU, banco antigo: $VELHO)"
  para "a segunda troca falhou; desfiz a primeira. Chame o DevOps"
fi
existe "$DB" && existe "$FALHOU" && ! existe "$VELHO" && bom "nomes conferidos: o antigo voltou a ser o banco em uso; o que falhou ficou como $FALHOU" || para "nomes inesperados: chame o DevOps antes de qualquer comando"

# O acesso acompanha o banco: o que falhou fecha; o antigo foi fechado no bloco 2 e o migrate (papéis) reabre.
psql_db postgres "revoke connect on database \"$FALHOU\" from public, finah_app, finah_provisioner" >/dev/null && bom "acesso ao banco que falhou fechado" || ruim "NÃO consegui fechar o acesso a $FALHOU"

echo "== migrate no banco antigo (refaz o acesso do app; sem ele o app fica fora do ar)"
umask 077
log="${HOME:-/root}/finah-volta-migrate-volta.log"
: >"$log"
code=0
docker compose run --rm --no-deps -T migrate >"$log" 2>&1 </dev/null || code=$?
if [ "$code" != 0 ]; then
  echo "PAROU: migrate saiu com $code. App, worker e backup seguem PARADOS. Chame o DevOps agora (log só no servidor: $log)."
  exit 1
fi
bom "migrate saiu com 0"

echo "== Subindo"
sobe
HTTP=""
for i in $(seq 1 90); do
  HTTP="$(timeout 15 curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:3000/api/health </dev/null 2>/dev/null)"
  [ "$HTTP" = 200 ] && break
  sleep 2
done
[ "$HTTP" = 200 ] && bom "health respondeu 200" || ruim "health respondeu '${HTTP:-sem resposta}'"
PS="$(dc ps -a --format '{{.Service}}|{{.State}}|{{.Health}}')"
for s in app db worker backup; do
  L="$(printf '%s\n' "$PS" | grep "^$s|" | head -n 1)"
  estado="$(printf '%s' "$L" | cut -d'|' -f2)"
  saude="$(printf '%s' "$L" | cut -d'|' -f3)"
  if [ "$estado" = running ] && { [ -z "$saude" ] || [ "$saude" = healthy ]; }; then bom "$s: no ar (${saude:-sem teste de saúde})"; else ruim "$s: ${estado:-não encontrado} ${saude} (se ainda iniciando, rode o bloco 0 em 1 minuto)"; fi
done
echo
echo "$bons OK, $ruins NÃO OK. Banco que falhou guardado como $FALHOU (não apague sem ordem do CEO)."
