# Antes de colar:
#   export ARQ='<o mesmo arquivo .dump do bloco 1>'
#   export VELHO='<nome que o bloco 2 mostrou: ..._antes_volta_AAAAMMDDHHMM>'
#   export MIG='<número de migrações da ordem do CEO; 14 na publicação do #243>'
set -u
export LC_ALL=C
APP=/opt/finah

bons=0
ruins=0
bom() { bons=$((bons + 1)); echo "OK      $*"; }
ruim() { ruins=$((ruins + 1)); echo "NÃO OK  $*"; }
titulo() { echo; echo "== $* =="; }
para() { echo "PAROU: $*"; exit 1; }

ARQ="${ARQ:-}"
VELHO="${VELHO:-}"
MIG="${MIG:-}"
case "$MIG" in '' | *[!0-9]*) para "defina MIG (número de migrações da ordem do CEO)" ;; esac
cd "$APP" || para "não achei $APP"
dc() { timeout 120 docker compose "$@" </dev/null 2>/dev/null; }
psql_db() { dc exec -T db sh -c 'psql -X -q -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "$2"' sh "$@"; }
echo "Volta do dado, bloco 3: $(date '+%d/%m/%Y %H:%M:%S')"
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco ilegível" ;; esac
[[ "$VELHO" =~ ^${DB}_antes_volta_[0-9]{12}$ ]] || para "VELHO inválido: use o nome que o bloco 2 mostrou"
[ "$(psql_db postgres "select count(*) from pg_database where datname = '$VELHO'")" = 1 ] || para "não achei o banco guardado $VELHO"
ps="$(dc ps -a --format '{{.Service}}|{{.State}}')" || para "não consegui ler o estado dos serviços; nada foi feito"
for s in app worker backup; do
  printf '%s\n' "$ps" | grep -qx "$s|exited" || para "não consegui confirmar que $s está parado: este bloco vem logo depois do bloco 2"
done

titulo "1. migrate (devolve donos e privilégios; aplica a 0013 se a cópia for anterior a ela)"
umask 077
log="${HOME:-/root}/finah-volta-migrate.log"
: >"$log"
code=0
docker compose run --rm --no-deps -T migrate >"$log" 2>&1 </dev/null || code=$?
if [ "$code" != 0 ]; then
  echo "NÃO OK  migrate saiu com $code. App e worker NÃO foram subidos."
  echo "        Siga para o bloco 4 (o banco antigo volta ao ar); o CEO decide depois, com calma. A saída fica só no servidor: $log"
  exit 1
fi
bom "migrate saiu com 0"

titulo "2. Migrações e bot_messages"
n="$(psql_db "$DB" "select count(*) from drizzle.__drizzle_migrations")"
[ "$n" = "$MIG" ] && bom "migrações: $n de $MIG" || ruim "migrações: '$n' (esperado $MIG)"
if [ "$MIG" -ge 14 ]; then
  # O que a 0013 apaga some e o que ela mantém fica (só nomes e sim/não).
  ausentes="$(psql_db "$DB" "select (to_regclass('public.bot_messages') is null)::int + (not exists (select 1 from pg_type where typname in ('bot_message_type', 'bot_message_status')))::int + (not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'credit_cards' and column_name = 'bot_aliases'))::int + (not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'telegram_user_id'))::int")"
  [ "$ausentes" = 4 ] && bom "peças do bot ausentes (tabela, 2 tipos, coluna dos cartões, coluna do telegram)" || ruim "peças do bot ainda existem ou a leitura falhou ('$ausentes' de 4 ausentes)"
  [ "$(psql_db "$DB" "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'categories' and column_name = 'bot_aliases'")" = 1 ] && bom "categories.bot_aliases presente" || ruim "categories.bot_aliases não está presente (ou a leitura falhou)"
fi

