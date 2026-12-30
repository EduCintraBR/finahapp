#!/usr/bin/env bash
# Volta do dado com dois bancos: devolve os bancos de antes da troca feita por scripts/troca-dois-bancos.sh.
# Uso: bash scripts/volta-dois-bancos.sh
# Pastas fixas: /opt/finah (app) e /var/lib/finah-deploy (estado de deploy).
# Os valores vêm dos export da ordem escrita, feitos antes da chamada.
set -u
export LC_ALL=C
umask 077
# Nada lê da entrada padrão: um comando sem redirecionamento recebe fim de arquivo, não o terminal.
exec </dev/null
APP=/opt/finah
E=/var/lib/finah-deploy

bons=0
ruins=0
bom() { bons=$((bons + 1)); echo "OK      $*"; }
ruim() { ruins=$((ruins + 1)); echo "NÃO OK  $*"; }
titulo() { echo; echo "== $* =="; }
para() { echo "PAROU: $*"; exit 1; }

cd "$APP" || para "não achei $APP"
dc() { timeout 120 docker compose "$@" </dev/null 2>/dev/null; }
sobe() {
  if dc up -d --no-build --no-deps app worker backup provisioner >/dev/null; then
    echo "OK      app, worker, backup e provisioner mandados subir."
    return 0
  fi
  echo "NÃO OK  falha ao mandar subir app, worker, backup e provisioner (docker compose up retornou erro)."
  return 1
}
janela_ruim() {
  local h
  h="$(TZ=America/Sao_Paulo date +%H%M)"
  [ "$((10#$h))" -ge 2230 ] || [ "$((10#$h))" -le 30 ] || { [ "$((10#$h))" -ge 115 ] && [ "$((10#$h))" -le 330 ]; }
}
# Inventário completo do Compose: recusa falha de leitura, serviço desconhecido e migrate/backfill ativos.
inv_ps() {
  local ps s st
  ps="$(dc ps -a --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ID}}')" || return 1
  [ -n "$ps" ] || return 1
  while IFS='|' read -r s st _ _; do
    [ -n "$s" ] || continue
    case "$s" in
      app | db | worker | backup | provisioner | caddy | migrate | backfill) ;;
      *) echo "NÃO OK  serviço desconhecido no Compose: $s" >&2; return 1 ;;
    esac
    case "$s:$st" in
      migrate:running | migrate:restarting | migrate:paused | backfill:running | backfill:restarting | backfill:paused)
        echo "NÃO OK  $s está ativo ($st)" >&2
        return 1
        ;;
    esac
  done <<< "$ps"
  printf '%s\n' "$ps"
}
# Os quatro serviços de dados (app, worker, backup, provisioner) estão TODOS parados, sem instância extra ativa (erro ao ler não vale como parado).
parados() {
  local ps s n_tot n_ex
  ps="$(inv_ps)" || return 1
  for s in app worker backup provisioner; do
    n_tot="$(printf '%s\n' "$ps" | awk -F'|' -v s="$s" '$1 == s { c++ } END { print c + 0 }')"
    n_ex="$(printf '%s\n' "$ps" | awk -F'|' -v s="$s" '$1 == s && $2 == "exited" { c++ } END { print c + 0 }')"
    [ "$n_tot" -eq 1 ] && [ "$n_ex" -eq 1 ] || return 1
  done
  n_tot="$(printf '%s\n' "$ps" | awk -F'|' '$1 == "db" && $2 == "running" { c++ } END { print c + 0 }')"
  [ "$n_tot" -eq 1 ] || return 1
}
# Todos os serviços de operação no ar, exatamente 1 instância cada, saudáveis e sem migrate/backfill ativos.
todos_no_ar() {
  local ps s n_tot n_ok
  ps="$(inv_ps)" || return 1
  for s in app db worker backup provisioner; do
    n_tot="$(printf '%s\n' "$ps" | awk -F'|' -v s="$s" '$1 == s { c++ } END { print c + 0 }')"
    n_ok="$(printf '%s\n' "$ps" | awk -F'|' -v s="$s" '$1 == s && $2 == "running" && ($3 == "healthy" || ($3 == "" && s != "provisioner")) { c++ } END { print c + 0 }')"
    [ "$n_tot" -eq 1 ] && [ "$n_ok" -eq 1 ] || return 1
  done
}
# eos <nome> [argumentos]: roda o texto da variável EOS_<nome> no contêiner backup (tem psql, pg_restore, pg_dump e /backups),
# com a ordem no ambiente. O texto vai como argumento: nenhum comando de dentro lê o próprio script.
eos() {
  local t="EOS_$1"
  shift
  docker compose run --rm --no-deps -T \
    -e "CASO=${CASO:-}" -e "CARIMBO=${CARIMBO:-}" -e "LINHAS=${LINHAS:-}" -e "RODADA=${RODADA:-}" -e "FIM1B=${FIM1B:-}" -e "ORIGEM=${ORIGEM:-padrao}" \
    -e "IMG_ID=${IMG_ID:-}" -e "PROCEDENCIA_LOCAL=${PROCEDENCIA_LOCAL:-}" -e "SIM_CIBER_DIA=${SIM_CIBER_DIA:-}" \
    -e "MIG_CENTRAL=${MIG_CENTRAL:-}" -e "MIG_FAMILIA=${MIG_FAMILIA:-}" -e "J_CENTRAL=${J_CENTRAL:-}" -e "J_FAMILIA=${J_FAMILIA:-}" \
    -e "ESPERADAS=${ESPERADAS:-}" -e "SIM_CIBER=${SIM_CIBER:-}" \
    -e "MARCA=${MARCA:-}" -e "NUNCA=${NUNCA:-}" -e "CONFIRMA_PERDA_POS_TROCA=${CONFIRMA_PERDA_POS_TROCA:-}" \
    -e "INICIO=${INICIO:-}" -e "ULT_C=${ULT_C:-}" -e "ULT_F=${ULT_F:-}" \
    -e "PGDATA_DEV=${PGDATA_DEV:-}" -e "PGDATA_FREE_KB=${PGDATA_FREE_KB:-}" -e "INST_ATUAL=${INST_ATUAL:-}" \
    -e "ALVO=${ALVO:-}" -e "MODO=${MODO:-}" -e "CONFIRMA=${CONFIRMA:-}" \
    --entrypoint sh backup -c "${!t}" sh "$@" </dev/null
}
# Identidade e início (epoch) de todas as instâncias de app, worker, backup, provisioner e backfill.
capturar_instancias() {
  local ps s id st ep linhas="" bmax=0
  ps="$(inv_ps)" || return 1
  for s in app worker backup provisioner; do
    local ids cnt=0
    ids="$(printf '%s\n' "$ps" | awk -F'|' -v s="$s" '$1 == s { print $4 }')"
    while IFS= read -r id; do
      [ -n "$id" ] || continue
      cnt=$((cnt + 1))
      st="$(docker inspect --format '{{.State.StartedAt}}' "$id" 2>/dev/null </dev/null)" || return 1
      ep="$(date -d "$st" +%s 2>/dev/null)" || return 1
      [[ "$ep" =~ ^[0-9]+$ ]] || return 1
      linhas="${linhas}${s}|${id}|${ep}
"
    done <<< "$ids"
    [ "$cnt" -eq 1 ] || return 1
  done
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    st="$(docker inspect --format '{{.State.StartedAt}}' "$id" 2>/dev/null </dev/null)" || return 1
    ep="$(date -d "$st" +%s 2>/dev/null)" || return 1
    [[ "$ep" =~ ^[0-9]+$ ]] || return 1
    [ "$ep" -gt "$bmax" ] && bmax="$ep"
  done <<< "$(printf '%s\n' "$ps" | awk -F'|' '$1 == "backfill" { print $4 }')"
  printf '%sbackfill_max|-|%s\n' "$linhas" "$bmax"
}
# Valores da ordem escrita (os export vêm antes da chamada). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem escrita" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem escrita"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem escrita, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem escrita)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0 do script de troca."
echo "Volta do dado com dois bancos (devolve os bancos de antes da troca): $(date '+%d/%m/%Y %H:%M:%S')"
echo "Use só com ordem escrita aprovada. Lançamentos feitos depois da troca nos bancos substituídos deixam de aparecer no app e ficam preservados em falhou_*, FECHADOS e guardados."
dc ps -a >/dev/null || para "o docker compose não respondeu"
if janela_ruim; then echo "AVISO   agora é $(TZ=America/Sao_Paulo date +%H%M) (Brasília): janela da geração diária ou da cópia das 03h; a volta segue sem trava de hora"; fi
[ ! -e "$E/publicacao-pendente" ] && [ ! -L "$E/publicacao-pendente" ] || para "publicacao-pendente existe: não siga (chame o responsável técnico)"
ts="$(docker compose run --rm --no-deps -T --entrypoint cat backup "/backups/volta/$CARIMBO/troca.ts" </dev/null 2>/dev/null)" || ts=""
[[ "$ts" =~ ^[0-9]+$ ]] || para "não li o registro da troca (bloco 6 do script de troca) desta ordem: não há volta a fazer"
IFS= read -r -d '' EOS_b12 <<'EOS' || true
set -eu
export LC_ALL=C
umask 077
export PGOPTIONS='-c log_min_messages=panic -c log_min_error_statement=panic'
fail() { echo "NÃO OK  $*"; exit 1; }
ok() { echo "OK      $*"; }
aviso() { echo "AVISO   $*"; }
# Tudo o que lê banco perde a mensagem de erro do psql (ela pode citar um valor de linha); quem chama diz o que falhou.
P() { psql -X -q -tA -v ON_ERROR_STOP=1 "$@" 2>/dev/null; }
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
. /usr/local/bin/banco-novo.sh
CENTRAL=finah_central
[ "${CENTRAL_DB:-finah_central}" = "$CENTRAL" ] || fail "CENTRAL_DB diferente de finah_central"
SU="${PGUSER:-}"
nome_de_banco_valido "$SU" && nome_de_banco_valido "${PGDATABASE:-}" || fail "usuário ou banco principal ilegível no contêiner"
existe_db() {
  local n
  n="$(P -d postgres -c "select count(*) from pg_database where datname = '$1'")" || fail "não consegui ler a lista de bancos"
  [ "$n" = 1 ]
}
# Prova de nunca ter havido exclusão no banco central $1 (casos B e C): zero Família fora de active/blocked e zero pedidos.
prova_exclusao() {
  local n
  n="$(P -d "$1" -c "select (select count(*) from public.households where status::text not in ('active', 'blocked')) + (select count(*) from public.deletion_requests)")" || fail "não consegui ler a prova de exclusão em $1"
  [ "$n" = 0 ]
}
# ---- ordem: forma, coerência com o caso, nomes derivados do carimbo ----
case "${CASO:-}" in A | B | C) ;; *) fail "CASO inválido" ;; esac
printf '%s' "${CARIMBO:-}" | grep -Eq '^[0-9]{8}_[0-9]{4}$' || fail "CARIMBO inválido"
case "${ORIGEM:-padrao}" in padrao) ;; legado) [ "$CASO" = A ] || fail "ORIGEM legado só vale no caso A" ;; *) fail "ORIGEM inválida" ;; esac
printf '%s' "${MIG_CENTRAL:-}" | grep -Eq '^[0-9]+$' && printf '%s' "${MIG_FAMILIA:-}" | grep -Eq '^[0-9]+$' || fail "MIG_CENTRAL e MIG_FAMILIA precisam ser números"
printf '%s' "${IMG_ID:-}" | grep -Eq '^sha256:[0-9a-f]{64}$' || fail "IMG_ID inválido"
if [ "$CASO" != A ]; then
  printf '%s' "${SIM_CIBER_DIA:-}" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' || fail "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd)"
