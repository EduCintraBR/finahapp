# Antes de colar:
#   export VELHO='<nome que o bloco 2 mostrou, ex.: ..._antes_volta_AAAAMMDDHHMM>'
#   export MIG='<número de migrações que o banco antigo tem (13 antes da 0013, 14 se já a tinha)>'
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
MIG="${MIG:-}"
case "$MIG" in '' | *[!0-9]*) para "defina MIG (número de migrações do banco antigo que volta)" ;; esac
[[ "$VELHO" =~ ^${DB}_antes_volta_[0-9]{12}$ ]] || para "VELHO inválido: use o nome que o bloco 2 mostrou"
FALHOU="${DB}_falhou_$(date +%Y%m%d%H%M)"
case "$FALHOU" in *finah_ensaio* | *finah_restore* | *hh_*) para "nome proibido" ;; esac
existe "$VELHO" || para "não achei $VELHO: nada a devolver (chame o DevOps)"
existe "$DB" || para "não achei o banco em uso"
existe "$FALHOU" && para "já existe $FALHOU"

echo "== Parando app, worker e backup"
dc stop app worker backup >/dev/null
ps="$(dc ps -a --format '{{.Service}}|{{.State}}')" || para "não consegui ler o estado dos serviços; nada foi renomeado"
for s in app worker backup; do
  printf '%s\n' "$ps" | grep -qx "$s|exited" || para "não consegui confirmar que $s parou; nada foi renomeado"
done

echo "== Conferindo zero conexões"
n=1
for i in $(seq 1 20); do
  n="$(psql_db postgres "select count(*) from pg_stat_activity where backend_type = 'client backend' and datname in ('$DB', '$VELHO')")"
  [ "$n" = 0 ] && break
  sleep 1
done
[ "$n" = 0 ] || para "ainda há conexões abertas ($n); nada foi renomeado; app/worker/backup seguem parados"

echo "== Senhas, autenticadores e sessões: leva para o banco antigo o que mudou no banco novo (antes de trocar os nomes)"
# Numa transação só; nenhum valor sai na tela. Só leva se o banco novo chegou a subir as sessões; se o banco novo nunca esteve
# no ar, não muda nada. Usuários diferentes com o banco novo usado, ou leitura que falha: nada muda e os nomes ficam como estão.
docker compose exec -T db sh -s -- "$DB" "$VELHO" volta <<'EOS'
# PROPOSTA da Cibersecurity para os blocos 3 e 4 (INTERNO). Só roda dentro do contêiner db, com app, worker e backup parados:
#   docker compose exec -T db sh -s -- <origem> <destino> <modo> <<'EOS' ... EOS
# Modos (nenhum valor sai na tela; nada vai em argumento; tudo numa transação só: erro = nada muda):
#   igual  exige senhas, autenticador e códigos iguais nos dois; ajusta o último código e sobe as sessões
#   levar  (só com decisão escrita do CEO) copia senhas, autenticador e códigos da origem para o destino, ajusta e sobe
#   volta  (bloco 4) origem = banco novo, destino = banco antigo. Se o novo esteve no ar (alguma sessão acima da do antigo), faz
#          o mesmo que "levar"; senão não muda nada, mesmo com lista de usuários diferente
set -eu
fail() { echo "NÃO OK  $*"; exit 1; }
origem="${1:-}"; destino="${2:-}"; modo="${3:-}"
for d in "$origem" "$destino"; do case "$d" in '' | *[!a-z0-9_]*) fail "nome de banco inválido" ;; esac; done
[ "$origem" != "$destino" ] || fail "origem e destino são o mesmo banco"
case "$modo" in igual | levar | volta) ;; *) fail "modo inválido" ;; esac
# panic: nem o registro do servidor guarda linha de erro com valor.
export PGOPTIONS='-c log_min_messages=panic -c log_min_error_statement=panic'
C=password_hash,totp_secret,totp_pending_secret,totp_enabled_at,recovery_code_hashes,pending_recovery_code_hashes
sql() { psql -X -q -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$@"; }
if saida="$({
  echo "begin;"
  echo "lock table public.users in exclusive mode;"
  echo "create temp table o on commit drop as select id, $C, totp_last_step, session_version from public.users with no data;"
  echo "copy o (id, $C, totp_last_step, session_version) from stdin;"
  # Leitura com falha manda uma linha inválida: o copy recusa e a transação inteira cai.
  sql -d "$origem" -c "copy (select id, $C, totp_last_step, session_version from public.users) to stdout" 2>/dev/null || echo leitura-falhou
  echo '\.'
  cat <<SQL
do \$\$
declare so int; sd int; dif int;
begin
  if (select count(*) from o) = 0 then raise exception 'P1'; end if;
  -- volta: o bloco 3 sobe a sessão de todos; ninguém acima = o banco novo nunca esteve no ar, nada a levar (vem antes de comparar a lista).
  if '$modo' = 'volta' and not exists (select 1 from o join public.users u using (id) where o.session_version > u.session_version) then return; end if;
  if exists (select 1 from o full join public.users u using (id) where o.password_hash is null or u.password_hash is null) then raise exception 'P2'; end if;
  select max(session_version) into so from o;
  select max(session_version) into sd from public.users;
  select count(*) into dif from o join public.users u using (id)
    where (o.password_hash, o.totp_secret, o.totp_pending_secret, o.totp_enabled_at, o.recovery_code_hashes, o.pending_recovery_code_hashes)
      is distinct from (u.password_hash, u.totp_secret, u.totp_pending_secret, u.totp_enabled_at, u.recovery_code_hashes, u.pending_recovery_code_hashes);
  if '$modo' = 'igual' and dif > 0 then raise exception 'P3'; end if;
  update public.users u set password_hash = o.password_hash, totp_secret = o.totp_secret, totp_pending_secret = o.totp_pending_secret,
    totp_enabled_at = o.totp_enabled_at, recovery_code_hashes = o.recovery_code_hashes, pending_recovery_code_hashes = o.pending_recovery_code_hashes,
    totp_last_step = greatest(o.totp_last_step, u.totp_last_step), session_version = greatest(so, sd) + 1
    from o where o.id = u.id;
end \$\$;
select 'FEITO';
commit;
SQL
} | sql -d "$destino" 2>/dev/null)" && [ "$saida" = FEITO ]; then
  echo "OK      acesso conferido (modo $modo)"