titulo "3. Contagens e saldos contra o retrato da cópia (só nomes e números)"
# Antes de subir app e worker (eles mexem em contagens). Fora da conta: bot_messages e o controle das migrações,
# que mudam de propósito; tabela nova de migração só avisa.
docker compose run --rm --no-deps -T --entrypoint sh backup -s -- "$ARQ" <<'EOS'
set -eu
umask 077
fail() { echo "NÃO OK  $*"; exit 1; }
arq="${1:-}"
case "$arq" in */* | *..* | *' '*) fail "nome de arquivo inválido" ;; finah-*.dump) ;; *) fail "ARQ inválido (finah-AAAA....dump)" ;; esac
retrato="/backups/volta/${arq%.dump}.retrato"
[ -f "$retrato" ] || fail "retrato não encontrado em /backups/volta (o bloco 1b protege a cópia e o retrato)"
data="$(sed -n 's/^data //p' "$retrato")"
[ -n "$data" ] && grep -q '^tabela ' "$retrato" || fail "retrato incompleto"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FILTRO='^tabela (public\.bot_messages|drizzle\.__drizzle_migrations) '
{
  echo "data $data"
  psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$data" -d "$PGDATABASE" -f /usr/local/bin/retrato.sql
} 2>/dev/null | grep -v -E "$FILTRO" >"$WORK/depois" || fail "não consegui ler o banco"
grep -v -E "$FILTRO" "$retrato" >"$WORK/antes" || fail "retrato ilegível"
awk '
  { k = $1 " " $2; if (!(k in seen)) { seen[k] = 1; keys[++n] = k } }
  NR == FNR { a[k] = $3; next }
  { b[k] = $3 }
  END {
    for (i = 1; i <= n; i++) {
      k = keys[i]; split(k, p, " ")
      ok = (k in a) && (k in b) && a[k] == b[k]
      nova = !(k in a) && (k in b)
      if (!ok && !nova) bad = 1
      if (p[1] == "tabela") {
        if (!(k in b)) print "[volta] " p[2] ": retrato " a[k] " linhas, tabela ausente, falhou"
        else if (nova) print "[volta] " p[2] ": " b[k] " linhas, tabela nova de migração (só aviso)"
        else if (ok) print "[volta] " p[2] ": " b[k] " linhas, passou"
        else print "[volta] " p[2] ": retrato " a[k] " linhas, agora " b[k] ", falhou"
      } else if (p[1] != "data") { saldos++; if (!ok && !nova) diferentes++ }
    }
    print "[volta] saldos: " saldos + 0 " conferidos, " (diferentes ? diferentes " diferentes, falhou" : "passou")
    exit bad
  }
' "$WORK/antes" "$WORK/depois" || fail "contagens ou saldos não batem com o retrato"
echo "OK      contagens e saldos batem com o retrato"
EOS
[ $? = 0 ] && bom "retrato conferido" || ruim "retrato NÃO conferiu"

titulo "4. Senhas, segundo fator e sessões (a cópia não pode devolver o que já foi trocado)"
# Dentro do contêiner do banco, numa transação só: nenhum valor nem hash sai na tela; erro, leitura falha ou lista de
# usuários diferente = nada muda. Só passa se as senhas, autenticadores e códigos forem IGUAIS nos dois bancos; ajusta o último
# código do autenticador (nunca volta atrás) e sobe a versão das sessões (todos entram de novo).
docker compose exec -T db sh -s -- "$VELHO" "$DB" igual <<'EOS'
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
[ $? = 0 ] && bom "senhas, autenticadores e códigos iguais; último código e sessões ajustados" || ruim "senhas, autenticador ou códigos de recuperação DIFERENTES entre o banco guardado e a cópia (ou a leitura falhou). NÃO libere o uso: o CEO decide depois do bloco 4"

if [ "$ruins" != 0 ]; then
  echo
  echo "PAROU antes de subir: $ruins NÃO OK. App e worker seguem parados. Siga para o bloco 4 (voltar atrás)."
  exit 1
fi

titulo "5. Subindo app, worker e backup"
dc up -d --no-build --no-deps app worker backup >/dev/null && bom "up executado" || ruim "o up falhou"

titulo "6. App respondendo (até 3 minutos)"
HTTP=""
for i in $(seq 1 90); do
  HTTP="$(timeout 15 curl -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1:3000/api/health </dev/null 2>/dev/null)"
  [ "$HTTP" = 200 ] && break
  sleep 2
done
[ "$HTTP" = 200 ] && bom "health respondeu 200" || ruim "health respondeu '${HTTP:-sem resposta}' (esperado 200)"

titulo "7. Contêineres saudáveis (até 3 minutos)"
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

titulo "8. Tela de login"
timeout 15 curl -fsS --max-time 10 http://127.0.0.1:3000/login </dev/null 2>/dev/null | grep -q Finah && bom "a tela de login abriu" || ruim "a tela de login não abriu"

titulo "9. Geração diária sem repetição (espera 60 s: o worker gera ao subir)"
sleep 60
rep="$(psql_db "$DB" "select count(*) from (select 1 from transactions where recurring_template_id is not null group by recurring_template_id, occurrence_month having count(*) > 1) x")"
[ "$rep" = 0 ] && bom "nenhum lançamento recorrente repetido" || ruim "lançamentos recorrentes repetidos: '$rep'"

titulo "Resultado"
echo "$bons OK, $ruins NÃO OK"
if [ "$ruins" = 0 ]; then
  echo "TUDO OK. Faltam: entrar no app e abrir uma tela com dados (você), e o bloco 5 (backup novo)."
else
  echo "HÁ NÃO OK: não declare pronto. Mande só este texto ao DevOps. O bloco 4 volta ao banco antigo."
fi