fi
printf '%s\n' "${LINHAS:-}" | sed 's/[[:space:]]*$//' | grep -v '^$' >"$W/l" || fail "LINHAS vazia"
: >"$W/ids"
: >"$W/bds"
: >"$W/t"
nc=0
nct=0
nft=0
nfa=0
while IFS='|' read -r tipo id banco rest guard acao extra; do
  [ -z "${extra:-}" ] || fail "linha com campos demais"
  case "$tipo" in
    central)
      [ "$id" = - ] && [ "$banco" = "$CENTRAL" ] || fail "linha do central inválida"
      suf=central
      pasta=/backups/central
      nc=$((nc + 1))
      ;;
    familia)
      uuid_valido "$id" || fail "id de Família inválido"
      if [ "$banco" = "$PGDATABASE" ]; then
        suf=principal
      else
        printf '%s' "$banco" | grep -Eq '^hh_[0-9a-f]{12}$' || fail "banco de Família inválido na linha"
        suf="${banco#hh_}"
      fi
      pasta="/backups/households/$id"
      nfa=$((nfa + 1))
      ;;
    *) fail "tipo de linha inválido (central ou familia)" ;;
  esac
  case "$acao" in
    troca)
      [ "$rest" = "restaurado_${CARIMBO}_${suf}" ] && [ "$guard" = "guardado_${CARIMBO}_${suf}" ] || fail "os nomes da linha não batem com o carimbo ($tipo)"
      if [ "$tipo" = central ]; then nct=1; else nft=$((nft + 1)); fi
      ;;
    fica) [ "$rest" = - ] && [ "$guard" = - ] || fail "linha 'fica' com nomes de banco" ;;
    *) fail "ação inválida (troca ou fica)" ;;
  esac
  if [ "$id" != - ] && grep -qx -- "$id" "$W/ids"; then fail "id repetido nas linhas"; fi
  if grep -qx -- "$banco" "$W/bds"; then fail "banco repetido nas linhas"; fi
  echo "$id" >>"$W/ids"
  echo "$banco" >>"$W/bds"
  echo "$tipo|$id|$banco|$rest|$guard|$acao|$suf|$pasta" >>"$W/t"
done <"$W/l"
[ "$nc" = 1 ] || fail "precisa de exatamente uma linha do central"
case "$CASO" in
  A) [ "$nct" = 0 ] && [ "$nft" = 1 ] || fail "caso A: o central fica e UMA só Família troca" ;;
  B) [ "$nct" = 1 ] && [ "$nft" = 0 ] || fail "caso B: só o central troca" ;;
  C) [ "$nct" = 1 ] && [ "$nft" -ge 1 ] || fail "caso C: o central e ao menos uma Família trocam" ;;
esac
if [ "${ORIGEM:-padrao}" = legado ]; then
  grep -q "^familia|[^|]*|$PGDATABASE|[^|]*|[^|]*|troca|" "$W/t" || fail "ORIGEM legado só vale para a Família principal que troca"
