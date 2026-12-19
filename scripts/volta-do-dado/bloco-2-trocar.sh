# Antes de colar: export CONFIRMO='<nome do banco em uso, igual ao do bloco 0>'
set -u
export LC_ALL=C
APP=/opt/finah
E=/var/lib/finah-deploy

para() { echo "PAROU: $*"; exit 1; }
cd "$APP" || para "não achei $APP"
dc() { timeout 120 docker compose "$@" </dev/null 2>/dev/null; }
psql_db() { dc exec -T db sh -c 'psql -X -q -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "$2"' sh "$@"; }
sobe() { dc up -d --no-build --no-deps app worker backup >/dev/null; echo "app, worker e backup mandados subir de novo."; }

echo "Volta do dado, bloco 2 (troca por renomear): $(date '+%d/%m/%Y %H:%M:%S')"
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco em uso é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
NOVO="${DB}_volta"
VELHO="${DB}_antes_volta_$(date +%Y%m%d%H%M)"
existe() { [ "$(psql_db postgres "select count(*) from pg_database where datname = '$1'")" = 1 ]; }

h="$(TZ=America/Sao_Paulo date +%H%M)"
if [ "$h" -ge 2230 ] || [ "$h" -le 30 ] || { [ "$h" -ge 0115 ] && [ "$h" -le 0330 ]; }; then para "agora é $h: janela da geração diária (00h05) ou da cópia das 03h; espere"; fi
case "$NOVO $VELHO" in *finah_ensaio* | *finah_restore* | *hh_*) para "nome proibido" ;; esac
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não troque o banco (chame o DevOps)"
done
existe "$DB" || para "não achei o banco em uso"
existe "$NOVO" || para "não achei $NOVO: rode o bloco 1 antes"
existe "$VELHO" && para "já existe $VELHO"

echo "== Conferindo as duas cópias protegidas em /backups/volta (o bloco 1b tem de ter rodado)"
dc exec -T backup sh -c '
  n=0
  for f in /backups/volta/finah-*.dump; do
    [ -f "$f" ] || continue
    [ -f "${f%.dump}.retrato" ] || exit 3
    pg_restore --list "$f" >/dev/null 2>&1 || exit 4
    n=$((n + 1))
  done
  [ "$n" -ge 2 ]' || para "não achei as duas cópias (com .retrato, abrindo) em /backups/volta: rode o bloco 1b antes; nada mudou"

echo "== Parando app, worker e backup (o app fica fora do ar até o bloco 3)"
dc stop app worker backup >/dev/null
parados() {
  local ps s
  ps="$(dc ps -a --format '{{.Service}}|{{.State}}')" || return 1
  for s in app worker backup; do
    printf '%s\n' "$ps" | grep -qx "$s|exited" || return 1
  done
}
parados || { sobe; para "não consegui confirmar que app, worker e backup pararam; nada foi renomeado"; }

echo "== Conferindo zero conexões nos dois bancos"
n=1
for i in $(seq 1 20); do
  n="$(psql_db postgres "select count(*) from pg_stat_activity where backend_type = 'client backend' and datname in ('$DB', '$NOVO')")"
  [ "$n" = 0 ] && break
  sleep 1
done
[ "$n" = 0 ] || { sobe; para "ainda há conexões abertas ($n); nada foi renomeado"; }

echo "== Renomeando (uma transação só: ou troca tudo, ou nada)"
# Os nomes e o fechamento do acesso vão juntos. O resultado é decidido pelos nomes LIDOS depois, não pelo código de saída
# (o timeout pode cortar a resposta com a troca já feita).
psql_db postgres "begin; alter database \"$DB\" rename to \"$VELHO\"; alter database \"$NOVO\" rename to \"$DB\"; revoke connect on database \"$VELHO\" from public, finah_app, finah_provisioner; commit;" >/dev/null || true
if existe "$DB" && existe "$VELHO" && ! existe "$NOVO"; then
  :
elif existe "$DB" && existe "$NOVO" && ! existe "$VELHO"; then
  sobe
  para "a troca não aconteceu (nada mudou: o banco em uso segue com o nome de sempre)"
else
  para "não consegui ler os nomes depois da troca. App, worker e backup seguem parados. Chame o DevOps agora, antes de qualquer outro comando (banco antigo: $VELHO)"
fi
# Acesso do guardado: ninguém além do superusuário (nem papel do app, nem PUBLIC). Leitura que falha = NÃO OK.
fechado="$(psql_db postgres "select (not has_database_privilege('finah_app', '$VELHO', 'connect')) and (not has_database_privilege('finah_provisioner', '$VELHO', 'connect')) and not exists (select 1 from pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where d.datname = '$VELHO' and a.grantee = 0 and a.privilege_type = 'CONNECT')")"
[ "$fechado" = t ] || para "NÃO consegui confirmar o acesso fechado ao banco guardado $VELHO. App, worker e backup seguem parados. Chame o DevOps antes do bloco 3"
echo "OK      acesso ao banco guardado fechado"
echo "TROCOU. O banco antigo ficou guardado como: $VELHO (anote este nome; NÃO apague)."
echo "App, worker e backup seguem PARADOS. Próximo: bloco 3 (migrate, conferências e subir)."
