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
em_pe="$(dc ps --format '{{.Service}}|{{.State}}' | grep -E '^(app|worker|backup)\|running' || true)"
[ -z "$em_pe" ] || para "app, worker ou backup estão no ar ($em_pe): este bloco vem logo depois do bloco 2"

titulo "1. migrate (devolve donos e privilégios; aplica a 0013 se a cópia for anterior a ela)"
umask 077
log="${HOME:-/root}/finah-volta-migrate.log"
: >"$log"
code=0
docker compose run --rm --no-deps -T migrate >"$log" 2>&1 </dev/null || code=$?
if [ "$code" != 0 ]; then
  echo "NÃO OK  migrate saiu com $code. App e worker NÃO foram subidos."
  echo "        Siga para o bloco 4 (voltar atrás). A saída fica só no servidor: $log"
  exit 1
fi
bom "migrate saiu com 0"

titulo "2. Migrações e bot_messages"
n="$(psql_db "$DB" "select count(*) from drizzle.__drizzle_migrations")"
[ "$n" = "$MIG" ] && bom "migrações: $n de $MIG" || ruim "migrações: '$n' (esperado $MIG)"
if [ "$MIG" -ge 14 ]; then
  [ "$(psql_db "$DB" "select to_regclass('public.bot_messages') is null")" = t ] && bom "bot_messages ausente" || ruim "bot_messages ainda existe"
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
retrato="/backups/daily/${arq%.dump}.retrato"
[ -f "$retrato" ] || fail "retrato não encontrado"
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
# Só mostra igual ou diferente: nenhum valor nem hash sai na tela.
CRED="select coalesce(md5(string_agg(format('%L,%L,%L,%L,%L,%L,%L', id, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes, pending_recovery_code_hashes), ';' order by id)), 'vazio') from users"
cred_antigo="$(psql_db "$VELHO" "$CRED")"
cred_copia="$(psql_db "$DB" "$CRED")"
if [ -n "$cred_antigo" ] && [ "$cred_antigo" = "$cred_copia" ]; then
  bom "senhas, autenticadores e códigos de recuperação: iguais nos dois bancos"
else
  ruim "senhas, autenticador ou códigos de recuperação DIFERENTES entre o banco guardado e a cópia (ou a leitura falhou). NÃO libere o uso: o CEO e a Cibersecurity decidem"
fi
if [ "$ruins" = 0 ]; then
  # O último código do autenticador aceito não pode voltar atrás (senão um código já usado vale de novo).
  FIX="$(psql_db "$VELHO" "select format('update users set totp_last_step = greatest(coalesce(totp_last_step, 0), %s) where id = %L;', totp_last_step, id) from users where totp_last_step is not null")"
  if [ -z "$FIX" ] || psql_db "$DB" "$FIX" >/dev/null; then bom "último código do autenticador não volta atrás"; else ruim "não consegui ajustar o último código do autenticador"; fi
  # Sessões: sobe a versão para além das duas, e todos entram de novo.
  ma="$(psql_db "$VELHO" "select coalesce(max(session_version), 0) from users")"
  mb="$(psql_db "$DB" "select coalesce(max(session_version), 0) from users")"
  case "$ma$mb" in
    '' | *[!0-9]*) ruim "não consegui ler a versão das sessões" ;;
    *)
      nova=$(((ma > mb ? ma : mb) + 1))
      psql_db "$DB" "update users set session_version = $nova" >/dev/null
      [ "$(psql_db "$DB" "select count(*) from users where session_version <> $nova")" = 0 ] && bom "sessões antigas deixam de valer (todos entram de novo)" || ruim "a versão das sessões não ficou igual para todos"
      ;;
  esac
fi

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