fi
awk -F'|' '$1 == "familia" { print $2 "|" $3 }' "$W/t" | sort >"$W/linhas_f"
awk -F'|' '{ print "alvo|" $1 "|" $2 "|" $3 "|" $4 "|" $5 "|" $6 "|" $7 }' "$W/t" | sort >"$W/ordem_norm"
ORDEM_SHA="$(sha256sum "$W/ordem_norm" | awk '{ print $1 }')"
V="/backups/volta/$CARIMBO"
# Banco central que vale DEPOIS da troca (o restaurado se o central troca; senão o em uso) e banco de cada Família que vale depois dela.
CALVO="$CENTRAL"
if [ "$nct" = 1 ]; then CALVO="$(awk -F'|' '$1 == "central" { print $4 }' "$W/t")"; fi
falvo() { # falvo <acao> <banco> <restaurado>
  if [ "$1" = troca ]; then echo "$3"; else echo "$2"; fi
}
# Lista SQL de TODOS os bancos envolvidos na ordem (central, todas as Famílias trocadas ou que ficam, e nomes auxiliares).
lista_bancos_sql() { # lista_bancos_sql <modo: troca|volta>
  local m="$1" lst="'$CENTRAL'" tipo id banco rest guard acao suf pasta falhou
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    case ",$lst," in *,"'$banco'",*) ;; *) lst="$lst, '$banco'" ;; esac
    if [ "$acao" = troca ]; then
      if [ "$m" = troca ]; then
        lst="$lst, '$rest', '$guard'"
      else
        falhou="falhou_${CARIMBO}_${suf}"
        lst="$lst, '$guard', '$falhou'"
      fi
    fi
  done <"$W/t"
  printf '%s' "$lst"
}
# ---- fim da ordem ----
# As Famílias ativas ou bloqueadas do central EM USO são as de LINHAS (casos B e C: o mesmo conjunto; caso A: a Família da troca está lá).
vivas() {
  P -d "$CENTRAL" -c "select id || '|' || db_name from public.households where status in ('active', 'blocked') order by 1" | sort >"$W/vivas" || fail "não consegui ler as Famílias do central em uso"
  if [ "$CASO" = A ]; then
    while IFS= read -r l; do
      grep -qxF -- "$l" "$W/vivas" || fail "uma Família de LINHAS não está ativa/bloqueada no central em uso"
    done <"$W/linhas_f"
  else
    cmp -s "$W/vivas" "$W/linhas_f" || fail "LINHAS não é a lista de Famílias ativas ou bloqueadas do central em uso (nem sobra, nem falta)"
  fi
}
# Nenhuma Família em trânsito no central EM USO, em TODOS os casos (A, B e C). Duas leituras:
# 1ª pelo modo "transito" (host, ANTES de parar os serviços: com o worker no ar a exclusão pode terminar); 2ª no modo volta (DEPOIS da parada, antes de renomear).
# Recusa ou falha na 2ª leitura: os serviços seguem PARADOS e nada é trocado.
EM_TRANSITO=0
transito() {
  local n lista
  EM_TRANSITO=1
  n="$(P -d "$CENTRAL" -c "select count(*) from public.households where status not in ('active', 'blocked', 'deleted')")" || fail "não consegui contar as Famílias em trânsito (provisioning ou deleting) no central em uso: a volta NÃO foi feita"
  case "$n" in '' | *[!0-9]*) fail "contagem de Famílias em trânsito ilegível: a volta NÃO foi feita" ;; esac
  if [ "$n" != 0 ]; then
    lista="$(P -d "$CENTRAL" -c "select coalesce(string_agg(status::text || '=' || c, ' ' order by status::text), '') from (select status, count(*) c from public.households where status not in ('active', 'blocked', 'deleted') group by status) x")" || lista="?"
    fail "há $n Família(s) em trânsito no central em uso ($lista): a volta NÃO foi feita. Não ligue nem desligue serviços por conta própria: avise o responsável técnico. A volta só é refeita com ordem escrita nova; provisioning que FALHOU (o status segue provisioning) precisa ser resolvido antes, com nova tentativa ou exclusão"
  fi
  EM_TRANSITO=0
  ok "nenhuma Família em trânsito (todas active, blocked ou deleted)"
}
# Cópia local de um alvo da rodada: copia <tipo> <id> <banco> <rodada>. Recusa symlink e cópia sem procedência local confirmada.
copia() {
  local base s f
  if [ "$1" = central ]; then base=/backups/central
  elif [ "${ORIGEM:-padrao}" = legado ]; then base=/backups
  else base="/backups/households/$2"; fi
  for s in daily weekly; do
    f="$base/$s/$3-$4.dump"
    if [ -e "$f" ]; then
      [ ! -L "$f" ] && [ -f "$f" ] || fail "cópia de $3 em $f é link ou não é arquivo comum: recuso"
      echo "$f"
      return 0
    fi
  done
  return 1
}
exige_procedencia_local() {
  [ "${PROCEDENCIA_LOCAL:-}" = sim ] || fail "defina PROCEDENCIA_LOCAL=sim (só cópia local deste servidor)"
}
# Confere o manifesto gravado em $V/ordem/manifesto ou $V/troca/efetivo contra a ordem atual (formato estrito: apenas as 10 chaves do bloco 5 exatamente 1 vez cada + linhas alvo| + linhas arquivo|, total exato de linhas; em B/C exige fim1b válido e anterior à rodada gravada; compara fim1b se informado; deriva e exige caminhos exatos por alvo/banco/rodada; recusa linhas extras, duplicadas, omissões, troca parcial, rodada alterada ou carimbo reutilizado).
confere_manifesto() { # confere_manifesto <arquivo>
  local mf="$1" v_car v_cas v_rod v_ori v_fim v_img v_mc v_mf v_scd v_sha n_ord n_arq n_tot
  [ -f "$mf" ] && [ ! -L "$mf" ] || fail "manifesto ausente em $mf"
  n_ord="$(wc -l <"$W/ordem_norm" | tr -d ' ')"
  n_arq="$(awk -F'|' -v c="$CASO" '!(c == "A" && $6 != "troca") { n++ } END { print n + 0 }' "$W/t")"
  n_tot="$(wc -l <"$mf" | tr -d ' ')"
  [ "$n_tot" = "$((10 + n_ord + n_arq))" ] || fail "manifesto em $mf com quantidade inesperada de linhas ($n_tot; esperava $((10 + n_ord + n_arq)))"
  awk -v n_ord="$n_ord" -v n_arq="$n_arq" '
    BEGIN {
      split("carimbo caso rodada origem fim1b img_id mig_central mig_familia sim_ciber_dia linhas_sha256", req, " ")
      for (i in req) c[req[i]] = 0
      na = 0; nf = 0; bad = 0
    }
    /^carimbo=[0-9]{8}_[0-9]{4}$/ { c["carimbo"]++; next }
    /^caso=(A|B|C)$/ { c["caso"]++; next }
    /^rodada=[0-9]{8}-[0-9]{6}$/ { c["rodada"]++; next }
    /^origem=(padrao|legado)$/ { c["origem"]++; next }
    /^fim1b=([0-9]{8}-[0-9]{6})?$/ { c["fim1b"]++; next }
    /^img_id=sha256:[0-9a-f]{64}$/ { c["img_id"]++; next }
    /^mig_central=[0-9]+$/ { c["mig_central"]++; next }
    /^mig_familia=[0-9]+$/ { c["mig_familia"]++; next }
    /^sim_ciber_dia=([0-9]{4}-[0-9]{2}-[0-9]{2})?$/ { c["sim_ciber_dia"]++; next }
    /^linhas_sha256=[0-9a-f]{64}$/ { c["linhas_sha256"]++; next }
    /^alvo\|/ { na++; next }
    /^arquivo\|(central|principal|[0-9a-f]{12})\|(central|legado|fam-[0-9a-fA-F-]{36})\/[A-Za-z0-9._-]+\.dump\|[0-9a-f]{64}\|(central|legado|fam-[0-9a-fA-F-]{36})\/[A-Za-z0-9._-]+\.retrato\|[0-9a-f]{64}$/ {
      if (index($0, "..") > 0) { bad = 1; exit 2 }
      nf++; next
    }
    { bad = 1; exit 2 }
    END {
      if (bad) exit 2
      for (i in req) if (c[req[i]] != 1) exit 3
      if (na != n_ord + 0 || nf != n_arq + 0) exit 4
    }
  ' "$mf" || fail "manifesto em $mf contém linha desconhecida, duplicada ou fora do formato estrito"
  v_car="$(sed -n 's/^carimbo=//p' "$mf")"
  v_cas="$(sed -n 's/^caso=//p' "$mf")"
  v_rod="$(sed -n 's/^rodada=//p' "$mf")"
  v_ori="$(sed -n 's/^origem=//p' "$mf")"
  v_fim="$(sed -n 's/^fim1b=//p' "$mf")"
  v_img="$(sed -n 's/^img_id=//p' "$mf")"
  v_mc="$(sed -n 's/^mig_central=//p' "$mf")"
  v_mf="$(sed -n 's/^mig_familia=//p' "$mf")"
  v_scd="$(sed -n 's/^sim_ciber_dia=//p' "$mf")"
  v_sha="$(sed -n 's/^linhas_sha256=//p' "$mf")"
  [ "$v_car" = "$CARIMBO" ] && [ "$v_cas" = "$CASO" ] && [ "$v_ori" = "${ORIGEM:-padrao}" ] \
    && [ "$v_img" = "$IMG_ID" ] && [ "$v_mc" = "$MIG_CENTRAL" ] && [ "$v_mf" = "$MIG_FAMILIA" ] \
    && [ "$v_sha" = "$ORDEM_SHA" ] || fail "ordem atual difere do manifesto protegido em $mf (recuso omissão, troca parcial ou alteração da ordem)"
  if [ "$CASO" != A ]; then
    [ "$v_scd" = "$SIM_CIBER_DIA" ] || fail "SIM_CIBER_DIA atual ($SIM_CIBER_DIA) difere do gravado em $mf ($v_scd)"
    awk -v a="$v_rod" -v b="$v_fim" 'BEGIN {
      if (b !~ /^[0-9]{8}-[0-9]{6}$/) exit 1
      y = substr(b,1,4)+0; m = substr(b,5,2)+0; d = substr(b,7,2)+0
      hh = substr(b,10,2)+0; mi = substr(b,12,2)+0; ss = substr(b,14,2)+0
      if (y < 2000 || m < 1 || m > 12 || d < 1 || hh > 23 || mi > 59 || ss > 59) exit 1
      dim = (m==4||m==6||m==9||m==11) ? 30 : (m==2 ? ((y%4==0 && (y%100!=0 || y%400==0)) ? 29 : 28) : 31)
      if (d > dim) exit 1
      exit !(a > b)
    }' || fail "FIM1B gravado em $mf ($v_fim) ausente, inválido ou não anterior à rodada ($v_rod)"
    if [ -n "${FIM1B:-}" ]; then
      [ "$v_fim" = "$FIM1B" ] || fail "FIM1B atual ($FIM1B) difere do gravado em $mf ($v_fim)"
    fi
  else
    [ -z "$v_fim" ] || fail "caso A exige fim1b vazio no manifesto em $mf ($v_fim)"
  fi
  if [ -n "${RODADA:-}" ]; then
    [ "$v_rod" = "$RODADA" ] || fail "RODADA atual ($RODADA) difere da gravada em $mf ($v_rod)"
  fi
  grep '^alvo|' "$mf" | sort >"$W/mf_alvos"
  cmp -s "$W/mf_alvos" "$W/ordem_norm" || fail "lista de bancos/ações difere do manifesto em $mf (recuso alteração entre troca e fica)"
  awk -F'|' -v c="$CASO" -v ori="${ORIGEM:-padrao}" -v rod="$v_rod" '
    !(c == "A" && $6 != "troca") {
      if ($1 == "central") sd = "central"
      else if (ori == "legado") sd = "legado"
      else sd = "fam-" $2
      print $7 "|" sd "/" $3 "-" rod ".dump|" sd "/" $3 "-" rod ".retrato"
    }
  ' "$W/t" | sort >"$W/esp_arqs_caminhos"
  awk -F'|' '$1 == "arquivo" { print $2 "|" $3 "|" $5 }' "$mf" | sort >"$W/mf_arqs_caminhos"
  cmp -s "$W/mf_arqs_caminhos" "$W/esp_arqs_caminhos" || fail "caminhos dos arquivos protegidos em $mf diferem da Família, banco ou rodada esperados pela ordem"
}
# cruzada <banco do central> <id da Família> <banco da Família>: ids dos usuários da Família x vínculos do central.
# Regra (sem opção de pular): nenhum id sem vínculo, nenhum de outra Família (mesmo com vínculo encerrado),
# ao menos um desta Família, e nenhum vínculo ativo desta Família sem usuário na Família.
cruzada() {
  local r
  r="$({
    echo "begin;"
    echo "create temp table u (id uuid) on commit drop;"
    echo "copy u from stdin;"
    psql -X -q -tA -v ON_ERROR_STOP=1 -d "$3" -c "copy (select id from public.users) to stdout" 2>/dev/null </dev/null || echo leitura-falhou
    echo '\.'
    cat <<SQL
select (select count(*) from u where not exists (select 1 from public.memberships m where m.account_id = u.id))
  || '|' || (select count(*) from u join public.memberships m on m.account_id = u.id where m.household_id <> '$2')
  || '|' || (select count(*) from u join public.memberships m on m.account_id = u.id where m.household_id = '$2')
  || '|' || (select count(*) from public.memberships m where m.household_id = '$2' and m.left_at is null and not exists (select 1 from u where u.id = m.account_id));
commit;
SQL
  } | psql -X -q -tA -v ON_ERROR_STOP=1 -d "$1" 2>/dev/null)" || fail "conferência cruzada: leitura falhou"
  printf '%s' "$r" | grep -Eq '^[0-9]+\|[0-9]+\|[0-9]+\|[0-9]+$' || fail "conferência cruzada: leitura falhou"
  CRZ_SEM="${r%%|*}"
  r="${r#*|}"
  CRZ_OUTRA="${r%%|*}"
  r="${r#*|}"
  CRZ_AQUI="${r%%|*}"
  CRZ_ORF="${r#*|}"
  [ "$CRZ_SEM" = 0 ] && [ "$CRZ_OUTRA" = 0 ] && [ "$CRZ_AQUI" -ge 1 ] && [ "$CRZ_ORF" = 0 ]
}

