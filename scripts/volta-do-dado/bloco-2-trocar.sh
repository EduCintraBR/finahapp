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
if { [ "$h" -ge 0 ] && [ "$h" -le 30 ]; } || { [ "$h" -ge 0245 ] && [ "$h" -le 0330 ]; }; then para "agora é $h: janela da geração diária (00h05) ou da cópia das 03h; espere"; fi
case "$NOVO $VELHO" in *finah_ensaio* | *finah_restore* | *hh_*) para "nome proibido" ;; esac
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não troque o banco (chame o DevOps)"
done
existe "$DB" || para "não achei o banco em uso"
existe "$NOVO" || para "não achei $NOVO: rode o bloco 1 antes"
existe "$VELHO" && para "já existe $VELHO"

echo "== Parando app, worker e backup (o app fica fora do ar até o bloco 3)"
dc stop app worker backup >/dev/null
em_pe="$(dc ps --format '{{.Service}}|{{.State}}' | grep -E '^(app|worker|backup)\|running' || true)"
[ -z "$em_pe" ] || { sobe; para "algum serviço não parou ($em_pe); nada foi renomeado"; }

echo "== Conferindo zero conexões nos dois bancos"
n=1
for i in $(seq 1 20); do
  n="$(psql_db postgres "select count(*) from pg_stat_activity where backend_type = 'client backend' and datname in ('$DB', '$NOVO')")"
  [ "$n" = 0 ] && break
  sleep 1
done
[ "$n" = 0 ] || { sobe; para "ainda há conexões abertas ($n); nada foi renomeado"; }

echo "== Renomeando"
if ! psql_db postgres "alter database \"$DB\" rename to \"$VELHO\"" >/dev/null; then
  sobe
  para "não consegui renomear o banco em uso; nada mudou"
fi
if ! psql_db postgres "alter database \"$NOVO\" rename to \"$DB\"" >/dev/null; then
  if psql_db postgres "alter database \"$VELHO\" rename to \"$DB\"" >/dev/null; then
    sobe
    para "a segunda troca falhou; DESFIZ a primeira: o banco em uso voltou ao nome de sempre"
  fi
  para "AS DUAS TROCAS FALHARAM e não consegui desfazer. App, worker e backup seguem parados. Chame o DevOps agora; o banco antigo está como $VELHO"
fi

existe "$DB" && existe "$VELHO" && ! existe "$NOVO" || para "os nomes não ficaram como esperado; chame o DevOps antes de qualquer outro comando"
# O acesso acompanha o banco, não o nome: o guardado fecha para todos (só o superusuário entra).
psql_db postgres "revoke connect on database \"$VELHO\" from public, finah_app, finah_provisioner" >/dev/null ||
  para "NÃO consegui fechar o acesso ao banco guardado $VELHO. App, worker e backup seguem parados. Chame o DevOps antes do bloco 3"
echo "OK      acesso ao banco guardado fechado"
echo "TROCOU. O banco antigo ficou guardado como: $VELHO (anote este nome; NÃO apague)."
echo "App, worker e backup seguem PARADOS. Próximo: bloco 3 (migrate, conferências e subir)."