else
  fail "acesso: usuários ou credenciais diferentes, ou erro de leitura; nada mudou (modo $modo)"
fi
EOS
if [ $? != 0 ]; then
  para "o passo de acesso recusou; NADA foi renomeado. App, worker e backup seguem parados. O CEO decide. Não suba o banco novo; se for repetir, repita este bloco 4."
fi

echo "== Renomeando de volta (uma transação só: os nomes, o fechamento do que falhou e o acesso do antigo)"
# O CONNECT do antigo foi tirado no bloco 2 e volta aqui, só para os dois papéis do app (nunca PUBLIC, nunca "all").
# O resultado é decidido pelos nomes e acessos LIDOS depois, não pelo código de saída.
psql_db postgres "begin; alter database \"$DB\" rename to \"$FALHOU\"; alter database \"$VELHO\" rename to \"$DB\"; revoke connect on database \"$FALHOU\" from public, finah_app, finah_provisioner; grant connect on database \"$DB\" to finah_app, finah_provisioner; commit;" >/dev/null || true
if existe "$DB" && existe "$FALHOU" && ! existe "$VELHO"; then
  bom "nomes conferidos: o antigo voltou a ser o banco em uso; o que falhou ficou como $FALHOU"
elif existe "$DB" && existe "$VELHO" && ! existe "$FALHOU"; then
  para "a troca não aconteceu (nomes como estavam). App, worker e backup seguem parados. A senha e as sessões já foram levadas ao banco antigo: NÃO suba o banco novo; repita este bloco 4 ou chame o DevOps."
else
  para "não consegui ler os nomes depois da troca. App, worker e backup seguem parados. Chame o DevOps antes de qualquer comando. NÃO suba o banco novo."
fi
acessos="$(psql_db postgres "select (has_database_privilege('finah_app', '$DB', 'connect') and has_database_privilege('finah_provisioner', '$DB', 'connect') and not has_database_privilege('finah_app', '$FALHOU', 'connect') and not has_database_privilege('finah_provisioner', '$FALHOU', 'connect') and not exists (select 1 from pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where d.datname in ('$DB', '$FALHOU') and a.grantee = 0 and a.privilege_type = 'CONNECT'))")"
if [ "$acessos" = t ]; then
  bom "acessos conferidos: os dois papéis entram no antigo, nenhum entra no que falhou, PUBLIC sem acesso"
else
  para "NÃO consegui confirmar os acessos dos dois bancos. App, worker e backup seguem parados. Chame o DevOps antes de qualquer comando."
fi
n="$(psql_db "$DB" "select count(*) from drizzle.__drizzle_migrations")"
[ "$n" = "$MIG" ] && bom "migrações do banco antigo: $n de $MIG" || ruim "migrações do banco antigo: '$n' (esperado $MIG). O app sobe mesmo assim: é o banco que já estava em uso; avise o DevOps"

echo "== Subindo"
sobe
HTTP=""
for i in $(seq 1 90); do
  HTTP="$(timeout 15 curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:3000/api/health </dev/null 2>/dev/null)"
  [ "$HTTP" = 200 ] && break
  sleep 2
done
[ "$HTTP" = 200 ] && bom "health respondeu 200" || ruim "health respondeu '${HTTP:-sem resposta}'"
# Contêineres saudáveis (até 3 minutos: app e worker levam ~90 s para ficar healthy)
for i in $(seq 1 36); do
  PS="$(dc ps -a --format '{{.Service}}|{{.State}}|{{.Health}}')"
  tudo=1
  for s in app db worker backup; do
    L="$(printf '%s\n' "$PS" | grep "^$s|" | head -n 1)"
    estado="$(printf '%s' "$L" | cut -d'|' -f2)"
    saude="$(printf '%s' "$L" | cut -d'|' -f3)"
    { [ "$estado" = running ] && { [ -z "$saude" ] || [ "$saude" = healthy ]; }; } || tudo=0
  done
  [ "$tudo" = 1 ] && break
  sleep 5
done
for s in app db worker backup; do
  L="$(printf '%s\n' "$PS" | grep "^$s|" | head -n 1)"
  estado="$(printf '%s' "$L" | cut -d'|' -f2)"
  saude="$(printf '%s' "$L" | cut -d'|' -f3)"
  if [ "$estado" = running ] && { [ -z "$saude" ] || [ "$saude" = healthy ]; }; then bom "$s: no ar (${saude:-sem teste de saúde})"; else ruim "$s: ${estado:-não encontrado} ${saude}"; fi
done
echo
echo "$bons OK, $ruins NÃO OK."
echo "O banco que falhou está guardado e FECHADO como $FALHOU: o que foi lançado nele depois da troca só existe lá. Faça uma cópia dele antes de qualquer limpeza e não o apague sem ordem do CEO."