# marca_central <banco>: 16 caracteres de um sha256 do estado de acesso e das credenciais; nenhum valor sai.
marca_central() {
  P -d "$1" <<'SQL'
select left(encode(sha256(convert_to(coalesce(string_agg(x, E'\n' order by x), ''), 'UTF8')), 'hex'), 16) from (
  select 'a|' || a::text as x from (select id, email, name, status, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes, pending_recovery_code_hashes from public.accounts) a
  union all select 'm|' || m::text from (select account_id, household_id, role, left_at from public.memberships) m
  union all select 'h|' || h::text from (select id, db_name, status from public.households) h
  union all select 'i|' || i::text from (select id, kind, household_id, expires_at, used_at, revoked_at from public.invites) i
  union all select 'd|' || d::text from (select id, kind, household_id, status, done_at from public.deletion_requests) d
  union all select 'u|' || u::text from (select id, email, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes from public.admin_users) u
) t;
SQL
}
if [ "${1:-}" = transito ]; then
# 1ª leitura de trânsito (host, serviços ainda NO AR): só leitura.
transito
exit 0
fi
if [ "${1:-}" = pos ]; then
# Pós-subida (dentro do contêiner): só leitura; confere fila e informa versões de migração devolvidas (sem migrar nem segurar a subida).
ru=0
jq_ex="$(P -d "$CENTRAL" -c "select to_regclass('pgboss.job') is not null")" || { echo "NÃO OK  não consegui ler a fila do central"; ru=1; }
if [ "${jq_ex:-}" = t ]; then
  qj="$(P -d "$CENTRAL" -c "select count(*) from pgboss.job")" && ok "fila do central acessível ($qj tarefa(s) em pgboss.job)" || { echo "NÃO OK  falha ao ler pgboss.job"; ru=1; }
else
  echo "NÃO OK  fila do central (pgboss.job) ausente após subida do worker"
  ru=1
fi
mc_dev="$(P -d "$CENTRAL" -c "select count(*) from drizzle.__drizzle_migrations")" || { echo "NÃO OK  não li as migrações do central devolvido"; mc_dev=erro; ru=1; }
if [ "$mc_dev" = "$MIG_CENTRAL" ]; then
  ok "central devolvido: $mc_dev migrações (= ordem $MIG_CENTRAL)"
else
  echo "NÃO OK  central devolvido: $mc_dev migrações, ordem diz $MIG_CENTRAL (sem migrar na volta; app já está no ar)"
  ru=1
fi
P -d "$CENTRAL" -c "select db_name || '|' || coalesce(schema_version, '-') from public.households where status in ('active', 'blocked') order by 1" >"$W/hv" || { echo "NÃO OK  não li as Famílias devolvidas"; exit 1; }
while IFS='|' read -r db sv; do
  nome_de_banco_valido "$db" || { echo "NÃO OK  nome de banco inválido"; ru=1; continue; }
  [ "$db" = "$PGDATABASE" ] && s=principal || s="${db#hh_}"
  mf_dev="$(P -d "$db" -c "select count(*) from drizzle.__drizzle_migrations")" || { echo "NÃO OK  não li migrações da Família $s"; ru=1; continue; }
  if [ "$mf_dev" = "$MIG_FAMILIA" ]; then
    ok "Família $s devolvida: $mf_dev migrações (schema_version=$sv)"
  else
    echo "NÃO OK  Família $s devolvida: $mf_dev migrações, ordem diz $MIG_FAMILIA (schema_version=$sv; sem migrar na volta; app já está no ar)"
    ru=1
  fi
done <"$W/hv"
[ "$ru" = 0 ]
exit $?
fi
# A volta, dentro do contêiner. app, worker, backup e provisioner estão PARADOS (o host confirmou).
# Saídas: 0 volta feita, 10 nada mudou, 20 estado incerto, 30 voltou mas donos/privilégios não conferem.
case "${NUNCA:-}" in sim | nao) ;; *) fail "NUNCA inválido (o host calcula)" ;; esac
PASSO=antes
trap 'c=$?; rm -rf "$W"; if [ "$c" != 0 ] && [ "$PASSO" = antes ]; then if [ "${EM_TRANSITO:-0}" = 1 ]; then echo "SAIDA 11"; else echo "SAIDA 10"; fi; fi' EXIT
transito
[ -f "$V/troca.ts" ] || fail "não há registro de troca em $V: não há volta a fazer"
confere_manifesto "$V/troca/efetivo"
# NUNCA=sim exige prova durável (sem tentou-subir, instâncias idênticas às da troca, e em B/C marca do central igual à pós-troca). Na dúvida, vira nao.
if [ "$NUNCA" = sim ]; then
  if [ -e "$V/troca/tentou-subir" ] || [ ! -f "$V/troca/instancias" ]; then
    NUNCA=nao
  else
    printf '%s\n' "${INST_ATUAL:-}" >"$W/inst_now"
    cmp -s "$V/troca/instancias" "$W/inst_now" || NUNCA=nao
  fi
fi
GUARD_C=""
if [ "$CASO" != A ]; then GUARD_C="$(awk -F'|' '$1 == "central" { print $5 }' "$W/t")"; fi
# 1. Todas as linhas "troca" precisam estar no estado trocado (em uso = o que subiu, guardado = o antigo, falhou livre).
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$acao" = troca ] || continue
  falhou="falhou_${CARIMBO}_${suf}"
  nome_de_banco_valido "$falhou" || fail "nome falhou inválido"
  em="$(P -d postgres -c "select '' || (select count(*) from pg_database where datname = '$banco') || (select count(*) from pg_database where datname = '$guard') || (select count(*) from pg_database where datname = '$falhou')")" || fail "não li os nomes dos bancos"
  [ "$em" = 110 ] || fail "banco de $suf não está no estado trocado esperado ($em): não volto (chame o responsável técnico)"
  [ -s "$V/troca/$suf/dono" ] && [ -s "$V/troca/$suf/dono-privs" ] && [ -f "$V/troca/$suf/acl" ] || fail "faltam o dono, privilégios do dono ou privilégios originais de $suf em $V/troca"
  dono="$(cat "$V/troca/$suf/dono")"
  printf '%s' "$dono" | grep -Eq '^[a-z_][a-z0-9_]*$' || fail "dono original de $suf ilegível"
  [ "$(P -d postgres -c "select count(*) from pg_roles where rolname = '$dono'")" = 1 ] || fail "dono original $dono de $suf não existe em pg_roles: nada foi renomeado"
  dpriv="$(cat "$V/troca/$suf/dono-privs")"
  [ "$(wc -l <"$V/troca/$suf/dono-privs" | tr -d ' ')" = 1 ] && printf '%s' "$dpriv" | grep -Eq '^t\|t\|(t|f)$' || fail "privilégios do dono originais de $suf fora do esperado (exigido CONNECT=t e CREATE=t; TEMP opcional)"
  grep -Evx '(PUBLIC|[a-z_][a-z0-9_]*)\|(CONNECT|CREATE|TEMPORARY)\|(t|f)' "$V/troca/$suf/acl" >/dev/null 2>&1 && fail "privilégios originais de $suf em formato inesperado"
  awk -F'|' '$1 != "PUBLIC" { print $1 }' "$V/troca/$suf/acl" | sort -u >"$W/acl_roles_$suf"
  while IFS= read -r ar; do
    [ -n "$ar" ] || continue
    printf '%s' "$ar" | grep -Eq '^[a-z_][a-z0-9_]*$' || fail "papel inválido nos privilégios originais de $suf"
    [ "$(P -d postgres -c "select count(*) from pg_roles where rolname = '$ar'")" = 1 ] || fail "papel $ar de $V/troca/$suf/acl não existe em pg_roles: nada foi renomeado"
  done <"$W/acl_roles_$suf"
done <"$W/t"
for r in finah_app finah_provisioner finah_admin; do
  [ "$(P -d postgres -c "select count(*) from pg_roles where rolname = '$r'")" = 1 ] || fail "papel $r não existe em pg_roles: nada foi renomeado"
done
ok "manifesto efetivo, bancos no estado trocado, donos, privilégios do dono, papéis em pg_roles e ACL originais conferidos"
# Zero conexões em TODAS as bases envolvidas (inclusive as que ficam) ANTES da conferência cruzada e da linha de base.
lista_todas="$(lista_bancos_sql volta)"
conexoes() { P -d postgres -c "select count(*) from pg_stat_activity where datname in ($lista_todas) and pid <> pg_backend_pid() and backend_type = 'client backend'"; }
n=1
t=0
while [ "$t" -lt 20 ]; do
  n="$(conexoes)" || fail "não li as conexões de todas as bases envolvidas"
  [ "$n" = 0 ] && break
  sleep 1
  t=$((t + 1))
done
[ "$n" = 0 ] || fail "há $n conexão(ões) nas bases envolvidas (inclusive as que ficam)"
# Em B/C, prova complementar de que nenhum outro cliente alterou contas/acessos desde a troca.
if [ "$CASO" != A ] && [ "$NUNCA" = sim ]; then
  if [ -f "$V/troca/marca-central-pos-troca" ]; then
    mc_now="$(marca_central "$CENTRAL")" || mc_now=""
    [ -n "$mc_now" ] && [ "$mc_now" = "$(cat "$V/troca/marca-central-pos-troca")" ] || NUNCA=nao
  else
    NUNCA=nao
  fi
fi
if [ "$NUNCA" = sim ]; then
  ok "NUNCA=sim provado (sem tentativa de subida, instâncias idênticas às da troca e central sem alteração externa)"
else
  aviso "o app subiu ou há incerteza de acesso após a troca: conferindo a linha de base; lançamentos pós-troca nos bancos substituídos deixarão de aparecer no app e ficarão no falhou_* fechado"
  [ "${CONFIRMA_PERDA_POS_TROCA:-}" = sim ] || fail "como houve subida ou incerteza de acesso pós-troca, defina CONFIRMA_PERDA_POS_TROCA=sim registrando a decisão expressa de quem deu a ordem sobre os lançamentos pós-troca (ficarão guardados em falhou_*)"
fi
# 2. Conferência cruzada do que VAI valer depois da volta (central antigo ou o em uso; Famílias antigas ou as que ficam).
VC="$CENTRAL"
if [ "$CASO" != A ]; then VC="$GUARD_C"; fi
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$tipo" = familia ] || continue
  fv="$banco"
  if [ "$acao" = troca ]; then fv="$guard"; fi
  if cruzada "$VC" "$id" "$fv"; then ok "Família $suf: cruzada depois da volta = zero diferenças ($CRZ_AQUI ids)"; else fail "Família $suf: depois da volta a cruzada NÃO fecharia (sem vínculo $CRZ_SEM, outra Família $CRZ_OUTRA, desta $CRZ_AQUI, ativo sem usuário $CRZ_ORF): há cadastro novo que se perderia; nada foi mudado"; fi
done <"$W/t"
# 3. Casos B e C: linha de base, retirada de acesso (vínculos com Família/papel, convites com uso/prazo/destino), separação de credenciais (senha / TOTP ativo / TOTP pendente / recuperação) com bloqueio de mistura, último passo e sessões.
mx() { P -d "$1" -c "select greatest(coalesce((select max(session_version) from public.accounts), 0), coalesce((select max(session_version) from public.admin_users), 0))"; }
if [ "$CASO" != A ]; then
  base="$V/linha-de-base"
  for f in c_acc_pwd c_acc_tact c_acc_tpend c_acc_rec c_adm_pwd c_adm_tact c_adm_tpend c_adm_rec s_acc s_adm; do
    : >"$W/$f"
  done
  if [ "$NUNCA" = nao ]; then
    [ -f "$base" ] && [ ! -L "$base" ] && [ "$(sed -n 1p "$base")" = "carimbo $CARIMBO" ] && [ "$(sed -n 2p "$base")" = "caso $CASO" ] && [ "$(sed -n 3p "$base")" = "ordem $ORDEM_SHA" ] || fail "linha de base ausente ou de outra ordem: não volto"
    # Digests atuais do central antigo (GUARD_C), para detectar mistura entre valores históricos da cópia e novos.
    P -d "$GUARD_C" <<'SQL' >"$W/g_acc" || fail "não li os digests de contas do central guardado"
copy (
  select id,
    encode(sha256(convert_to(format('%L', password_hash), 'UTF8')), 'hex'),
    encode(sha256(convert_to(format('%L,%L', totp_secret, totp_enabled_at), 'UTF8')), 'hex'),
    encode(sha256(convert_to(format('%L,%L', totp_pending_secret, pending_recovery_code_hashes), 'UTF8')), 'hex'),
    encode(sha256(convert_to(format('%L', recovery_code_hashes), 'UTF8')), 'hex')
  from public.accounts
) to stdout;
SQL
    P -d "$GUARD_C" <<'SQL' >"$W/g_adm" || fail "não li os digests de administradores do central guardado"
copy (
  select id,
    encode(sha256(convert_to(format('%L', password_hash), 'UTF8')), 'hex'),
    encode(sha256(convert_to(format('%L,%L', totp_secret, totp_enabled_at), 'UTF8')), 'hex'),
    encode(sha256(convert_to(format('%L', totp_pending_secret), 'UTF8')), 'hex'),
    encode(sha256(convert_to(format('%L', recovery_code_hashes), 'UTF8')), 'hex')
  from public.admin_users
) to stdout;
SQL
    ci="$(P -d "$CENTRAL" -c "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'invites' and column_name in ('used_by_account_id', 'signup_deleted_at')")" || fail "não li as colunas de invites do central em uso: nada foi mudado"
    case "$ci" in
      0) INV_CONTA="" ;;
      2) INV_CONTA="select 'ret|invites_conta|' || count(*) from b_invites b where not exists (select 1 from public.invites i where i.id = b.id and coalesce(i.used_by_account_id::text, '-') = b.used_by and coalesce(i.signup_deleted_at::text, '-') = b.signup_deleted);" ;;
      *) fail "invites do central em uso com UMA só das 2 colunas da 0004: nada foi mudado" ;;
    esac
    {
      echo "begin;"
      echo "create temp table b_accounts (id uuid, status text, h_pwd text, h_tact text, h_tpend text, h_rec text) on commit drop;"
      echo "create temp table b_memberships (account_id uuid, household_id uuid, role text, left_at text) on commit drop;"
      echo "create temp table b_households (id uuid, db_name text, status text) on commit drop;"
      echo "create temp table b_invites (id uuid, kind text, household_id text, expires_at text, used_at text, revoked_at text, used_by text, signup_deleted text) on commit drop;"
      echo "create temp table b_deletion_requests (id uuid, status text, done_at text) on commit drop;"
      echo "create temp table b_admin_users (id uuid, h_pwd text, h_tact text, h_tpend text, h_rec text) on commit drop;"
      echo "create temp table g_acc (id uuid, h_pwd text, h_tact text, h_tpend text, h_rec text) on commit drop;"
      echo "create temp table g_adm (id uuid, h_pwd text, h_tact text, h_tpend text, h_rec text) on commit drop;"
      for tb in accounts memberships households invites deletion_requests admin_users; do
        echo "copy b_$tb from stdin with (format text, delimiter '|');"
        awk -F'|' -v t="$tb" '$1 == t { sub("^" t "[|]", ""); print }' "$base"
        echo '\.'
      done
      echo "copy g_acc from stdin;"
      cat "$W/g_acc"
      echo '\.'
      echo "copy g_adm from stdin;"
      cat "$W/g_adm"
      echo '\.'
      cat <<SQL
select 'ret|accounts|' || count(*) from b_accounts b where not exists (select 1 from public.accounts a where a.id = b.id and (a.status::text = b.status or a.status::text = 'active'));
select 'ret|memberships|' || count(*) from b_memberships b where b.left_at = '-' and not exists (select 1 from public.memberships m where m.account_id = b.account_id and m.household_id = b.household_id and m.role::text = b.role and m.left_at is null);
select 'ret|households|' || count(*) from b_households b where not exists (select 1 from public.households h where h.id = b.id and h.db_name = b.db_name and h.status::text = b.status);
select 'ret|invites|' || count(*) from b_invites b where b.used_at = '-' and b.revoked_at = '-' and not exists (select 1 from public.invites i where i.id = b.id and i.used_at is null and i.revoked_at is null and i.kind::text = b.kind and coalesce(i.household_id::text, '-') = b.household_id and i.expires_at >= b.expires_at::timestamptz);
$INV_CONTA
select 'ret|deletion_requests|' || count(*) from (
  select d.id from public.deletion_requests d where not exists (select 1 from b_deletion_requests b where b.id = d.id and b.status = d.status::text and b.done_at = coalesce(d.done_at::text, '-'))
  union
  select b.id from b_deletion_requests b where not exists (select 1 from public.deletion_requests d where d.id = b.id and b.status = d.status::text and b.done_at = coalesce(d.done_at::text, '-'))
) x;
select 'ret|admin_users|' || count(*) from b_admin_users b where not exists (select 1 from public.admin_users a where a.id = b.id);
select 'novo|accounts|' || count(*) from public.accounts a where not exists (select 1 from b_accounts b where b.id = a.id);
select 'novo|memberships|' || count(*) from public.memberships m where not exists (select 1 from b_memberships b where b.account_id = m.account_id) or exists (select 1 from b_memberships b where b.account_id = m.account_id and b.left_at <> '-' and m.left_at is null);
select 'novo|households|' || count(*) from public.households h where not exists (select 1 from b_households b where b.id = h.id);
select 'novo|invites|' || count(*) from public.invites i where not exists (select 1 from b_invites b where b.id = i.id);
select 'novo|admin_users|' || count(*) from public.admin_users a where not exists (select 1 from b_admin_users b where b.id = a.id);
with cur as (
  select a.id,
    encode(sha256(convert_to(format('%L', a.password_hash), 'UTF8')), 'hex') as h_pwd,
    encode(sha256(convert_to(format('%L,%L', a.totp_secret, a.totp_enabled_at), 'UTF8')), 'hex') as h_tact,
    encode(sha256(convert_to(format('%L,%L', a.totp_pending_secret, a.pending_recovery_code_hashes), 'UTF8')), 'hex') as h_tpend,
    encode(sha256(convert_to(format('%L', a.recovery_code_hashes), 'UTF8')), 'hex') as h_rec
  from public.accounts a
)
select 'mistura|accounts|' || count(*)
from cur c join b_accounts b on b.id = c.id join g_acc g on g.id = c.id
where (c.h_tact <> b.h_tact or c.h_tpend <> b.h_tpend or c.h_rec <> b.h_rec)
  and ((c.h_tact = b.h_tact and b.h_tact <> g.h_tact) or (c.h_tpend = b.h_tpend and b.h_tpend <> g.h_tpend) or (c.h_rec = b.h_rec and b.h_rec <> g.h_rec) or (c.h_rec <> b.h_rec and b.h_rec <> g.h_rec and c.h_tact = b.h_tact));
with cur as (
  select a.id,
    encode(sha256(convert_to(format('%L', a.password_hash), 'UTF8')), 'hex') as h_pwd,
    encode(sha256(convert_to(format('%L,%L', a.totp_secret, a.totp_enabled_at), 'UTF8')), 'hex') as h_tact,
    encode(sha256(convert_to(format('%L', a.totp_pending_secret), 'UTF8')), 'hex') as h_tpend,
    encode(sha256(convert_to(format('%L', a.recovery_code_hashes), 'UTF8')), 'hex') as h_rec
  from public.admin_users a
)
select 'mistura|admin_users|' || count(*)
from cur c join b_admin_users b on b.id = c.id join g_adm g on g.id = c.id
where (c.h_tact <> b.h_tact or c.h_tpend <> b.h_tpend or c.h_rec <> b.h_rec)
  and ((c.h_tact = b.h_tact and b.h_tact <> g.h_tact) or (c.h_tpend = b.h_tpend and b.h_tpend <> g.h_tpend) or (c.h_rec = b.h_rec and b.h_rec <> g.h_rec) or (c.h_rec <> b.h_rec and b.h_rec <> g.h_rec and c.h_tact = b.h_tact));
\copy (select a.id, a.password_hash from public.accounts a join b_accounts b on b.id = a.id where encode(sha256(convert_to(format('%L', a.password_hash), 'UTF8')), 'hex') <> b.h_pwd) to '$W/c_acc_pwd'
\copy (select a.id, a.totp_secret, a.totp_enabled_at from public.accounts a join b_accounts b on b.id = a.id where encode(sha256(convert_to(format('%L,%L', a.totp_secret, a.totp_enabled_at), 'UTF8')), 'hex') <> b.h_tact) to '$W/c_acc_tact'
\copy (select a.id, a.totp_pending_secret, a.pending_recovery_code_hashes from public.accounts a join b_accounts b on b.id = a.id where encode(sha256(convert_to(format('%L,%L', a.totp_pending_secret, a.pending_recovery_code_hashes), 'UTF8')), 'hex') <> b.h_tpend) to '$W/c_acc_tpend'
\copy (select a.id, a.recovery_code_hashes from public.accounts a join b_accounts b on b.id = a.id where encode(sha256(convert_to(format('%L', a.recovery_code_hashes), 'UTF8')), 'hex') <> b.h_rec) to '$W/c_acc_rec'
\copy (select a.id, a.password_hash from public.admin_users a join b_admin_users b on b.id = a.id where encode(sha256(convert_to(format('%L', a.password_hash), 'UTF8')), 'hex') <> b.h_pwd) to '$W/c_adm_pwd'
\copy (select a.id, a.totp_secret, a.totp_enabled_at from public.admin_users a join b_admin_users b on b.id = a.id where encode(sha256(convert_to(format('%L,%L', a.totp_secret, a.totp_enabled_at), 'UTF8')), 'hex') <> b.h_tact) to '$W/c_adm_tact'
\copy (select a.id, a.totp_pending_secret from public.admin_users a join b_admin_users b on b.id = a.id where encode(sha256(convert_to(format('%L', a.totp_pending_secret), 'UTF8')), 'hex') <> b.h_tpend) to '$W/c_adm_tpend'
\copy (select a.id, a.recovery_code_hashes from public.admin_users a join b_admin_users b on b.id = a.id where encode(sha256(convert_to(format('%L', a.recovery_code_hashes), 'UTF8')), 'hex') <> b.h_rec) to '$W/c_adm_rec'
\copy (select id, totp_last_step from public.accounts) to '$W/s_acc'
\copy (select id, totp_last_step from public.admin_users) to '$W/s_adm'
commit;
SQL
    } | psql -X -q -tA -v ON_ERROR_STOP=1 -d "$CENTRAL" >"$W/ret" 2>/dev/null || fail "não consegui comparar o central em uso com a linha de base: nada foi mudado"
    while IFS='|' read -r k tb q; do
      [ "$q" = 0 ] && continue
      case "$k" in
        ret) fail "RETIRADA OU REDUÇÃO DE ACESSO depois da linha de base em $tb ($q): a volta devolveria acesso retirado ou reabriria convite. Nada foi mudado. Decisão de quem deu a ordem, com a segurança" ;;
        novo) fail "há $q cadastro(s) novo(s) em $tb depois da linha de base: a volta os apagaria. Nada foi mudado. Decisão de quem deu a ordem" ;;
        mistura) fail "MISTURA de credenciais históricas e novas em $tb ($q): o segundo fator ou a recuperação misturaria valores da cópia com o central antigo. Nada foi mudado. Decisão de quem deu a ordem, com a segurança" ;;
      esac
    done <"$W/ret"
    ok "nenhuma retirada de acesso, cadastro novo nem mistura de credenciais depois da linha de base"
    ok "credenciais a transportar (somente o que mudou desde a base): contas(senha=$(wc -l <"$W/c_acc_pwd" | tr -d ' '), totp=$(wc -l <"$W/c_acc_tact" | tr -d ' '), pend=$(wc -l <"$W/c_acc_tpend" | tr -d ' '), rec=$(wc -l <"$W/c_acc_rec" | tr -d ' ')) | painel(senha=$(wc -l <"$W/c_adm_pwd" | tr -d ' '), totp=$(wc -l <"$W/c_adm_tact" | tr -d ' '), pend=$(wc -l <"$W/c_adm_tpend" | tr -d ' '), rec=$(wc -l <"$W/c_adm_rec" | tr -d ' '))"
  fi
  mo="$(mx "$GUARD_C")" || fail "não li a versão de sessão do central antigo"
  mn="$(mx "$CENTRAL")" || mn=0
  printf '%s%s' "$mn" "$mo" | grep -Eq '^[0-9]+$' || fail "versão de sessão ilegível"
  SV=$(($(date +%s) - 1767225600))
  [ $((mn + 1)) -le "$SV" ] || SV=$((mn + 1))
  [ $((mo + 1)) -le "$SV" ] || SV=$((mo + 1))
  [ "$SV" -lt 2000000000 ] || fail "versão de sessão calculada grande demais"
  {
    echo "begin;"
    echo "create temp table c_acc_pwd (id uuid, password_hash text) on commit drop;"
    echo "create temp table c_acc_tact (id uuid, totp_secret text, totp_enabled_at timestamptz) on commit drop;"
    echo "create temp table c_acc_tpend (id uuid, totp_pending_secret text, pending_recovery_code_hashes text[]) on commit drop;"
    echo "create temp table c_acc_rec (id uuid, recovery_code_hashes text[]) on commit drop;"
    echo "create temp table c_adm_pwd (id uuid, password_hash text) on commit drop;"
    echo "create temp table c_adm_tact (id uuid, totp_secret text, totp_enabled_at timestamptz) on commit drop;"
    echo "create temp table c_adm_tpend (id uuid, totp_pending_secret text) on commit drop;"
    echo "create temp table c_adm_rec (id uuid, recovery_code_hashes text[]) on commit drop;"
    echo "create temp table s_acc (id uuid, step bigint) on commit drop;"
    echo "create temp table s_adm (id uuid, step bigint) on commit drop;"
    for tb in c_acc_pwd c_acc_tact c_acc_tpend c_acc_rec c_adm_pwd c_adm_tact c_adm_tpend c_adm_rec s_acc s_adm; do
      echo "copy $tb from stdin;"
      cat "$W/$tb"
      echo '\.'
    done
    cat <<SQL
update public.accounts a set password_hash = c.password_hash from c_acc_pwd c where c.id = a.id;
update public.accounts a set totp_secret = c.totp_secret, totp_enabled_at = c.totp_enabled_at from c_acc_tact c where c.id = a.id;
update public.accounts a set totp_pending_secret = c.totp_pending_secret, pending_recovery_code_hashes = c.pending_recovery_code_hashes from c_acc_tpend c where c.id = a.id;
update public.accounts a set recovery_code_hashes = c.recovery_code_hashes from c_acc_rec c where c.id = a.id;
update public.admin_users a set password_hash = c.password_hash from c_adm_pwd c where c.id = a.id;
update public.admin_users a set totp_secret = c.totp_secret, totp_enabled_at = c.totp_enabled_at from c_adm_tact c where c.id = a.id;
update public.admin_users a set totp_pending_secret = c.totp_pending_secret from c_adm_tpend c where c.id = a.id;
update public.admin_users a set recovery_code_hashes = c.recovery_code_hashes from c_adm_rec c where c.id = a.id;
update public.accounts a set totp_last_step = s.step from s_acc s where s.id = a.id and s.step is not null and (a.totp_last_step is null or s.step > a.totp_last_step);
update public.admin_users a set totp_last_step = s.step from s_adm s where s.id = a.id and s.step is not null and (a.totp_last_step is null or s.step > a.totp_last_step);
update public.accounts set session_version = $SV;
update public.admin_users set session_version = $SV;
commit;
SQL
  } | psql -X -q -v ON_ERROR_STOP=1 -d "$GUARD_C" >/dev/null 2>&1 || fail "não consegui aplicar credenciais, último passo e sessões no central antigo (nada foi renomeado)"
  ok "central antigo: apenas credenciais mudadas desde a base, último passo do autenticador e sessões (acima dos dois centrais e do relógio) aplicados"
fi
# Reconfirmar zero conexões imediatamente ANTES da transação de volta e montar listas deduplicadas/validadas de grantees ao vivo.
n="$(conexoes)" || fail "não reli as conexões antes da transação de volta"
[ "$n" = 0 ] || fail "apareceu $n conexão(ões) antes da volta: nada foi renomeado"
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$acao" = troca ] || continue
  P -d postgres -c "select distinct coalesce(pg_get_userbyid(nullif(a.grantee, 0)), 'PUBLIC') from pg_database d cross join lateral aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where d.datname = '$banco' and a.grantee <> d.datdba order by 1" >"$W/live_falhou_$suf" || fail "não li a ACL ao vivo de $banco antes da volta"
  {
    printf '%s\n' PUBLIC finah_app finah_provisioner finah_admin
    cat "$W/live_falhou_$suf"
  } | sort -u >"$W/rev_falhou_$suf"
  grep -Evx '(PUBLIC|[a-z_][a-z0-9_]*)' "$W/rev_falhou_$suf" >/dev/null 2>&1 && fail "grantee inválido na ACL ao vivo de $banco (falhou_*): nada foi renomeado"
  P -d postgres -c "select distinct coalesce(pg_get_userbyid(nullif(a.grantee, 0)), 'PUBLIC') from pg_database d cross join lateral aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where d.datname = '$guard' and a.grantee <> d.datdba order by 1" >"$W/live_guard_$suf" || fail "não li a ACL ao vivo de $guard antes da volta"
  {
    printf '%s\n' PUBLIC finah_app finah_provisioner finah_admin
    cat "$W/live_guard_$suf"
    awk -F'|' '{ print $1 }' "$V/troca/$suf/acl"
  } | sort -u >"$W/rev_guard_$suf"
  grep -Evx '(PUBLIC|[a-z_][a-z0-9_]*)' "$W/rev_guard_$suf" >/dev/null 2>&1 && fail "grantee inválido na lista de limpeza de $guard: nada foi renomeado"
done <"$W/t"
# 4. A volta: UMA conexão, UMA transação.
PASSO=troca
{
  echo "begin;"
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    [ "$acao" = troca ] || continue
    falhou="falhou_${CARIMBO}_${suf}"
    dono="$(cat "$V/troca/$suf/dono")"
    echo "alter database \"$banco\" rename to \"$falhou\";"
    echo "alter database \"$guard\" rename to \"$banco\";"
    if [ "$tipo" = familia ] && [ "$suf" != principal ]; then echo "alter database \"$falhou\" owner to \"$SU\";"; fi
    while IFS= read -r rg; do
      [ -n "$rg" ] || continue
      [ "$rg" = "$SU" ] && continue
      if [ "$rg" = PUBLIC ]; then rge=public; else rge="\"$rg\""; fi
      echo "revoke all on database \"$falhou\" from $rge;"
    done <"$W/rev_falhou_$suf"
    while IFS= read -r rg; do
      [ -n "$rg" ] || continue
      [ "$rg" = "$SU" ] && continue
      if [ "$rg" = PUBLIC ]; then rge=public; else rge="\"$rg\""; fi
      echo "revoke all on database \"$banco\" from $rge;"
    done <"$W/rev_guard_$suf"
    echo "alter database \"$banco\" owner to \"$dono\";"
    if [ "$dono" != "$SU" ]; then
      IFS='|' read -r dp_c dp_cr dp_t <"$V/troca/$suf/dono-privs"
      if [ "$dp_c" = t ]; then echo "grant connect on database \"$banco\" to \"$dono\";"; else echo "revoke connect on database \"$banco\" from \"$dono\";"; fi
      if [ "$dp_cr" = t ]; then echo "grant create on database \"$banco\" to \"$dono\";"; else echo "revoke create on database \"$banco\" from \"$dono\";"; fi
      if [ "$dp_t" = t ]; then echo "grant temporary on database \"$banco\" to \"$dono\";"; else echo "revoke temporary on database \"$banco\" from \"$dono\";"; fi
    fi
    while IFS='|' read -r g p gr; do
      [ -n "$g" ] || continue
      if [ "$g" = PUBLIC ]; then ge=public; else ge="\"$g\""; fi
      if [ "$gr" = t ]; then opt=" with grant option"; else opt=""; fi
      echo "grant $p on database \"$banco\" to $ge$opt;"
    done <"$V/troca/$suf/acl"
  done <"$W/t"
  echo "commit;"
} | psql -X -q -v ON_ERROR_STOP=1 -d postgres >/dev/null 2>&1 || echo "AVISO   a transação da volta devolveu erro; o estado será decidido pelos nomes"
voltou=0
intactos=0
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$acao" = troca ] || continue
  falhou="falhou_${CARIMBO}_${suf}"
  em="$(P -d postgres -c "select '' || (select count(*) from pg_database where datname = '$banco') || (select count(*) from pg_database where datname = '$guard') || (select count(*) from pg_database where datname = '$falhou')")" || { echo "SAIDA 20"; fail "não li os nomes depois da volta: serviços PARADOS, chame o responsável técnico"; }
  case "$em" in
    101) voltou=$((voltou + 1)) ;;
    110) intactos=$((intactos + 1)) ;;
    *) echo "SAIDA 20"; fail "estado dos nomes de $suf inesperado ($em): serviços PARADOS, chame o responsável técnico" ;;
  esac
done <"$W/t"
if [ "$voltou" -ge 1 ] && [ "$intactos" = 0 ]; then
  ruins30=0
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    [ "$acao" = troca ] || continue
    falhou="falhou_${CARIMBO}_${suf}"
    o="$(P -d postgres -c "select pg_get_userbyid(datdba) from pg_database where datname = '$banco'")" || o=x
    [ "$o" = "$(cat "$V/troca/$suf/dono")" ] || { ruins30=1; echo "NÃO OK  dono do banco de $suf não é o original"; }
    dp_orig="$(cat "$V/troca/$suf/dono-privs")"
    dp_now="$(P -d postgres -c "select (case when has_database_privilege(d.datdba, d.datname, 'CONNECT') then 't' else 'f' end) || '|' || (case when has_database_privilege(d.datdba, d.datname, 'CREATE') then 't' else 'f' end) || '|' || (case when has_database_privilege(d.datdba, d.datname, 'TEMP') then 't' else 'f' end) from pg_database d where d.datname = '$banco'")" || dp_now=x
    case "$dp_now" in
      t\|t\|t | t\|t\|f)
        [ "$dp_now" = "$dp_orig" ] || { ruins30=1; echo "NÃO OK  privilégios do dono de $suf ($dp_now) diferem dos originais ($dp_orig)"; }
        ;;
      *)
        ruins30=1
        echo "NÃO OK  dono do banco de $suf sem privilégios obrigatórios CONNECT e CREATE (atual: $dp_now; original: $dp_orig)"
        ;;
    esac
    P -d postgres -c "select coalesce(pg_get_userbyid(nullif(a.grantee, 0)), 'PUBLIC') || '|' || a.privilege_type || '|' || case when a.is_grantable then 't' else 'f' end from pg_database d cross join lateral aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where d.datname = '$banco' and a.grantee <> d.datdba order by 1" >"$W/acl.agora" || { ruins30=1; echo "NÃO OK  não reli os privilégios de $suf"; continue; }
    sort "$V/troca/$suf/acl" >"$W/acl.orig"
    sort "$W/acl.agora" >"$W/acl.agora2"
    cmp -s "$W/acl.orig" "$W/acl.agora2" || { ruins30=1; echo "NÃO OK  privilégios do banco de $suf não são os originais"; }
    c="$(P -d postgres -c "select count(*) from pg_database d where d.datname = '$falhou' and not exists (select 1 from aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where a.grantee <> d.datdba)")" || c=x
    [ "$c" = 1 ] || { ruins30=1; echo "NÃO OK  o banco falhou de $suf não está fechado"; }
  done <"$W/t"
  if [ "$ruins30" = 0 ]; then
    ok "volta feita ($voltou banco(s)); bancos antigos de volta ao nome, dono e privilégios de antes; falhou_* fechados e GUARDADOS"
    echo "SAIDA 0"
    exit 0
  fi
  echo "SAIDA 30"
  fail "voltou, mas dono ou privilégios não conferem: serviços ficam PARADOS, chame o responsável técnico"
fi
if [ "$intactos" -ge 1 ] && [ "$voltou" = 0 ]; then
  echo "SAIDA 10"
  fail "a volta NÃO aconteceu (nada foi renomeado)"
fi
echo "SAIDA 20"
fail "volta pela metade: serviços PARADOS, chame o responsável técnico"
EOS
echo "== 0. Famílias em trânsito (1ª leitura, serviços ainda no ar; só leitura)"
eos b12 transito || para "há Família em trânsito, ou não consegui conferir, no central em uso. Nada foi parado nem trocado. Deixe os serviços como estão e avise o responsável técnico; a volta só é refeita com ordem escrita nova (provisioning que falhou precisa ser resolvido antes)."
echo "== 1. Parando app, worker, backup e provisioner"
dc stop -t 60 app worker backup provisioner >/dev/null || true
parados || para "app, worker, backup e provisioner não pararam todos (ou há instância extra/migrate/backfill ativo): não siga (chame o responsável técnico)"
INST_ATUAL="$(capturar_instancias)" || para "não li a identidade e o início das instâncias paradas"
export INST_ATUAL
bom "app, worker, backup e provisioner parados (inventário e identidades conferidos)"
NUNCA=sim
while IFS='|' read -r s _ ep; do
  [[ "$ep" =~ ^[0-9]+$ ]] && [ "$ep" -lt "$ts" ] || NUNCA=nao
done <<< "$INST_ATUAL"
export NUNCA
echo "== 2. Conferências e a volta"
saida_arq="$(mktemp)"
eos b12 volta | tee "$saida_arq"
code="${PIPESTATUS[0]}"
saida="$(sed -n 's/^SAIDA //p' "$saida_arq" | tail -n 1)"
rm -f "$saida_arq"
case "$code:$saida" in
  0:0)
    echo "VOLTOU. Subindo app, worker, backup e provisioner."
    sobe && bom "docker compose up retornou 0" || ruim "docker compose up falhou"
    ok_saude=0
    ok_serv=0
    c=000
    for i in $(seq 1 36); do
      c="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3000/api/health 2>/dev/null)" || c=000
      [ "$c" = 200 ] && ok_saude=1
      if [ "$ok_saude" = 1 ] && todos_no_ar; then ok_serv=1; break; fi
      sleep 5
    done
    [ "$ok_saude" = 1 ] && bom "/api/health devolveu 200" || ruim "/api/health não devolveu 200 em 3 minutos (último código $c)"
    [ "$ok_serv" = 1 ] && bom "app, worker, backup, provisioner e db: todos running/healthy (1 instância cada)" || ruim "nem todos os serviços (app, worker, backup, provisioner, db) ficaram running/healthy em 3 minutos"
    echo "== 3. Conferência pós-subida da fila e relato das versões de migração devolvidas"
    eos b12 pos && bom "fila e versões devolvidas conferidas" || ruim "divergência na fila ou nas versões devolvidas (acima; app já está no ar)"
    echo "Os bancos falhou_${CARIMBO}_* ficaram FECHADOS e guardados (não apague nenhum sem antes copiar TODOS os do conjunto). Entre manualmente no app e confira."
    [ "$ruins" = 0 ]
    ;;
  *:10) echo "A volta NÃO aconteceu; os bancos em uso são os mesmos de antes e os serviços seguem PARADOS. Guarde só este texto e avise o responsável técnico (subir de novo só com ordem escrita)." ; exit 1 ;;
  *:11) echo "A volta NÃO aconteceu: há Família em trânsito, ou não consegui conferir, na 2ª leitura. Os bancos em uso são os mesmos de antes e os serviços seguem PARADOS. NÃO suba nada e NÃO repita o comando. Guarde só este texto e avise o responsável técnico (nova tentativa só com ordem escrita)." ; exit 1 ;;
  *) echo "ESTADO INCERTO ou voltou com donos/privilégios fora do original. NÃO suba nada e NÃO repita o comando. Guarde só este texto e avise o responsável técnico agora." ; exit 1 ;;
esac
