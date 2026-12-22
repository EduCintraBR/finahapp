#!/usr/bin/env bash
# Volta do dado com dois bancos, blocos 0 a 11. Um bloco por chamada, na ordem.
# Uso: APP_DIR=... DEPLOY_STATE_DIR=... [DIAG_DIR=...] bash scripts/troca-dois-bancos.sh <0 a 11>
#   APP_DIR           pasta do app no servidor (caminho absoluto)
#   DEPLOY_STATE_DIR  pasta do estado de deploy (caminho absoluto, tem que existir)
#   DIAG_DIR          pasta base do diagnóstico local (caminho absoluto; blocos 5, 8 e 11)
# Os demais valores vêm dos export da ordem escrita, feitos antes da chamada.
set -u
export LC_ALL=C
umask 077
# Nada lê da entrada padrão: um comando sem redirecionamento recebe fim de arquivo, não o terminal.
exec </dev/null
bons=0
ruins=0

bom() { bons=$((bons + 1)); echo "OK      $*"; }
ruim() { ruins=$((ruins + 1)); echo "NÃO OK  $*"; }
titulo() { echo; echo "== $* =="; }
para() { echo "PAROU: $*"; exit 1; }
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
# Identidade da imagem aprovada (IMG_ID da ordem): finah:local, app, worker, provisioner e migrate devem bater exatamente.
imagem_ok() {
  local img_ref="${IMG_ID:-}" img_loc mig_name img_mig cid img_c cnt s
  [[ "$img_ref" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  img_loc="$(docker image inspect --format '{{.Id}}' finah:local 2>/dev/null </dev/null)" || return 1
  [ "$img_loc" = "$img_ref" ] || return 1
  mig_name="$(dc config | awk '/^  migrate:/{f=1;next} f && /^  [A-Za-z0-9_-]+:/{f=0} f && /^    image:/{gsub(/["'\'']/, "", $2); print $2; exit}')" || return 1
  [ -n "$mig_name" ] || return 1
  img_mig="$(docker image inspect --format '{{.Id}}' "$mig_name" 2>/dev/null </dev/null)" || return 1
  [ "$img_mig" = "$img_ref" ] || return 1
  for s in app worker provisioner; do
    cnt=0
    while IFS= read -r cid; do
      [ -n "$cid" ] || continue
      cnt=$((cnt + 1))
      img_c="$(docker inspect --format '{{.Image}}' "$cid" 2>/dev/null </dev/null)" || return 1
      [ "$img_c" = "$img_ref" ] || return 1
    done <<< "$(dc ps -a -q "$s")"
    [ "$cnt" -eq 1 ] || return 1
  done
  while IFS= read -r cid; do
    [ -n "$cid" ] || continue
    img_c="$(docker inspect --format '{{.Image}}' "$cid" 2>/dev/null </dev/null)" || return 1
    [ "$img_c" = "$img_ref" ] || return 1
  done <<< "$(dc ps -a -q migrate)"
}
# Lê journals reais da imagem do app e confirma que a imagem tem banco central (nunca anterior a ele).
ler_journals() {
  local out
  out="$(docker compose run --rm --no-deps -T --entrypoint node app -e '
const fs = require("fs");
if (!fs.existsSync("/app/dist/central.mjs") || !fs.existsSync("/app/dist/households.mjs")) process.exit(2);
const jc = JSON.parse(fs.readFileSync("/app/drizzle-central/meta/_journal.json", "utf8"));
const jf = JSON.parse(fs.readFileSync("/app/drizzle/meta/_journal.json", "utf8"));
if (!Array.isArray(jc.entries) || !Array.isArray(jf.entries) || jc.entries.length < 4 || jf.entries.length < 1) process.exit(3);
if (!jc.entries.some((e) => e && e.tag === "0003_account_audit_and_close_backfill")) process.exit(4);
const ok = (es) => es.every((e) => e && typeof e.tag === "string" && /^[0-9A-Za-z_]+$/.test(e.tag) && Number.isInteger(e.when) && e.when > 0);
if (!ok(jc.entries) || !ok(jf.entries)) process.exit(5);
console.log("MC=" + jc.entries.length);
console.log("MF=" + jf.entries.length);
console.log("ULT_C=" + jc.entries[jc.entries.length - 1].tag);
console.log("ULT_F=" + jf.entries[jf.entries.length - 1].tag);
console.log("J_CENTRAL=" + jc.entries.map((e) => e.when).join(","));
console.log("J_FAMILIA=" + jf.entries.map((e) => e.when).join(","));
' </dev/null 2>/dev/null)" || return 1
  MC="$(printf '%s\n' "$out" | sed -n 's/^MC=//p' | head -n 1)"
  MF="$(printf '%s\n' "$out" | sed -n 's/^MF=//p' | head -n 1)"
  ULT_C="$(printf '%s\n' "$out" | sed -n 's/^ULT_C=//p' | head -n 1)"
  ULT_F="$(printf '%s\n' "$out" | sed -n 's/^ULT_F=//p' | head -n 1)"
  J_CENTRAL="$(printf '%s\n' "$out" | sed -n 's/^J_CENTRAL=//p' | head -n 1)"
  J_FAMILIA="$(printf '%s\n' "$out" | sed -n 's/^J_FAMILIA=//p' | head -n 1)"
  [[ "$MC" =~ ^[0-9]+$ ]] && [[ "$MF" =~ ^[0-9]+$ ]] || return 1
  [[ "$ULT_C" =~ ^[0-9A-Za-z_]+$ ]] && [[ "$ULT_F" =~ ^[0-9A-Za-z_]+$ ]] || return 1
  [[ "$J_CENTRAL" =~ ^[0-9]+(,[0-9]+)*$ ]] && [[ "$J_FAMILIA" =~ ^[0-9]+(,[0-9]+)*$ ]] || return 1
  export MC MF ULT_C ULT_F J_CENTRAL J_FAMILIA
}
# Lê dispositivo e espaço livre (KiB) do volume de dados do Postgres no contêiner db.
ler_pgdata_df() {
  local out
  out="$(dc exec -T db sh -c 'df -Pk "${PGDATA:-/var/lib/postgresql/data}" | awk "NR==2 {print \$1 \"|\" \$4}"')" || return 1
  PGDATA_DEV="${out%%|*}"
  PGDATA_FREE_KB="${out#*|}"
  [ -n "$PGDATA_DEV" ] && [[ "$PGDATA_FREE_KB" =~ ^[0-9]+$ ]] || return 1
  export PGDATA_DEV PGDATA_FREE_KB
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

# ==================== bloco 0 ====================
bloco0() {
echo "Volta do dado com dois bancos, bloco 0 (só leitura): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"

titulo "1. Hora"
h="$(TZ=America/Sao_Paulo date +%H%M)"
if janela_ruim; then ruim "agora é $h (Brasília): janela da geração diária (00h05) ou da cópia das 03h, espere"; else bom "fora das janelas de 00h05 e 03h (22h30 a 00h30 e 01h15 a 03h30) ($h)"; fi

titulo "2. Estado do deploy, imagem aprovada com banco central e condição de parada"
for f in publicacao-pendente rollback-travado; do
  if [ -e "$E/$f" ] || [ -L "$E/$f" ]; then ruim "$f EXISTE (volta com publicação pela metade mistura dois problemas; chame o responsável técnico)"; else bom "$f não existe"; fi
done
img_loc="$(docker image inspect --format '{{.Id}}' finah:local 2>/dev/null </dev/null)" || img_loc=""
if [[ "$img_loc" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "IMG_ID=$img_loc"
  if [ -n "${IMG_ID:-}" ] && [ "$IMG_ID" != "$img_loc" ]; then
    ruim "IMG_ID da ordem difere da imagem finah:local ($img_loc)"
  else
    IMG_ID="$img_loc"
    export IMG_ID
    imagem_ok && bom "finah:local, app, worker, provisioner e migrate usam a mesma imagem ($IMG_ID)" || ruim "finah:local, app, worker, provisioner ou migrate divergem da imagem $IMG_ID (condição de parada)"
  fi
else
  ruim "finah:local ausente ou ilegível: condição de parada"
fi

titulo "3. Serviços: inventário completo, 1 instância saudável por serviço de dados, migrate e backfill parados"
if PS="$(inv_ps)"; then
  bom "serviços conhecidos e sem migrate/backfill ativos"
  if todos_no_ar; then
    bom "app, db, worker, backup e provisioner: exatamente 1 instância running/healthy cada"
  else
    ruim "app, db, worker, backup ou provisioner fora do estado esperado (1 instância running/healthy cada)"
  fi
else
  ruim "falha ao ler o inventário de serviços, serviço desconhecido ou migrate/backfill ativo"
fi

titulo "4. Prova de imagem com banco central e journals (valores de MIG_CENTRAL e MIG_FAMILIA da ordem)"
if ler_journals; then
  bom "imagem com banco central confirmada (dist/central.mjs, dist/households.mjs e 0003_account_audit_and_close_backfill presentes)"
  bom "central: $MC migrações (última $ULT_C); Famílias: $MF migrações (última $ULT_F)"
else
  ruim "imagem sem banco central ou journals ilegíveis: este script não serve"
fi

titulo "5. Leitura dos bancos, espaço (Postgres e /backups) e cópias locais"
ler_pgdata_df && bom "espaço do volume do Postgres lido" || ruim "não li o espaço do volume do Postgres"
IFS= read -r -d '' EOS_b0 <<'EOS' || true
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
# Confere espaço nos dois destinos (Postgres e /backups), somando necessidades quando compartilham disco (1 MB = 1024 KiB).
confere_espaco() { # confere_espaco <db_bytes> <bk_need_mb> <rotulo_bk>
  local db_b="$1" bk_need="$2" rot_bk="$3" pg_dev="${PGDATA_DEV:-}" pg_kb="${PGDATA_FREE_KB:-}" bk_df bk_dev bk_kb
  local db_mb pg_need pg_free bk_free min_free tot_need
  [ -n "$pg_dev" ] && printf '%s' "$pg_kb" | grep -Eq '^[0-9]+$' || fail "espaço livre do volume do Postgres não informado"
  bk_df="$(df -Pk /backups | awk 'NR == 2 { print $1 "|" $4 }')" || fail "não consegui medir o disco de /backups"
  bk_dev="${bk_df%%|*}"
  bk_kb="${bk_df#*|}"
  [ -n "$bk_dev" ] && printf '%s' "$bk_kb" | grep -Eq '^[0-9]+$' || fail "espaço livre de /backups ilegível"
  db_mb=$(((db_b + 1048575) / 1048576))
  pg_need=$((db_mb * 2 + 1024))
  pg_free=$((pg_kb / 1024))
  bk_free=$((bk_kb / 1024))
  if [ "$pg_dev" = "$bk_dev" ]; then
    tot_need=$((pg_need + bk_need))
    min_free="$pg_free"
    [ "$bk_free" -lt "$min_free" ] && min_free="$bk_free"
    [ "$min_free" -ge "$tot_need" ] \
      && ok "mesmo disco para Postgres e /backups: livre ${min_free} MB, preciso de ${tot_need} MB (Postgres: 2x ${db_mb} MB + 1024 MB = ${pg_need} MB; /backups ${rot_bk}: ${bk_need} MB; 1 MB = 1024 KiB)" \
      || fail "mesmo disco para Postgres e /backups sem espaço: livre ${min_free} MB, preciso de ${tot_need} MB (Postgres ${pg_need} MB + /backups ${bk_need} MB)"
  else
    [ "$pg_free" -ge "$pg_need" ] \
      && ok "volume do Postgres: livre ${pg_free} MB, preciso de ${pg_need} MB (2x ${db_mb} MB + 1024 MB; 1 MB = 1024 KiB)" \
      || fail "volume do Postgres sem espaço: livre ${pg_free} MB, preciso de ${pg_need} MB (2x ${db_mb} MB + 1024 MB)"
    [ "$bk_free" -ge "$bk_need" ] \
      && ok "disco de /backups (${rot_bk}): livre ${bk_free} MB, preciso de ${bk_need} MB" \
      || fail "disco de /backups (${rot_bk}) sem espaço: livre ${bk_free} MB, preciso de ${bk_need} MB"
  fi
}
# Bloco 0, dentro do contêiner: só leitura. Nada é criado, apagado nem alterado.
echo "== 1. Central em uso"
P -d "$CENTRAL" -c "select 1" >/dev/null || fail "não consegui abrir o central ($CENTRAL)"
[ "$(P -d "$CENTRAL" -c "select count(*) from public.central_meta where key = 'backfill_closed'")" = 1 ] && ok "central tem a marca backfill_closed (contas já copiadas e fechadas)" || fail "central SEM a marca backfill_closed: a implantação do banco central não terminou; este script não serve"
n="$(P -d "$CENTRAL" -c "select count(*) from drizzle.__drizzle_migrations")" || fail "não li as migrações do central"
echo "        migrações registradas no central em uso: $n"
if prova_exclusao "$CENTRAL"; then ok "central em uso: nenhuma Família em remoção ou removida e nenhum pedido de exclusão"; else aviso "central em uso TEM exclusão ou pedido: os casos B e C ficam proibidos (o A segue possível)"; fi

echo "== 2. Famílias do central: dados para montar as linhas da ordem"
P -d "$CENTRAL" -c "select id || '|' || db_name || '|' || status || '|' || coalesce(schema_version, '-') from public.households order by id" >"$W/hh" || fail "não li as Famílias"
[ -s "$W/hh" ] || fail "o central não tem Família"
: >"$W/hh_vivas"
while IFS='|' read -r id db st sv; do
  uuid_valido "$id" && nome_de_banco_valido "$db" || fail "id ou banco de Família inválido no central"
  if [ "$db" = "$PGDATABASE" ]; then suf=principal; else suf="${db#hh_}"; fi
  case "$st" in active | blocked) alvo=entra-nos-backups; echo "$id|$db" >>"$W/hh_vivas" ;; *) alvo=FORA-DOS-BACKUPS ;; esac
  if existe_db "$db"; then m="$(P -d "$db" -c "select count(*) from drizzle.__drizzle_migrations" || echo ilegivel)"; else m=BANCO-AUSENTE; fi
  echo "        familia|$id|$db|sufixo=$suf|estado=$st|$alvo|migrações=$m|schema_version=$sv"
done <"$W/hh"
echo "        central|-|$CENTRAL|sufixo=central"
echo "        (nas linhas da ordem: restaurado_<CARIMBO>_<sufixo> e guardado_<CARIMBO>_<sufixo> para quem troca; - e - para quem fica)"

echo "== 3. Rodadas completas de cópia local (central e todas as Famílias ativas ou bloqueadas, com retrato; até 6, as mais novas)"
: >"$W/rod"
for s in daily weekly; do
  for f in /backups/central/$s/$CENTRAL-*.dump; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    b="${f##*/}"
    b="${b#$CENTRAL-}"
    echo "${b%.dump}" >>"$W/rod"
  done
done
sort -ru "$W/rod" | head -n 6 >"$W/rod6"
[ -s "$W/rod6" ] || aviso "nenhuma cópia local do central em /backups/central"
while IFS= read -r st; do
  [ -n "$st" ] || continue
  comp=nao
  for s in daily weekly; do [ -f "/backups/central/$s/$CENTRAL-$st.dump" ] && [ ! -L "/backups/central/$s/$CENTRAL-$st.dump" ] && [ -f "/backups/central/$s/$CENTRAL-$st.retrato" ] && [ ! -L "/backups/central/$s/$CENTRAL-$st.retrato" ] && comp=sim; done
  while IFS='|' read -r id db; do
    c=nao
    for s in daily weekly; do
      [ -f "/backups/households/$id/$s/$db-$st.dump" ] && [ ! -L "/backups/households/$id/$s/$db-$st.dump" ] && [ -f "/backups/households/$id/$s/$db-$st.retrato" ] && [ ! -L "/backups/households/$id/$s/$db-$st.retrato" ] && c=sim
    done
    [ "$c" = sim ] || comp=nao
  done <"$W/hh_vivas"
  echo "        rodada $st: completa=$comp"
done <"$W/rod6"

echo "== 4. Sobras de troca anterior e pastas protegidas (só nomes)"
P -d postgres -c "select datname from pg_database where datname ~ '^(restaurado|guardado|falhou)_[0-9]{8}_[0-9]{4}_' order by 1" >"$W/sobras" || fail "não li a lista de bancos"
if [ -s "$W/sobras" ]; then sed 's/^/        existe: /' "$W/sobras"; else ok "nenhum banco restaurado_, guardado_ ou falhou_"; fi
if [ -d /backups/volta ]; then ls -1 /backups/volta | sed 's/^/        em \/backups\/volta: /'; else ok "ainda não existe /backups/volta"; fi

echo "== 5. Conexões abertas (só quantas, por banco)"
P -d postgres -c "select datname || ': ' || count(*) from pg_stat_activity where backend_type = 'client backend' and datname is not null and pid <> pg_backend_pid() group by datname order by 1" | sed 's/^/        /' || fail "não li as conexões"

echo "== 6. Espaço nos dois destinos (Postgres: 2x soma dos bancos + 1024 MB; /backups: 1x soma + 1024 MB)"
bytes="$(P -d postgres -c "select coalesce(sum(pg_database_size(datname)), 0) from pg_database where datname not in ('postgres', 'template0', 'template1') and datname !~ '^(restaurado|guardado|falhou|verif)_'")" || fail "não medi os bancos"
case "$bytes" in '' | *[!0-9]*) fail "tamanho dos bancos ilegível" ;; esac
db_mb=$(((bytes + 1048575) / 1048576))
confere_espaco "$bytes" "$((db_mb + 1024))" "cópias protegidas e rodadas novas"
echo "FIM da leitura do bloco 0 (dentro do contêiner)."
EOS
eos b0 && bom "leitura dos bancos concluída (acima)" || ruim "a leitura dos bancos parou (acima)"

titulo "Resultado"
echo "$bons OK, $ruins NÃO OK"
echo "Lembrete: este caminho usa só cópia local gerada pelo backup.sh neste servidor."
[ "$ruins" = 0 ] && echo "TUDO OK para a leitura; com a ordem escrita aprovada (incluindo IMG_ID, PROCEDENCIA_LOCAL=sim e, em B/C, SIM_CIBER_DIA), siga para o bloco 1" || echo "HÁ NÃO OK: não siga; guarde só este texto e avise o responsável técnico"
}

# ==================== bloco 1 ====================
bloco1() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
RODADA="${RODADA:-}"
FIM1B="${FIM1B:-}"
echo "Volta do dado com dois bancos, bloco 1 (amarração; nada é escrito): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
[ "${PROCEDENCIA_LOCAL:-}" = sim ] || para "defina PROCEDENCIA_LOCAL=sim (só cópia local deste servidor)"
imagem_ok || para "IMG_ID da ordem não bate com finah:local, app, worker, provisioner ou migrate (condição de parada)"
ler_journals || para "imagem sem banco central ou journals ilegíveis: este script não serve"
[ "$MC" = "$MIG_CENTRAL" ] && [ "$MF" = "$MIG_FAMILIA" ] || para "a imagem traz $MC (central) e $MF (Famílias) migrações, mas a ordem diz $MIG_CENTRAL e $MIG_FAMILIA"
inv_ps >/dev/null || para "inventário de serviços inválido ou migrate/backfill ativo"
IFS= read -r -d '' EOS_b1 <<'EOS' || true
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
# Bloco 1 (fase 1), dentro do contêiner: amarra a ordem aos bancos e às cópias locais da MESMA rodada. Não escreve nada em banco.
exige_procedencia_local
printf '%s' "${RODADA:-}" | grep -Eq '^[0-9]{8}-[0-9]{6}$' || fail "RODADA inválida (aaaammdd-hhmmss, a da ordem)"
vivas
ok "LINHAS bate com as Famílias do central em uso"
if [ "$CASO" != A ]; then
  printf '%s' "${FIM1B:-}" | grep -Eq '^[0-9]{8}-[0-9]{6}$' || fail "defina FIM1B (aaaammdd-hhmmss em Brasília: hora de término da implantação do banco central, anotada ANTES do backup final)"
  awk -v a="$RODADA" -v b="$FIM1B" 'BEGIN {
    y = substr(b,1,4)+0; m = substr(b,5,2)+0; d = substr(b,7,2)+0
    hh = substr(b,10,2)+0; mi = substr(b,12,2)+0; ss = substr(b,14,2)+0
    if (y < 2000 || m < 1 || m > 12 || d < 1 || hh > 23 || mi > 59 || ss > 59) exit 1
    dim = (m==4||m==6||m==9||m==11) ? 30 : (m==2 ? ((y%4==0 && (y%100!=0 || y%400==0)) ? 29 : 28) : 31)
    if (d > dim) exit 1
    exit !(a > b)
  }' || fail "FIM1B ($FIM1B) inválido ou não anterior à rodada $RODADA: cópia sem contas; casos B e C recusam (FIM1B é antes do início do backup final, não o fim dele)"
  ok "rodada $RODADA é posterior ao fim da implantação do banco central ($FIM1B)"
  prova_exclusao "$CENTRAL" && ok "central em uso: nunca houve exclusão (zero Família fora de active/blocked, zero pedidos)" || fail "o central em uso tem exclusão ou pedido: casos B e C proibidos"
fi
n=0
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  if [ "$CASO" = A ] && [ "$acao" != troca ]; then continue; fi
  d="$(copia "$tipo" "$id" "$banco" "$RODADA")" || fail "sem cópia local da rodada $RODADA para $suf (procurei em daily e weekly${ORIGEM:+; origem $ORIGEM})"
  r="${d%.dump}.retrato"
  [ -f "$r" ] && [ ! -L "$r" ] || fail "a cópia de $suf não tem .retrato válido: não dá para conferir"
  grep -q '^data ' "$r" && grep -q '^tabela ' "$r" || fail "o retrato de $suf está incompleto"
  tl="$(sed -n 's/^tipo //p' "$r" | head -n 1)"
  if [ -z "$tl" ] && [ "${ORIGEM:-padrao}" = legado ] && [ "$tipo" = familia ]; then tl=familia; fi
  [ "$tl" = "$tipo" ] || fail "o retrato de $suf não é do tipo $tipo"
  pg_restore --list "$d" >/dev/null 2>&1 </dev/null || fail "a cópia de $suf não abre (pg_restore --list)"
  ok "$suf ($acao): $(stat -c %s "$d") bytes, $(date -r "$d" '+%d/%m %H:%M'), retrato do tipo $tipo, procedência local confirmada"
  n=$((n + 1))
done <"$W/t"
[ "$n" -ge 1 ] || fail "nenhuma cópia conferida"
[ "$CASO" = A ] || [ "$n" = "$(wc -l <"$W/t" | tr -d ' ')" ] || fail "casos B e C: falta cópia da mesma rodada para alguma linha"
echo "PRONTO  amarração conferida ($n cópias locais da rodada $RODADA). Nada foi escrito em banco."
EOS
eos b1
code=$?
[ "$code" = 0 ] && echo "Bloco 1: OK. Pode ir ao bloco 2 só com a ordem escrita aprovada." || echo "Bloco 1: NÃO OK (saída $code). Nada mudou. Guarde só este texto e avise o responsável técnico."
}

# ==================== bloco 2 ====================
bloco2() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
RODADA="${RODADA:-}"
echo "Volta do dado com dois bancos, bloco 2 (restaura em bancos novos e fechados; os em uso não mudam): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"
if janela_ruim; then para "agora é $(TZ=America/Sao_Paulo date +%H%M): janela da geração diária ou da cópia das 03h; espere"; fi
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
[ "${PROCEDENCIA_LOCAL:-}" = sim ] || para "defina PROCEDENCIA_LOCAL=sim (só cópia local deste servidor)"
imagem_ok || para "IMG_ID da ordem não bate com finah:local, app, worker, provisioner ou migrate (condição de parada)"
ler_journals || para "imagem sem banco central ou journals ilegíveis"
[ "$MC" = "$MIG_CENTRAL" ] && [ "$MF" = "$MIG_FAMILIA" ] || para "a imagem traz $MC (central) e $MF (Famílias) migrações, mas a ordem diz $MIG_CENTRAL e $MIG_FAMILIA"
inv_ps >/dev/null || para "inventário de serviços inválido ou migrate/backfill ativo"
ler_pgdata_df || para "não consegui medir o espaço do volume do Postgres"
IFS= read -r -d '' EOS_b2 <<'EOS' || true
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
# Confere espaço nos dois destinos (Postgres e /backups), somando necessidades quando compartilham disco (1 MB = 1024 KiB).
confere_espaco() { # confere_espaco <db_bytes> <bk_need_mb> <rotulo_bk>
  local db_b="$1" bk_need="$2" rot_bk="$3" pg_dev="${PGDATA_DEV:-}" pg_kb="${PGDATA_FREE_KB:-}" bk_df bk_dev bk_kb
  local db_mb pg_need pg_free bk_free min_free tot_need
  [ -n "$pg_dev" ] && printf '%s' "$pg_kb" | grep -Eq '^[0-9]+$' || fail "espaço livre do volume do Postgres não informado"
  bk_df="$(df -Pk /backups | awk 'NR == 2 { print $1 "|" $4 }')" || fail "não consegui medir o disco de /backups"
  bk_dev="${bk_df%%|*}"
  bk_kb="${bk_df#*|}"
  [ -n "$bk_dev" ] && printf '%s' "$bk_kb" | grep -Eq '^[0-9]+$' || fail "espaço livre de /backups ilegível"
  db_mb=$(((db_b + 1048575) / 1048576))
  pg_need=$((db_mb * 2 + 1024))
  pg_free=$((pg_kb / 1024))
  bk_free=$((bk_kb / 1024))
  if [ "$pg_dev" = "$bk_dev" ]; then
    tot_need=$((pg_need + bk_need))
    min_free="$pg_free"
    [ "$bk_free" -lt "$min_free" ] && min_free="$bk_free"
    [ "$min_free" -ge "$tot_need" ] \
      && ok "mesmo disco para Postgres e /backups: livre ${min_free} MB, preciso de ${tot_need} MB (Postgres: 2x ${db_mb} MB + 1024 MB = ${pg_need} MB; /backups ${rot_bk}: ${bk_need} MB; 1 MB = 1024 KiB)" \
      || fail "mesmo disco para Postgres e /backups sem espaço: livre ${min_free} MB, preciso de ${tot_need} MB (Postgres ${pg_need} MB + /backups ${bk_need} MB)"
  else
    [ "$pg_free" -ge "$pg_need" ] \
      && ok "volume do Postgres: livre ${pg_free} MB, preciso de ${pg_need} MB (2x ${db_mb} MB + 1024 MB; 1 MB = 1024 KiB)" \
      || fail "volume do Postgres sem espaço: livre ${pg_free} MB, preciso de ${pg_need} MB (2x ${db_mb} MB + 1024 MB)"
    [ "$bk_free" -ge "$bk_need" ] \
      && ok "disco de /backups (${rot_bk}): livre ${bk_free} MB, preciso de ${bk_need} MB" \
      || fail "disco de /backups (${rot_bk}) sem espaço: livre ${bk_free} MB, preciso de ${bk_need} MB"
  fi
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
# retrato <arquivo.retrato> <banco> <tipo> <rótulo>: o banco bate com o retrato do mesmo instante da cópia (contagens e, nas Famílias, saldos).
# No central, só as linhas "tabela pgboss." são ignoradas, dos dois lados (a fila não é restaurada).
retrato() {
  local r="$1" db="$2" tp="$3" rot="$4" data sql tl
  data="$(sed -n 's/^data //p' "$r" | head -n 1)"
  [ -n "$data" ] && grep -q '^tabela ' "$r" || fail "retrato incompleto ($rot)"
  tl="$(sed -n 's/^tipo //p' "$r" | head -n 1)"
  # Cópia de antes do central pode não ter a linha "tipo": só a cópia legado (caso A, Família principal) vale assim, como Família.
  if [ -z "$tl" ] && [ "${ORIGEM:-padrao}" = legado ] && [ "$tp" = familia ]; then tl=familia; fi
  [ "$tl" = "$tp" ] || fail "o retrato não é do tipo $tp ($rot)"
  if [ "$tp" = central ]; then sql=/usr/local/bin/retrato-tabelas.sql; else sql=/usr/local/bin/retrato.sql; fi
  { echo "data $data"; echo "tipo $tp"; psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$data" -d "$db" -f "$sql" </dev/null; } >"$W/ret.b" 2>/dev/null || fail "não consegui ler o banco para o retrato ($rot)"
  if [ "$tp" = central ]; then
    grep -v -E '^tabela pgboss\.' "$r" >"$W/ret.a" || true
    grep -v -E '^tabela pgboss\.' "$W/ret.b" >"$W/ret.c" || true
  else
    cp "$r" "$W/ret.a"
    cp "$W/ret.b" "$W/ret.c"
  fi
  awk -v rot="$rot" '
    { k = $1 " " $2; if (!(k in seen)) { seen[k] = 1; keys[++n] = k } }
    NR == FNR { a[k] = $3; next }
    { b[k] = $3 }
    END {
      for (i = 1; i <= n; i++) {
        k = keys[i]; split(k, p, " ")
        if (p[1] == "data" || p[1] == "tipo") continue
        okk = (k in a) && (k in b) && a[k] == b[k]
        if (p[1] == "tabela") {
          t++
          if (!okk) { td++; print "        " rot " " p[2] ": retrato " ((k in a) ? a[k] : "-") ", banco " ((k in b) ? b[k] : "-") }
        } else { s++; if (!okk) sd++ }
      }
      print "        " rot ": " t + 0 " tabelas e " s + 0 " saldos conferidos, " td + 0 " tabelas e " sd + 0 " saldos diferentes"
      exit (td + sd > 0)
    }' "$W/ret.a" "$W/ret.c" || fail "contagens ou saldos de $rot não batem com o retrato"
}
# Bloco 2 (fase 2), dentro do contêiner: serializado por carimbo; restaura cada cópia local que troca num banco NOVO e FECHADO (restaurado_...) e confere com o retrato.
# Os bancos em uso nunca são tocados. Falha: apaga SÓ os bancos cuja criação por ESTA execução foi confirmada e confere a remoção de cada um.
exige_procedencia_local
printf '%s' "${RODADA:-}" | grep -Eq '^[0-9]{8}-[0-9]{6}$' || fail "RODADA inválida"
vivas
mkdir -p /backups/volta
chmod 700 /backups/volta
LOCKDIR="/backups/volta/.lock-restaura-$CARIMBO"
if ! mkdir "$LOCKDIR" 2>/dev/null; then
  fail "já há outra execução do bloco 2 em andamento para o carimbo $CARIMBO (ou sobra de trava interrompida em $LOCKDIR: chame o responsável técnico)"
fi
trap 'rm -rf "$W" "$LOCKDIR"' EXIT
criados=""
limpa() {
  local x limpo=sim
  for x in $criados; do
    case "$x" in
      restaurado_${CARIMBO}_*)
        if ! psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "drop database if exists \"$x\" with (force)" >/dev/null 2>&1 </dev/null; then
          echo "NÃO OK  falha ao apagar o banco restaurado $x (ficou fechado no servidor; chame o responsável técnico)"
          limpo=nao
          continue
        fi
        if existe_db "$x"; then
          echo "NÃO OK  o banco restaurado $x ainda existe depois do drop (chame o responsável técnico)"
          limpo=nao
        fi
        ;;
    esac
  done
  [ "$limpo" = sim ]
}
quebra() {
  local msg="$*"
  if [ -z "$criados" ]; then
    echo "NÃO OK  $msg (nenhum banco foi criado por esta execução; os em uso não foram tocados)"
  elif limpa; then
    echo "NÃO OK  $msg (apaguei e confirmei a remoção só dos bancos restaurado_ criados por esta execução; os em uso não foram tocados)"
  else
    echo "NÃO OK  $msg (limpeza incompleta acima; NÃO repita sem o responsável técnico; os em uso não foram tocados)"
  fi
  exit 1
}
bytes=0
dump_bytes=0
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$acao" = troca ] || continue
  if existe_db "$rest"; then fail "já existe $rest (nome livre é condição; não apaguei nada)"; fi
  if existe_db "$guard"; then fail "já existe $guard (nome livre é condição)"; fi
  b="$(P -d postgres -c "select pg_database_size('$banco')")" || fail "não medi $banco"
  case "$b" in '' | *[!0-9]*) fail "tamanho de $banco ilegível" ;; esac
  bytes=$((bytes + b))
  d="$(copia "$tipo" "$id" "$banco" "$RODADA")" || fail "sem cópia local da rodada $RODADA para $suf"
  db_s="$(stat -c %s "$d")" || fail "não medi a cópia de $suf"
  dump_bytes=$((dump_bytes + db_s))
done <"$W/t"
dumps_mb=$(((dump_bytes + 1048575) / 1048576))
confere_espaco "$bytes" "$((dumps_mb * 3 + 512))" "3x cópias (${dumps_mb} MB) + 512 MB"
ok "nomes livres e espaço conferidos nos dois destinos"
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$acao" = troca ] || continue
  d="$(copia "$tipo" "$id" "$banco" "$RODADA")" || quebra "sem cópia local da rodada para $suf"
  criar_banco_fechado "$rest" >/dev/null 2>&1 </dev/null || quebra "não consegui criar $rest fechado (nenhum banco alheio foi tocado)"
  criados="$criados $rest"
  banco_fechado "$rest" 2>/dev/null || quebra "$rest ficou aberto para PUBLIC ou finah_admin"
  ex=""
  if [ "$tipo" = central ]; then ex="--exclude-schema=pgboss"; fi
  # shellcheck disable=SC2086
  pg_restore --no-owner --no-privileges --exit-on-error $ex --dbname="$rest" "$d" >/dev/null 2>&1 </dev/null || quebra "a cópia de $suf não restaurou"
  ok "restaurado: $rest (${tipo}${ex:+, sem a fila})"
  ( retrato "${d%.dump}.retrato" "$rest" "$tipo" "$suf" ) || quebra "o retrato de $suf não fechou"
  psql -X -q -d "$rest" -c "analyze" >/dev/null 2>&1 </dev/null && ok "estatísticas de $rest atualizadas" || aviso "analyze de $rest não rodou (o autovacuum faz depois)"
done <"$W/t"
echo "PRONTO  restaurados e conferidos com o retrato. Os bancos em uso não mudaram."
EOS
eos b2
code=$?
[ "$code" = 0 ] && echo "Bloco 2: OK. Próximo: bloco 3." || echo "Bloco 2: NÃO OK (saída $code). Os bancos em uso não mudaram. Guarde só este texto e avise o responsável técnico."
}

# ==================== bloco 3 ====================
bloco3() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
echo "Volta do dado com dois bancos, bloco 3 (conferências; só leitura): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
imagem_ok || para "IMG_ID da ordem não bate com finah:local, app, worker, provisioner ou migrate"
ler_journals || para "imagem sem banco central ou journals ilegíveis"
[ "$MC" = "$MIG_CENTRAL" ] && [ "$MF" = "$MIG_FAMILIA" ] || para "a imagem traz $MC (central) e $MF (Famílias) migrações, mas a ordem diz $MIG_CENTRAL e $MIG_FAMILIA"
IFS= read -r -d '' EOS_b3 <<'EOS' || true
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
# ---- conferência de migrações pelo histórico temporal (when do _journal.json, como src/db/household-migrate.ts) ----
# versao <banco> <lista_when_virgula> <modo: prefixo|exato> <rótulo>: recusa falha de leitura, histórico divergente ou banco à frente.
versao() {
  local db="$1" jlist="$2" modo="$3" rot="$4" ex
  printf '%s' "$jlist" | grep -Eq '^[0-9]+(,[0-9]+)*$' || fail "journal da imagem inválido para $rot"
  printf '%s\n' "$jlist" | tr ',' '\n' >"$W/v_img"
  ex="$(P -d "$db" -c "select to_regclass('drizzle.__drizzle_migrations') is not null")" || fail "não consegui ler o catálogo de migrações de $rot"
  case "$ex" in
    t)
      P -d "$db" -c "select coalesce(created_at::text, 'NULL') from drizzle.__drizzle_migrations order by created_at asc, id asc" >"$W/v_db" || fail "não consegui ler o histórico de migrações de $rot"
      ;;
    f)
      : >"$W/v_db"
      ;;
    *)
      fail "resposta inválida ao ler o catálogo de migrações de $rot"
      ;;
  esac
  awk -v rot="$rot" -v modo="$modo" '
    NR == FNR { img[++ni] = $1 + 0; next }
    {
      if ($0 !~ /^[0-9]+$/) { print "NÃO OK  " rot ": registro de migração inválido"; exit 2 }
      db[++nd] = $1 + 0
      if (nd > 1 && db[nd] <= db[nd - 1]) { print "NÃO OK  " rot ": histórico de migrações fora de ordem ou duplicado"; exit 2 }
    }
    END {
      if (nd > ni) { print "NÃO OK  " rot " está À FRENTE da versão que sobe (" nd " de " ni ")"; exit 2 }
      if (nd > 0 && db[nd] > img[ni]) { print "NÃO OK  " rot " tem migração mais nova que a versão que sobe"; exit 2 }
      for (i = 1; i <= nd; i++) {
        if (db[i] != img[i]) { print "NÃO OK  " rot ": histórico de migrações diverge do journal da imagem na posição " i; exit 2 }
      }
      if (modo == "exato" && nd != ni) { print "NÃO OK  " rot ": esperava " ni " migrações exatas, achei " nd; exit 2 }
      if (nd < ni) { print "AVISO   " rot " está atrasado: " nd " de " ni " (prefixo confere; o migrate aplica o resto)"; exit 0 }
      print "OK      " rot ": " nd " de " ni " migrações conferem com o journal da imagem"
    }' "$W/v_img" "$W/v_db" || exit 1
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
# Bloco 3 (fase 3), dentro do contêiner: conferências de TODOS os bancos que subirão (trocados e que ficam). Só leitura.
vivas
sem_fila() {
  local n
  n="$(P -d "$1" -c "select count(*) from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'pgboss' and c.relkind in ('r', 'p', 'v', 'm', 'f')")" || fail "não consegui ler o esquema pgboss de $1"
  [ "$n" = 0 ]
}
# Central que vai valer (restaurado em B/C; em uso no caso A): histórico de migrações como prefixo do journal da imagem + backfill_closed.
versao "$CALVO" "$J_CENTRAL" prefixo "central que vai valer ($CALVO)"
[ "$(P -d "$CALVO" -c "select count(*) from public.central_meta where key = 'backfill_closed'")" = 1 ] && ok "central que vai valer tem a marca backfill_closed" || fail "central que vai valer SEM backfill_closed: cópia anterior às contas; ninguém entraria"
if [ "$CASO" != A ]; then
  sem_fila "$CALVO" && ok "central restaurado: esquema da fila ausente ou vazio (sem tabela)" || fail "central restaurado traz tabelas da fila (pgboss): recusa"
  prova_exclusao "$CALVO" && ok "central restaurado: nunca houve exclusão" || fail "central restaurado tem Família fora de active/blocked ou pedido de exclusão (caso ${CASO}: proibido)"
fi
# Todas as Famílias que subirão (tanto as trocadas quanto as que ficam): histórico de migrações como prefixo do journal da imagem.
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$tipo" = familia ] || continue
  alvo="$(falvo "$acao" "$banco" "$rest")"
  existe_db "$alvo" || fail "o banco $alvo da Família $suf ($acao) não existe"
  versao "$alvo" "$J_FAMILIA" prefixo "Família $suf ($acao)"
done <"$W/t"
# Ids de membros: cada Família que troca contra o central que vai valer (restaurado se o central troca; senão o em uso).
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$tipo" = familia ] && [ "$acao" = troca ] || continue
  if cruzada "$CALVO" "$id" "$rest"; then
    ok "Família $suf: ids dos usuários batem com os vínculos do central (sem vínculo $CRZ_SEM, de outra Família $CRZ_OUTRA, desta $CRZ_AQUI, vínculo ativo sem usuário $CRZ_ORF)"
  else
    fail "Família $suf: ids dos usuários NÃO batem com o central (sem vínculo $CRZ_SEM, de outra Família $CRZ_OUTRA, desta $CRZ_AQUI, vínculo ativo sem usuário $CRZ_ORF); nenhum conserto automático"
  fi
done <"$W/t"
echo "PRONTO  conferências do bloco 3 feitas (todos os bancos que subirão conferidos contra o journal da imagem). Nada foi escrito."
EOS
eos b3
code=$?
[ "$code" = 0 ] && echo "Bloco 3: OK. Próximo: bloco 4." || echo "Bloco 3: NÃO OK (saída $code). Nada mudou. Guarde só este texto e avise o responsável técnico."
}

# ==================== bloco 4 ====================
bloco4() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
echo "Volta do dado com dois bancos, bloco 4 (conferência cruzada e contas, 1ª vez; só leitura): $(date '+%d/%m/%Y %H:%M:%S')"
if [ "$CASO" = A ] && [ -n "${MARCA:-}" ]; then para "caso A: rode o bloco 4 sem MARCA exportada (ele imprime a MARCA para o bloco 6)"; fi
dc ps -a >/dev/null || para "o docker compose não respondeu"
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
imagem_ok || para "IMG_ID da ordem não bate com finah:local, app, worker, provisioner ou migrate"
IFS= read -r -d '' EOS_b4 <<'EOS' || true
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
# contas <banco A, a cópia> <banco B, o em uso: a sessão roda nele>: imprime em "$W/cmp" as linhas dif|tabela|tipo|n e perda|tabela|n.
# Tipos: some (só em B), volta (só em A), reativa (A devolve ou amplia acesso, inclusive titularidade, Família ou prazo de convite), muda (outra diferença de estado), credencial (senha, segundo fator, códigos).
# Fora da conta: último passo do autenticador, versão de sessão, last_seen_at e updated_at.
contas() {
  local A="$1" B="$2" t
  local pa pb pr_a pr_b
  pa="$(P -d "$A" -c "select (to_regclass('public.provision_retries') is not null)::int")" || fail "comparação de contas: não li a tabela provision_retries da cópia (nada foi alterado)"
  pb="$(P -d "$B" -c "select (to_regclass('public.provision_retries') is not null)::int")" || fail "comparação de contas: não li a tabela provision_retries do banco em uso (nada foi alterado)"
  case "$pa$pb" in [01][01]) ;; *) fail "comparação de contas: leitura de provision_retries ilegível (nada foi alterado)" ;; esac
  if [ "$pa" = 1 ]; then pr_a="count(*) from public.provision_retries"; else pr_a="0"; fi
  if [ "$pb" = 1 ]; then pr_b="(select count(*) from public.provision_retries)::bigint"; else pr_b="0::bigint"; fi
  local ca cb ua sa ub sb
  ca="$(P -d "$A" -c "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'invites' and column_name in ('used_by_account_id', 'signup_deleted_at')")" || fail "comparação de contas: não li as colunas de invites da cópia (nada foi alterado)"
  cb="$(P -d "$B" -c "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'invites' and column_name in ('used_by_account_id', 'signup_deleted_at')")" || fail "comparação de contas: não li as colunas de invites do banco em uso (nada foi alterado)"
  case "$ca$cb" in [02][02]) ;; *) fail "comparação de contas: invites com UMA só das 2 colunas da 0004 (used_by_account_id, signup_deleted_at) em um dos bancos: chame o responsável técnico (nada foi alterado)" ;; esac
  if [ "$ca" = 2 ]; then ua="used_by_account_id"; sa="signup_deleted_at"; else ua="null::uuid"; sa="null::timestamptz"; fi
  if [ "$cb" = 2 ]; then ub="used_by_account_id"; sb="signup_deleted_at"; else ub="null::uuid"; sb="null::timestamptz"; fi
  [ "$ca" = "$cb" ] || aviso "convites: as 2 colunas da 0004 existem só em um dos bancos (a migração ainda não rodou no outro): comparadas como vazias"
  {
    echo "begin;"
    echo "create temp table a_acc (id uuid, email text, name text, status text, password_hash text, totp_secret text, totp_pending_secret text, totp_enabled_at timestamptz, recovery_code_hashes text[], pending_recovery_code_hashes text[]) on commit drop;"
    echo "create temp table a_mem (account_id uuid, household_id uuid, role text, left_at timestamptz) on commit drop;"
    echo "create temp table a_hh (id uuid, db_name text, status text) on commit drop;"
    echo "create temp table a_inv (id uuid, kind text, household_id uuid, expires_at timestamptz, used_at timestamptz, revoked_at timestamptz, used_by_account_id uuid, signup_deleted_at timestamptz) on commit drop;"
    echo "create temp table b_inv on commit drop as select id, kind::text as kind, household_id, expires_at, used_at, revoked_at, $ub as used_by_account_id, $sb as signup_deleted_at from public.invites;"
    echo "create temp table a_del (id uuid, kind text, household_id uuid, status text, done_at timestamptz) on commit drop;"
    echo "create temp table a_adm (id uuid, email text, password_hash text, totp_secret text, totp_pending_secret text, totp_enabled_at timestamptz, recovery_code_hashes text[]) on commit drop;"
    echo "create temp table a_cnt (t text, n bigint) on commit drop;"
    echo "create temp table b_prn on commit drop as select $pr_b as n;"
    for t in \
      "a_acc|select id, email, name, status::text, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes, pending_recovery_code_hashes from public.accounts" \
      "a_mem|select account_id, household_id, role::text, left_at from public.memberships" \
      "a_hh|select id, db_name, status::text from public.households" \
      "a_inv|select id, kind::text, household_id, expires_at, used_at, revoked_at, $ua, $sa from public.invites" \
      "a_del|select id, kind::text, household_id, status::text, done_at from public.deletion_requests" \
      "a_adm|select id, email, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes from public.admin_users" \
      "a_cnt|select 'account_audit', count(*) from public.account_audit union all select 'admin_audit', count(*) from public.admin_audit union all select 'provision_retries', $pr_a"; do
      echo "copy ${t%%|*} from stdin;"
      # Leitura com falha manda uma linha inválida: o copy recusa e a transação inteira cai.
      psql -X -q -tA -v ON_ERROR_STOP=1 -d "$A" -c "copy (${t#*|}) to stdout" 2>/dev/null </dev/null || echo leitura-falhou
      echo '\.'
    done
    cat <<'SQL'
select 'dif|' || t || '|' || tipo || '|' || n
from (
  select 'accounts' t, tipo, n from (
    select 'some' tipo, count(*) n from public.accounts b where not exists (select 1 from a_acc a where a.id = b.id)
    union all select 'volta', count(*) from a_acc a where not exists (select 1 from public.accounts b where b.id = a.id)
    union all select 'reativa', count(*) from a_acc a join public.accounts b on b.id = a.id
      where a.status = 'active' and b.status::text <> 'active'
    union all select 'muda', count(*) from a_acc a join public.accounts b on b.id = a.id
      where not (a.status = 'active' and b.status::text <> 'active')
        and (a.email, a.name, a.status) is distinct from (b.email, b.name, b.status::text)
    union all select 'credencial', count(*) from a_acc a join public.accounts b on b.id = a.id
      where (a.password_hash, a.totp_secret, a.totp_pending_secret, a.totp_enabled_at, a.recovery_code_hashes, a.pending_recovery_code_hashes)
        is distinct from (b.password_hash, b.totp_secret, b.totp_pending_secret, b.totp_enabled_at, b.recovery_code_hashes, b.pending_recovery_code_hashes)
  ) q
  union all select 'memberships', tipo, n from (
    select 'some' tipo, count(*) n from public.memberships b where not exists (select 1 from a_mem a where a.account_id = b.account_id)
    union all select 'volta', count(*) from a_mem a where not exists (select 1 from public.memberships b where b.account_id = a.account_id)
    union all select 'reativa', count(*) from a_mem a join public.memberships b on b.account_id = a.account_id
      where a.left_at is null and (
        b.left_at is not null
        or (a.role = 'titular' and b.role::text <> 'titular')
        or a.household_id <> b.household_id
      )
    union all select 'muda', count(*) from a_mem a join public.memberships b on b.account_id = a.account_id
      where not (
        a.left_at is null and (
          b.left_at is not null
          or (a.role = 'titular' and b.role::text <> 'titular')
          or a.household_id <> b.household_id
        )
      )
        and (a.household_id, a.role, a.left_at) is distinct from (b.household_id, b.role::text, b.left_at)
  ) q
  union all select 'households', tipo, n from (
    select 'some' tipo, count(*) n from public.households b where not exists (select 1 from a_hh a where a.id = b.id)
    union all select 'volta', count(*) from a_hh a where not exists (select 1 from public.households b where b.id = a.id)
    union all select 'reativa', count(*) from a_hh a join public.households b on b.id = a.id
      where (a.status = 'active' and b.status::text <> 'active') or (b.status::text in ('deleting', 'deleted') and a.status <> b.status::text)
    union all select 'muda', count(*) from a_hh a join public.households b on b.id = a.id
      where not ((a.status = 'active' and b.status::text <> 'active') or (b.status::text in ('deleting', 'deleted') and a.status <> b.status::text))
        and (a.db_name, a.status) is distinct from (b.db_name, b.status::text)
  ) q
  union all select 'invites', tipo, n from (
    select 'some' tipo, count(*) n from b_inv b where not exists (select 1 from a_inv a where a.id = b.id)
    union all select 'volta', count(*) from a_inv a where not exists (select 1 from b_inv b where b.id = a.id)
    union all select 'reativa', count(*) from a_inv a join b_inv b on b.id = a.id
      where a.used_at is null and a.revoked_at is null and (
        b.used_at is not null
        or b.revoked_at is not null
        or (a.expires_at > b.expires_at and a.expires_at > now())
        or (a.expires_at > now() and (a.kind, a.household_id) is distinct from (b.kind::text, b.household_id))
      )
    union all select 'muda', count(*) from a_inv a join b_inv b on b.id = a.id
      where not (
        a.used_at is null and a.revoked_at is null and (
          b.used_at is not null
          or b.revoked_at is not null
          or (a.expires_at > b.expires_at and a.expires_at > now())
          or (a.expires_at > now() and (a.kind, a.household_id) is distinct from (b.kind::text, b.household_id))
        )
      )
        and (a.kind, a.household_id, a.expires_at, a.used_at, a.revoked_at, a.used_by_account_id, a.signup_deleted_at) is distinct from (b.kind::text, b.household_id, b.expires_at, b.used_at, b.revoked_at, b.used_by_account_id, b.signup_deleted_at)
  ) q
  union all select 'deletion_requests', tipo, n from (
    select 'some' tipo, count(*) n from public.deletion_requests b where not exists (select 1 from a_del a where a.id = b.id)
    union all select 'volta', count(*) from a_del a where not exists (select 1 from public.deletion_requests b where b.id = a.id)
    union all select 'reativa', count(*) from a_del a join public.deletion_requests b on b.id = a.id
      where a.status in ('pending', 'approved', 'waiting_exports') and b.status::text in ('cancelled', 'done')
    union all select 'muda', count(*) from a_del a join public.deletion_requests b on b.id = a.id
      where not (a.status in ('pending', 'approved', 'waiting_exports') and b.status::text in ('cancelled', 'done'))
        and (a.kind, a.household_id, a.status, a.done_at) is distinct from (b.kind::text, b.household_id, b.status::text, b.done_at)
  ) q
  union all select 'admin_users', tipo, n from (
    select 'some' tipo, count(*) n from public.admin_users b where not exists (select 1 from a_adm a where a.id = b.id)
    union all select 'volta', count(*) from a_adm a where not exists (select 1 from public.admin_users b where b.id = a.id)
    union all select 'muda', count(*) from a_adm a join public.admin_users b on b.id = a.id where a.email is distinct from b.email
    union all select 'credencial', count(*) from a_adm a join public.admin_users b on b.id = a.id
      where (a.password_hash, a.totp_secret, a.totp_pending_secret, a.totp_enabled_at, a.recovery_code_hashes)
        is distinct from (b.password_hash, b.totp_secret, b.totp_pending_secret, b.totp_enabled_at, b.recovery_code_hashes)
  ) q
) d
where n > 0
union all
select 'perda|account_audit|' || (select count(*) from public.account_audit) - (select n from a_cnt where t = 'account_audit')
where (select count(*) from public.account_audit) > (select n from a_cnt where t = 'account_audit')
union all
select 'perda|admin_audit|' || (select count(*) from public.admin_audit) - (select n from a_cnt where t = 'admin_audit')
where (select count(*) from public.admin_audit) > (select n from a_cnt where t = 'admin_audit')
union all
select 'perda|provision_retries|' || (select n from b_prn) - (select n from a_cnt where t = 'provision_retries')
where (select n from b_prn) > (select n from a_cnt where t = 'provision_retries')
order by 1;
commit;
SQL
  } | psql -X -q -tA -v ON_ERROR_STOP=1 -d "$B" >"$W/cmp" 2>/dev/null || fail "comparação de contas: leitura falhou (nada foi alterado)"
}

# esperadas: só reprova a diferença FORA da ordem. ESPERADAS e SIM_CIBER: linhas "tabela:tipo:quantidade".
# Tipos volta, reativa e credencial (devolvem ou ampliam acesso) só passam com a mesma linha em SIM_CIBER.
esperadas() {
  local f="[a-z_]+:(some|volta|reativa|muda|credencial):[0-9]+"
  printf '%s\n' "${ESPERADAS:-}" | sed 's/[[:space:]]*$//; /^$/d' | sort >"$W/esp"
  printf '%s\n' "${SIM_CIBER:-}" | sed 's/[[:space:]]*$//; /^$/d' | sort >"$W/sim"
  if grep -Evx "$f" "$W/esp" "$W/sim" >/dev/null 2>&1; then fail "ESPERADAS ou SIM_CIBER fora do formato tabela:tipo:quantidade"; fi
  grep '^dif|' "$W/cmp" | awk -F'|' '{ print $2 ":" $3 ":" $4 }' | sort >"$W/real" || true
  if ! cmp -s "$W/real" "$W/esp"; then
    echo "        diferentes fora da ordem (tabela:tipo:quantidade):"
    comm -23 "$W/real" "$W/esp" | sed 's/^/          achei e a ordem não cobre: /'
    comm -13 "$W/real" "$W/esp" | sed 's/^/          a ordem espera e não achei: /'
    fail "a comparação de contas não é a da ordem"
  fi
  while IFS=: read -r tb tp n; do
    case "$tp" in
      volta | reativa | credencial) grep -qx "$tb:$tp:$n" "$W/sim" || fail "falta SIM da segurança para $tb:$tp:$n" ;;
    esac
  done <"$W/esp"
  ok "diferenças do central iguais às da ordem ($(wc -l <"$W/esp" | tr -d ' ') linhas; SIM do dia ${SIM_CIBER_DIA})"
  grep '^perda|' "$W/cmp" | sed 's/^perda|/        auditoria que se perde: /; s/|/ /' || true
}
# ---- conferência cruzada e comparação de contas (a mesma nos blocos 4 e 6) ----
confere_tudo() {
  local tipo id banco rest guard acao suf pasta alvo
  if [ "$CASO" != A ]; then
    P -d "$CALVO" -c "select id || '|' || db_name from public.households where status in ('active', 'blocked') order by 1" | sort >"$W/vivas_alvo" || fail "não li as Famílias do central que vai valer"
    cmp -s "$W/vivas_alvo" "$W/linhas_f" || fail "as Famílias ativas ou bloqueadas do central que vai valer (a cópia) não são as de LINHAS"
    ok "Famílias do central que vai valer = as de LINHAS"
    prova_exclusao "$CENTRAL" && prova_exclusao "$CALVO" && ok "nunca houve exclusão (central em uso e cópia)" || fail "há exclusão ou pedido: casos B e C proibidos"
  fi
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    [ "$tipo" = familia ] || continue
    alvo="$(falvo "$acao" "$banco" "$rest")"
    existe_db "$alvo" || fail "o banco $alvo da Família $suf não existe"
    if cruzada "$CALVO" "$id" "$alvo"; then
      ok "Família $suf: cruzada com o central que vai valer = zero diferenças (desta Família: $CRZ_AQUI ids)"
    else
      fail "Família $suf: conferência cruzada NÃO fechou (sem vínculo $CRZ_SEM, de outra Família $CRZ_OUTRA, desta $CRZ_AQUI, vínculo ativo sem usuário $CRZ_ORF)"
    fi
  done <"$W/t"
  if [ "$CASO" = A ]; then
    m="$(marca_central "$CENTRAL")" || fail "não calculei a marca do central"
    printf '%s' "$m" | grep -Eq '^[0-9a-f]{16}$' || fail "marca do central ilegível"
    if [ -n "${MARCA:-}" ]; then
      [ "$m" = "$MARCA" ] && ok "caso A: o central em uso é o mesmo da 1ª conferência (marca igual)" || fail "caso A: o central em uso MUDOU depois da 1ª conferência (marca diferente)"
    else
      echo "MARCA=$m"
      echo "        (guarde: no bloco 6 use export MARCA='$m')"
    fi
  else
    contas "$CALVO" "$CENTRAL"
    esperadas
  fi
}
# Bloco 4 (fase 4), dentro do contêiner: conferência cruzada, 1ª vez, e comparação de contas. Só leitura.
# A MESMA conferência roda de novo no bloco 6 (tudo parado) e a parte do central no bloco 9.
vivas
confere_tudo
echo "PRONTO  conferência cruzada e comparação de contas conferidas. Nada foi escrito."
EOS
eos b4
code=$?
[ "$code" = 0 ] && echo "Bloco 4: OK. Próximo: bloco 5 (cópias protegidas e backup novo; app no ar)." || echo "Bloco 4: NÃO OK (saída $code). Nada mudou. Guarde só este texto e avise o responsável técnico."
}

# ==================== bloco 5 ====================
bloco5() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
RODADA="${RODADA:-}"
FIM1B="${FIM1B:-}"
[[ "$RODADA" =~ ^[0-9]{8}-[0-9]{6}$ ]] || para "defina RODADA (aaaammdd-hhmmss, a da ordem)"
if [ "$CASO" != A ]; then
  [[ "$FIM1B" =~ ^[0-9]{8}-[0-9]{6}$ ]] || para "casos B e C exigem FIM1B (aaaammdd-hhmmss em Brasília: hora de término da implantação do banco central, anotada ANTES do backup final)"
  awk -v a="$RODADA" -v b="$FIM1B" 'BEGIN {
    y = substr(b,1,4)+0; m = substr(b,5,2)+0; d = substr(b,7,2)+0
    hh = substr(b,10,2)+0; mi = substr(b,12,2)+0; ss = substr(b,14,2)+0
    if (y < 2000 || m < 1 || m > 12 || d < 1 || hh > 23 || mi > 59 || ss > 59) exit 1
    dim = (m==4||m==6||m==9||m==11) ? 30 : (m==2 ? ((y%4==0 && (y%100!=0 || y%400==0)) ? 29 : 28) : 31)
    if (d > dim) exit 1
    exit !(a > b)
  }' || para "FIM1B ($FIM1B) inválido ou não anterior à rodada $RODADA: casos B e C recusam gravar a ordem"
fi
echo "Volta do dado com dois bancos, bloco 5 (cópias protegidas e backup novo; o app segue no ar): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"
if janela_ruim; then para "agora é $(TZ=America/Sao_Paulo date +%H%M): janela da geração diária ou da cópia das 03h; espere"; fi
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
[ "${PROCEDENCIA_LOCAL:-}" = sim ] || para "defina PROCEDENCIA_LOCAL=sim (só cópia local do backup.sh neste servidor)"
imagem_ok || para "IMG_ID da ordem não bate com finah:local, app, worker, provisioner ou migrate (condição de parada)"
todos_no_ar || para "app, worker, backup, provisioner e db não estão todos no ar (1 instância saudável cada, sem migrate/backfill ativos)"
IFS= read -r -d '' EOS_b5 <<'EOS' || true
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
# Nenhuma Família em trânsito. Só active, blocked e deleted são estados parados.
# provisioning (também a que FALHOU: o status segue provisioning) deixa banco hh_ órfão (fora do manifesto, dos donos e da ACL); deleting pode ter a exclusão (LGPD) desfeita pela troca.
transito() {
  local n lista
  n="$(P -d "$CENTRAL" -c "select count(*) from public.households where status not in ('active', 'blocked', 'deleted')")" || fail "não consegui contar as Famílias em trânsito (provisioning ou deleting) no central em uso: nada foi alterado"
  case "$n" in '' | *[!0-9]*) fail "contagem de Famílias em trânsito ilegível: nada foi alterado" ;; esac
  if [ "$n" != 0 ]; then
    lista="$(P -d "$CENTRAL" -c "select coalesce(string_agg(status::text || '=' || c, ' ' order by status::text), '') from (select status, count(*) c from public.households where status not in ('active', 'blocked', 'deleted') group by status) x")" || lista="?"
    fail "há $n Família(s) em trânsito no central em uso ($lista): nada foi alterado. Receita: em curso (provisioning ou deleting) = deixe o provisioner e o worker ligados e espere virar active ou deleted; provisioning que FALHOU (o status segue provisioning) = resolva antes do corte, com nova tentativa ou exclusão; depois refaça com CARIMBO novo, sem ajuste à mão no banco"
  fi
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
# ---- rodada nova de backup: confere que todos os bancos têm o MESMO carimbo, depois de INICIO, e protege uma cópia em /backups/volta ----
rodada_nova() { # rodada_nova <destino: atual|depois>
  local dest="$1" st="" tipo banco sub base f b s sd
  printf '%s' "${INICIO:-}" | grep -Eq '^[0-9]+$' || fail "INICIO inválido (hora do começo do backup, em segundos)"
  listar_alvos >"$W/alvos" 2>/dev/null || fail "não consegui listar os bancos do backup"
  [ -s "$W/alvos" ] || fail "a lista de bancos do backup veio vazia"
  mkdir -p "$V/$dest"
  chmod 700 /backups/volta "$V" "$V/$dest"
  while read -r tipo banco sub; do
    base="$(alvo_caminho /backups "$sub")"
    f="$(ls -1t "$base/daily/$banco-"*.dump 2>/dev/null | head -n 1)" || true
    [ -n "$f" ] && [ ! -L "$f" ] && [ -f "$f" ] && [ "$(stat -c %Y "$f")" -ge "$INICIO" ] || fail "não achei o backup novo de $banco (feito depois do começo desta rodada)"
    b="${f##*/}"
    s="${b#"$banco"-}"
    s="${s%.dump}"
    [ -z "$st" ] || [ "$st" = "$s" ] || fail "os backups novos não são da mesma rodada (carimbos diferentes)"
    st="$s"
    [ -f "${f%.dump}.retrato" ] && [ ! -L "${f%.dump}.retrato" ] || fail "o backup novo de $banco não tem .retrato válido"
    pg_restore --list "$f" >/dev/null 2>&1 </dev/null || fail "o backup novo de $banco não abre"
    case "$tipo" in central) sd=central ;; familia) sd="fam-${sub#households/}" ;; legado) sd=legado ;; *) fail "tipo de alvo desconhecido no backup" ;; esac
    mkdir -p "$V/$dest/$sd"
    chmod 700 "$V/$dest/$sd"
    cp -p "$f" "${f%.dump}.retrato" "$V/$dest/$sd/" || fail "não consegui proteger o backup novo de $banco"
    cmp -s "$f" "$V/$dest/$sd/$b" && cmp -s "${f%.dump}.retrato" "$V/$dest/$sd/${b%.dump}.retrato" || fail "a cópia protegida de $banco não é igual à original"
    chmod 600 "$V/$dest/$sd/$b" "$V/$dest/$sd/${b%.dump}.retrato"
  done <"$W/alvos"
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    [ "$tipo" = familia ] || continue
    if [ "$CASO" = A ] && [ "$acao" != troca ]; then continue; fi
    grep -q " $banco " "$W/alvos" || fail "o banco $banco da ordem não está na lista do backup"
  done <"$W/t"
  printf '%s\n' "$st" >"$V/$dest/rodada"
  chmod 600 "$V/$dest/rodada"
  ok "rodada nova $st protegida em $V/$dest ($(wc -l <"$W/alvos" | tr -d ' ') bancos, mesmo carimbo)"
}
# Bloco 5 (dentro do contêiner): modo "ordem" protege cópias locais e grava manifesto; modo "atual" confere e protege a rodada nova.
case "${1:-}" in
  ordem)
    exige_procedencia_local
    printf '%s' "${RODADA:-}" | grep -Eq '^[0-9]{8}-[0-9]{6}$' || fail "RODADA inválida"
    if [ "$CASO" != A ]; then
      printf '%s' "${FIM1B:-}" | grep -Eq '^[0-9]{8}-[0-9]{6}$' || fail "casos B e C exigem FIM1B (aaaammdd-hhmmss em Brasília: hora de término da implantação do banco central, anotada ANTES do backup final)"
      awk -v a="$RODADA" -v b="$FIM1B" 'BEGIN {
        y = substr(b,1,4)+0; m = substr(b,5,2)+0; d = substr(b,7,2)+0
        hh = substr(b,10,2)+0; mi = substr(b,12,2)+0; ss = substr(b,14,2)+0
        if (y < 2000 || m < 1 || m > 12 || d < 1 || hh > 23 || mi > 59 || ss > 59) exit 1
        dim = (m==4||m==6||m==9||m==11) ? 30 : (m==2 ? ((y%4==0 && (y%100!=0 || y%400==0)) ? 29 : 28) : 31)
        if (d > dim) exit 1
        exit !(a > b)
      }' || fail "FIM1B ($FIM1B) inválido ou não anterior à rodada $RODADA: casos B e C recusam gravar a ordem"
    fi
    vivas
    transito
    if [ -e "$V/ordem/manifesto" ] || [ -e "$V/troca.ts" ] || [ -e "$V/troca/efetivo" ]; then
      fail "já existe registro em $V para o carimbo $CARIMBO: recuso reutilizar carimbo (gere um CARIMBO novo na ordem)"
    fi
    mkdir -p /backups/volta "$V/ordem"
    chmod 700 /backups/volta "$V" "$V/ordem"
    : >"$W/mf_arqs"
    while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
      if [ "$CASO" = A ] && [ "$acao" != troca ]; then continue; fi
      d="$(copia "$tipo" "$id" "$banco" "$RODADA")" || fail "sem cópia local da rodada para $suf"
      r="${d%.dump}.retrato"
      [ -f "$r" ] && [ ! -L "$r" ] || fail "a cópia de $suf não tem .retrato válido"
      pg_restore --list "$d" >/dev/null 2>&1 </dev/null || fail "a cópia de $suf não abre"
      case "$tipo" in central) sd=central ;; *) if [ "${ORIGEM:-padrao}" = legado ]; then sd=legado; else sd="fam-$id"; fi ;; esac
      mkdir -p "$V/ordem/$sd"
      chmod 700 "$V/ordem/$sd"
      cp -p "$d" "$r" "$V/ordem/$sd/" || fail "não consegui proteger a cópia de $suf"
      cmp -s "$d" "$V/ordem/$sd/${d##*/}" && cmp -s "$r" "$V/ordem/$sd/${r##*/}" || fail "a cópia protegida de $suf não é igual à original"
      chmod 600 "$V/ordem/$sd/${d##*/}" "$V/ordem/$sd/${r##*/}"
      ds="$(sha256sum "$V/ordem/$sd/${d##*/}" | awk '{ print $1 }')"
      rs="$(sha256sum "$V/ordem/$sd/${r##*/}" | awk '{ print $1 }')"
      echo "arquivo|$suf|$sd/${d##*/}|$ds|$sd/${r##*/}|$rs" >>"$W/mf_arqs"
      ok "protegida a cópia local da ordem de $suf em $V/ordem/$sd (0600)"
    done <"$W/t"
    {
      echo "carimbo=$CARIMBO"
      echo "caso=$CASO"
      echo "rodada=$RODADA"
      echo "origem=${ORIGEM:-padrao}"
      if [ "$CASO" != A ]; then echo "fim1b=$FIM1B"; else echo "fim1b="; fi
      echo "img_id=$IMG_ID"
      echo "mig_central=$MIG_CENTRAL"
      echo "mig_familia=$MIG_FAMILIA"
      echo "sim_ciber_dia=${SIM_CIBER_DIA:-}"
      echo "linhas_sha256=$ORDEM_SHA"
      cat "$W/ordem_norm"
      sort "$W/mf_arqs"
    } >"$V/ordem/manifesto.tmp"
    chmod 600 "$V/ordem/manifesto.tmp"
    mv "$V/ordem/manifesto.tmp" "$V/ordem/manifesto"
    printf '%s\n' "$RODADA" >"$V/ordem/rodada"
    chmod 600 "$V/ordem/rodada"
    ok "manifesto imutável da ordem gravado em $V/ordem/manifesto (0600)"
    ;;
  atual)
    rodada_nova atual
    ;;
  *) fail "modo inválido do bloco 5" ;;
esac
EOS
echo "== 1. Protegendo as cópias da ordem e gravando manifesto (antes do backup novo)"
eos b5 ordem || para "as cópias da ordem não ficaram protegidas. Nada mudou nos bancos."
echo "== 2. Backup novo de todos os bancos (o app segue no ar; saída bruta fica só em diagnóstico local 0600)"
DIAG="$DIAG_DIR/finah-volta-diag/$CARIMBO"
mkdir -p "$DIAG_DIR/finah-volta-diag" "$DIAG"
chmod 700 "$DIAG_DIR/finah-volta-diag" "$DIAG"
log="$DIAG/bloco5-backup.log"
install -m 600 /dev/null "$log"
INICIO="$(date +%s)"
code=0
timeout 2400 docker compose exec -T backup backup.sh >"$log" 2>&1 </dev/null || code=$?
case "$code" in
  0) rm -f "$log"; bom "fase 5/backup: código 0 (OK)" ;;
  75) echo "AVISO   fase 5/backup: código 75 (cópia local feita e validada; só o envio externo falhou). Pode seguir, mas avise quem deu a ordem (diagnóstico local 0600 em $log; não colar fora do servidor)." ;;
  *) para "fase 5/backup: código $code. Não repita em seguida: guarde só este texto e avise o responsável técnico (diagnóstico local 0600 em $log; não colar fora do servidor)" ;;
esac
echo "== 3. Protegendo a rodada nova"
eos b5 atual || para "a rodada nova não ficou protegida (o backup pode estar bom: chame o responsável técnico antes de repetir)"
echo "PRONTO  cópias da ordem, manifesto e rodada nova protegidas em /backups/volta/$CARIMBO. Próximo: bloco 6 (a troca), só com ordem escrita aprovada."
}

# ==================== bloco 6 ====================
bloco6() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
RODADA="${RODADA:-}"
echo "Volta do dado com dois bancos, bloco 6 (A TROCA; app, worker, backup e provisioner PARAM): $(date '+%d/%m/%Y %H:%M:%S')"
if [ "$CASO" = A ]; then [[ "${MARCA:-}" =~ ^[0-9a-f]{16}$ ]] || para "caso A: defina MARCA com a linha MARCA= do bloco 4"; fi
dc ps -a >/dev/null || para "o docker compose não respondeu"
if janela_ruim; then para "agora é $(TZ=America/Sao_Paulo date +%H%M): janela da geração diária ou da cópia das 03h; espere"; fi
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
imagem_ok || para "IMG_ID da ordem não bate com finah:local, app, worker, provisioner ou migrate (condição de parada)"
ler_journals || para "imagem sem banco central ou journals ilegíveis"
[ "$MC" = "$MIG_CENTRAL" ] && [ "$MF" = "$MIG_FAMILIA" ] || para "a imagem traz $MC (central) e $MF (Famílias) migrações, mas a ordem diz $MIG_CENTRAL e $MIG_FAMILIA"
inv_ps >/dev/null || para "inventário de serviços inválido ou migrate/backfill ativo"
IFS= read -r -d '' EOS_b6 <<'EOS' || true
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
# Nenhuma Família em trânsito. Só active, blocked e deleted são estados parados.
# provisioning (também a que FALHOU: o status segue provisioning) deixa banco hh_ órfão (fora do manifesto, dos donos e da ACL); deleting pode ter a exclusão (LGPD) desfeita pela troca.
transito() {
  local n lista
  n="$(P -d "$CENTRAL" -c "select count(*) from public.households where status not in ('active', 'blocked', 'deleted')")" || fail "não consegui contar as Famílias em trânsito (provisioning ou deleting) no central em uso: nada foi alterado"
  case "$n" in '' | *[!0-9]*) fail "contagem de Famílias em trânsito ilegível: nada foi alterado" ;; esac
  if [ "$n" != 0 ]; then
    lista="$(P -d "$CENTRAL" -c "select coalesce(string_agg(status::text || '=' || c, ' ' order by status::text), '') from (select status, count(*) c from public.households where status not in ('active', 'blocked', 'deleted') group by status) x")" || lista="?"
    fail "há $n Família(s) em trânsito no central em uso ($lista): nada foi alterado. Receita: em curso (provisioning ou deleting) = deixe o provisioner e o worker ligados e espere virar active ou deleted; provisioning que FALHOU (o status segue provisioning) = resolva antes do corte, com nova tentativa ou exclusão; depois refaça com CARIMBO novo, sem ajuste à mão no banco"
  fi
  ok "nenhuma Família em trânsito (todas active, blocked ou deleted)"
}
# Zero convites VÁLIDOS no banco $1 (válido = o que o app aceita hoje: não usado, não revogado e não vencido, pelo now() desta conferência).
# Só lê. Vazio, ilegível ou erro = recusa.
convites_validos() { # convites_validos <banco> <rótulo>
  local n
  n="$(P -d "$1" -c "select count(*) from public.invites where used_at is null and revoked_at is null and expires_at > now()")" || fail "não consegui contar os convites válidos do central $2: nada foi alterado"
  case "$n" in '' | *[!0-9]*) fail "contagem de convites válidos do central $2 ilegível: nada foi alterado" ;; esac
  [ "$n" = 0 ] || fail "há $n convite(s) válido(s) (não usados, não revogados e não vencidos) no central $2: nada foi alterado. Receita: revogue os convites pendentes no central em uso ANTES do bloco 5 (titular pelo painel, cônjuge pelo app) ou espere vencerem; refaça com CARIMBO novo; reemita os convites depois da volta; sem ajuste à mão no banco"
  ok "central $2: zero convites válidos"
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
# ---- conferência de migrações pelo histórico temporal (when do _journal.json, como src/db/household-migrate.ts) ----
# versao <banco> <lista_when_virgula> <modo: prefixo|exato> <rótulo>: recusa falha de leitura, histórico divergente ou banco à frente.
versao() {
  local db="$1" jlist="$2" modo="$3" rot="$4" ex
  printf '%s' "$jlist" | grep -Eq '^[0-9]+(,[0-9]+)*$' || fail "journal da imagem inválido para $rot"
  printf '%s\n' "$jlist" | tr ',' '\n' >"$W/v_img"
  ex="$(P -d "$db" -c "select to_regclass('drizzle.__drizzle_migrations') is not null")" || fail "não consegui ler o catálogo de migrações de $rot"
  case "$ex" in
    t)
      P -d "$db" -c "select coalesce(created_at::text, 'NULL') from drizzle.__drizzle_migrations order by created_at asc, id asc" >"$W/v_db" || fail "não consegui ler o histórico de migrações de $rot"
      ;;
    f)
      : >"$W/v_db"
      ;;
    *)
      fail "resposta inválida ao ler o catálogo de migrações de $rot"
      ;;
  esac
  awk -v rot="$rot" -v modo="$modo" '
    NR == FNR { img[++ni] = $1 + 0; next }
    {
      if ($0 !~ /^[0-9]+$/) { print "NÃO OK  " rot ": registro de migração inválido"; exit 2 }
      db[++nd] = $1 + 0
      if (nd > 1 && db[nd] <= db[nd - 1]) { print "NÃO OK  " rot ": histórico de migrações fora de ordem ou duplicado"; exit 2 }
    }
    END {
      if (nd > ni) { print "NÃO OK  " rot " está À FRENTE da versão que sobe (" nd " de " ni ")"; exit 2 }
      if (nd > 0 && db[nd] > img[ni]) { print "NÃO OK  " rot " tem migração mais nova que a versão que sobe"; exit 2 }
      for (i = 1; i <= nd; i++) {
        if (db[i] != img[i]) { print "NÃO OK  " rot ": histórico de migrações diverge do journal da imagem na posição " i; exit 2 }
      }
      if (modo == "exato" && nd != ni) { print "NÃO OK  " rot ": esperava " ni " migrações exatas, achei " nd; exit 2 }
      if (nd < ni) { print "AVISO   " rot " está atrasado: " nd " de " ni " (prefixo confere; o migrate aplica o resto)"; exit 0 }
      print "OK      " rot ": " nd " de " ni " migrações conferem com o journal da imagem"
    }' "$W/v_img" "$W/v_db" || exit 1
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
# contas <banco A, a cópia> <banco B, o em uso: a sessão roda nele>: imprime em "$W/cmp" as linhas dif|tabela|tipo|n e perda|tabela|n.
# Tipos: some (só em B), volta (só em A), reativa (A devolve ou amplia acesso, inclusive titularidade, Família ou prazo de convite), muda (outra diferença de estado), credencial (senha, segundo fator, códigos).
# Fora da conta: último passo do autenticador, versão de sessão, last_seen_at e updated_at.
contas() {
  local A="$1" B="$2" t
  local pa pb pr_a pr_b
  pa="$(P -d "$A" -c "select (to_regclass('public.provision_retries') is not null)::int")" || fail "comparação de contas: não li a tabela provision_retries da cópia (nada foi alterado)"
  pb="$(P -d "$B" -c "select (to_regclass('public.provision_retries') is not null)::int")" || fail "comparação de contas: não li a tabela provision_retries do banco em uso (nada foi alterado)"
  case "$pa$pb" in [01][01]) ;; *) fail "comparação de contas: leitura de provision_retries ilegível (nada foi alterado)" ;; esac
  if [ "$pa" = 1 ]; then pr_a="count(*) from public.provision_retries"; else pr_a="0"; fi
  if [ "$pb" = 1 ]; then pr_b="(select count(*) from public.provision_retries)::bigint"; else pr_b="0::bigint"; fi
  local ca cb ua sa ub sb
  ca="$(P -d "$A" -c "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'invites' and column_name in ('used_by_account_id', 'signup_deleted_at')")" || fail "comparação de contas: não li as colunas de invites da cópia (nada foi alterado)"
  cb="$(P -d "$B" -c "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'invites' and column_name in ('used_by_account_id', 'signup_deleted_at')")" || fail "comparação de contas: não li as colunas de invites do banco em uso (nada foi alterado)"
  case "$ca$cb" in [02][02]) ;; *) fail "comparação de contas: invites com UMA só das 2 colunas da 0004 (used_by_account_id, signup_deleted_at) em um dos bancos: chame o responsável técnico (nada foi alterado)" ;; esac
  if [ "$ca" = 2 ]; then ua="used_by_account_id"; sa="signup_deleted_at"; else ua="null::uuid"; sa="null::timestamptz"; fi
  if [ "$cb" = 2 ]; then ub="used_by_account_id"; sb="signup_deleted_at"; else ub="null::uuid"; sb="null::timestamptz"; fi
  [ "$ca" = "$cb" ] || aviso "convites: as 2 colunas da 0004 existem só em um dos bancos (a migração ainda não rodou no outro): comparadas como vazias"
  {
    echo "begin;"
    echo "create temp table a_acc (id uuid, email text, name text, status text, password_hash text, totp_secret text, totp_pending_secret text, totp_enabled_at timestamptz, recovery_code_hashes text[], pending_recovery_code_hashes text[]) on commit drop;"
    echo "create temp table a_mem (account_id uuid, household_id uuid, role text, left_at timestamptz) on commit drop;"
    echo "create temp table a_hh (id uuid, db_name text, status text) on commit drop;"
    echo "create temp table a_inv (id uuid, kind text, household_id uuid, expires_at timestamptz, used_at timestamptz, revoked_at timestamptz, used_by_account_id uuid, signup_deleted_at timestamptz) on commit drop;"
    echo "create temp table b_inv on commit drop as select id, kind::text as kind, household_id, expires_at, used_at, revoked_at, $ub as used_by_account_id, $sb as signup_deleted_at from public.invites;"
    echo "create temp table a_del (id uuid, kind text, household_id uuid, status text, done_at timestamptz) on commit drop;"
    echo "create temp table a_adm (id uuid, email text, password_hash text, totp_secret text, totp_pending_secret text, totp_enabled_at timestamptz, recovery_code_hashes text[]) on commit drop;"
    echo "create temp table a_cnt (t text, n bigint) on commit drop;"
    echo "create temp table b_prn on commit drop as select $pr_b as n;"
    for t in \
      "a_acc|select id, email, name, status::text, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes, pending_recovery_code_hashes from public.accounts" \
      "a_mem|select account_id, household_id, role::text, left_at from public.memberships" \
      "a_hh|select id, db_name, status::text from public.households" \
      "a_inv|select id, kind::text, household_id, expires_at, used_at, revoked_at, $ua, $sa from public.invites" \
      "a_del|select id, kind::text, household_id, status::text, done_at from public.deletion_requests" \
      "a_adm|select id, email, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes from public.admin_users" \
      "a_cnt|select 'account_audit', count(*) from public.account_audit union all select 'admin_audit', count(*) from public.admin_audit union all select 'provision_retries', $pr_a"; do
      echo "copy ${t%%|*} from stdin;"
      # Leitura com falha manda uma linha inválida: o copy recusa e a transação inteira cai.
      psql -X -q -tA -v ON_ERROR_STOP=1 -d "$A" -c "copy (${t#*|}) to stdout" 2>/dev/null </dev/null || echo leitura-falhou
      echo '\.'
    done
    cat <<'SQL'
select 'dif|' || t || '|' || tipo || '|' || n
from (
  select 'accounts' t, tipo, n from (
    select 'some' tipo, count(*) n from public.accounts b where not exists (select 1 from a_acc a where a.id = b.id)
    union all select 'volta', count(*) from a_acc a where not exists (select 1 from public.accounts b where b.id = a.id)
    union all select 'reativa', count(*) from a_acc a join public.accounts b on b.id = a.id
      where a.status = 'active' and b.status::text <> 'active'
    union all select 'muda', count(*) from a_acc a join public.accounts b on b.id = a.id
      where not (a.status = 'active' and b.status::text <> 'active')
        and (a.email, a.name, a.status) is distinct from (b.email, b.name, b.status::text)
    union all select 'credencial', count(*) from a_acc a join public.accounts b on b.id = a.id
      where (a.password_hash, a.totp_secret, a.totp_pending_secret, a.totp_enabled_at, a.recovery_code_hashes, a.pending_recovery_code_hashes)
        is distinct from (b.password_hash, b.totp_secret, b.totp_pending_secret, b.totp_enabled_at, b.recovery_code_hashes, b.pending_recovery_code_hashes)
  ) q
  union all select 'memberships', tipo, n from (
    select 'some' tipo, count(*) n from public.memberships b where not exists (select 1 from a_mem a where a.account_id = b.account_id)
    union all select 'volta', count(*) from a_mem a where not exists (select 1 from public.memberships b where b.account_id = a.account_id)
    union all select 'reativa', count(*) from a_mem a join public.memberships b on b.account_id = a.account_id
      where a.left_at is null and (
        b.left_at is not null
        or (a.role = 'titular' and b.role::text <> 'titular')
        or a.household_id <> b.household_id
      )
    union all select 'muda', count(*) from a_mem a join public.memberships b on b.account_id = a.account_id
      where not (
        a.left_at is null and (
          b.left_at is not null
          or (a.role = 'titular' and b.role::text <> 'titular')
          or a.household_id <> b.household_id
        )
      )
        and (a.household_id, a.role, a.left_at) is distinct from (b.household_id, b.role::text, b.left_at)
  ) q
  union all select 'households', tipo, n from (
    select 'some' tipo, count(*) n from public.households b where not exists (select 1 from a_hh a where a.id = b.id)
    union all select 'volta', count(*) from a_hh a where not exists (select 1 from public.households b where b.id = a.id)
    union all select 'reativa', count(*) from a_hh a join public.households b on b.id = a.id
      where (a.status = 'active' and b.status::text <> 'active') or (b.status::text in ('deleting', 'deleted') and a.status <> b.status::text)
    union all select 'muda', count(*) from a_hh a join public.households b on b.id = a.id
      where not ((a.status = 'active' and b.status::text <> 'active') or (b.status::text in ('deleting', 'deleted') and a.status <> b.status::text))
        and (a.db_name, a.status) is distinct from (b.db_name, b.status::text)
  ) q
  union all select 'invites', tipo, n from (
    select 'some' tipo, count(*) n from b_inv b where not exists (select 1 from a_inv a where a.id = b.id)
    union all select 'volta', count(*) from a_inv a where not exists (select 1 from b_inv b where b.id = a.id)
    union all select 'reativa', count(*) from a_inv a join b_inv b on b.id = a.id
      where a.used_at is null and a.revoked_at is null and (
        b.used_at is not null
        or b.revoked_at is not null
        or (a.expires_at > b.expires_at and a.expires_at > now())
        or (a.expires_at > now() and (a.kind, a.household_id) is distinct from (b.kind::text, b.household_id))
      )
    union all select 'muda', count(*) from a_inv a join b_inv b on b.id = a.id
      where not (
        a.used_at is null and a.revoked_at is null and (
          b.used_at is not null
          or b.revoked_at is not null
          or (a.expires_at > b.expires_at and a.expires_at > now())
          or (a.expires_at > now() and (a.kind, a.household_id) is distinct from (b.kind::text, b.household_id))
        )
      )
        and (a.kind, a.household_id, a.expires_at, a.used_at, a.revoked_at, a.used_by_account_id, a.signup_deleted_at) is distinct from (b.kind::text, b.household_id, b.expires_at, b.used_at, b.revoked_at, b.used_by_account_id, b.signup_deleted_at)
  ) q
  union all select 'deletion_requests', tipo, n from (
    select 'some' tipo, count(*) n from public.deletion_requests b where not exists (select 1 from a_del a where a.id = b.id)
    union all select 'volta', count(*) from a_del a where not exists (select 1 from public.deletion_requests b where b.id = a.id)
    union all select 'reativa', count(*) from a_del a join public.deletion_requests b on b.id = a.id
      where a.status in ('pending', 'approved', 'waiting_exports') and b.status::text in ('cancelled', 'done')
    union all select 'muda', count(*) from a_del a join public.deletion_requests b on b.id = a.id
      where not (a.status in ('pending', 'approved', 'waiting_exports') and b.status::text in ('cancelled', 'done'))
        and (a.kind, a.household_id, a.status, a.done_at) is distinct from (b.kind::text, b.household_id, b.status::text, b.done_at)
  ) q
  union all select 'admin_users', tipo, n from (
    select 'some' tipo, count(*) n from public.admin_users b where not exists (select 1 from a_adm a where a.id = b.id)
    union all select 'volta', count(*) from a_adm a where not exists (select 1 from public.admin_users b where b.id = a.id)
    union all select 'muda', count(*) from a_adm a join public.admin_users b on b.id = a.id where a.email is distinct from b.email
    union all select 'credencial', count(*) from a_adm a join public.admin_users b on b.id = a.id
      where (a.password_hash, a.totp_secret, a.totp_pending_secret, a.totp_enabled_at, a.recovery_code_hashes)
        is distinct from (b.password_hash, b.totp_secret, b.totp_pending_secret, b.totp_enabled_at, b.recovery_code_hashes)
  ) q
) d
where n > 0
union all
select 'perda|account_audit|' || (select count(*) from public.account_audit) - (select n from a_cnt where t = 'account_audit')
where (select count(*) from public.account_audit) > (select n from a_cnt where t = 'account_audit')
union all
select 'perda|admin_audit|' || (select count(*) from public.admin_audit) - (select n from a_cnt where t = 'admin_audit')
where (select count(*) from public.admin_audit) > (select n from a_cnt where t = 'admin_audit')
union all
select 'perda|provision_retries|' || (select n from b_prn) - (select n from a_cnt where t = 'provision_retries')
where (select n from b_prn) > (select n from a_cnt where t = 'provision_retries')
order by 1;
commit;
SQL
  } | psql -X -q -tA -v ON_ERROR_STOP=1 -d "$B" >"$W/cmp" 2>/dev/null || fail "comparação de contas: leitura falhou (nada foi alterado)"
}

# esperadas: só reprova a diferença FORA da ordem. ESPERADAS e SIM_CIBER: linhas "tabela:tipo:quantidade".
# Tipos volta, reativa e credencial (devolvem ou ampliam acesso) só passam com a mesma linha em SIM_CIBER.
esperadas() {
  local f="[a-z_]+:(some|volta|reativa|muda|credencial):[0-9]+"
  printf '%s\n' "${ESPERADAS:-}" | sed 's/[[:space:]]*$//; /^$/d' | sort >"$W/esp"
  printf '%s\n' "${SIM_CIBER:-}" | sed 's/[[:space:]]*$//; /^$/d' | sort >"$W/sim"
  if grep -Evx "$f" "$W/esp" "$W/sim" >/dev/null 2>&1; then fail "ESPERADAS ou SIM_CIBER fora do formato tabela:tipo:quantidade"; fi
  grep '^dif|' "$W/cmp" | awk -F'|' '{ print $2 ":" $3 ":" $4 }' | sort >"$W/real" || true
  if ! cmp -s "$W/real" "$W/esp"; then
    echo "        diferentes fora da ordem (tabela:tipo:quantidade):"
    comm -23 "$W/real" "$W/esp" | sed 's/^/          achei e a ordem não cobre: /'
    comm -13 "$W/real" "$W/esp" | sed 's/^/          a ordem espera e não achei: /'
    fail "a comparação de contas não é a da ordem"
  fi
  while IFS=: read -r tb tp n; do
    case "$tp" in
      volta | reativa | credencial) grep -qx "$tb:$tp:$n" "$W/sim" || fail "falta SIM da segurança para $tb:$tp:$n" ;;
    esac
  done <"$W/esp"
  ok "diferenças do central iguais às da ordem ($(wc -l <"$W/esp" | tr -d ' ') linhas; SIM do dia ${SIM_CIBER_DIA})"
  grep '^perda|' "$W/cmp" | sed 's/^perda|/        auditoria que se perde: /; s/|/ /' || true
}
# ---- conferência cruzada e comparação de contas (a mesma nos blocos 4 e 6) ----
confere_tudo() {
  local tipo id banco rest guard acao suf pasta alvo
  if [ "$CASO" != A ]; then
    P -d "$CALVO" -c "select id || '|' || db_name from public.households where status in ('active', 'blocked') order by 1" | sort >"$W/vivas_alvo" || fail "não li as Famílias do central que vai valer"
    cmp -s "$W/vivas_alvo" "$W/linhas_f" || fail "as Famílias ativas ou bloqueadas do central que vai valer (a cópia) não são as de LINHAS"
    ok "Famílias do central que vai valer = as de LINHAS"
    prova_exclusao "$CENTRAL" && prova_exclusao "$CALVO" && ok "nunca houve exclusão (central em uso e cópia)" || fail "há exclusão ou pedido: casos B e C proibidos"
  fi
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    [ "$tipo" = familia ] || continue
    alvo="$(falvo "$acao" "$banco" "$rest")"
    existe_db "$alvo" || fail "o banco $alvo da Família $suf não existe"
    if cruzada "$CALVO" "$id" "$alvo"; then
      ok "Família $suf: cruzada com o central que vai valer = zero diferenças (desta Família: $CRZ_AQUI ids)"
    else
      fail "Família $suf: conferência cruzada NÃO fechou (sem vínculo $CRZ_SEM, de outra Família $CRZ_OUTRA, desta $CRZ_AQUI, vínculo ativo sem usuário $CRZ_ORF)"
    fi
  done <"$W/t"
  if [ "$CASO" = A ]; then
    m="$(marca_central "$CENTRAL")" || fail "não calculei a marca do central"
    printf '%s' "$m" | grep -Eq '^[0-9a-f]{16}$' || fail "marca do central ilegível"
    if [ -n "${MARCA:-}" ]; then
      [ "$m" = "$MARCA" ] && ok "caso A: o central em uso é o mesmo da 1ª conferência (marca igual)" || fail "caso A: o central em uso MUDOU depois da 1ª conferência (marca diferente)"
    else
      echo "MARCA=$m"
      echo "        (guarde: no bloco 6 use export MARCA='$m')"
    fi
  else
    contas "$CALVO" "$CENTRAL"
    esperadas
  fi
}
# Bloco 6 (fase 6), dentro do contêiner. Modo "pre" (app ainda no ar): só confere. Modo "troca" (app, worker, backup e provisioner parados): zero conexões em TODAS as bases, confere de novo e troca.
modo="${1:-}"
case "$modo" in pre | troca) ;; *) fail "modo inválido (pre ou troca)" ;; esac
if [ "$CASO" = A ]; then printf '%s' "${MARCA:-}" | grep -Eq '^[0-9a-f]{16}$' || fail "caso A: defina MARCA com a linha MARCA= do bloco 4"; fi
PASSO=antes
trap 'c=$?; rm -rf "$W"; if [ "$c" != 0 ] && [ "$PASSO" = antes ] && [ "$modo" = troca ]; then rm -rf "$V/troca" "$V/troca.ts"; echo "SAIDA 10"; fi' EXIT
vivas
transito
convites_validos "$CENTRAL" "em uso"
[ "$CALVO" = "$CENTRAL" ] || convites_validos "$CALVO" "que entra na troca"
# Recusa carimbo já trocado anteriormente.
[ ! -e "$V/troca.ts" ] && [ ! -e "$V/troca/efetivo" ] || fail "já existe registro de troca em $V para o carimbo $CARIMBO: recuso reutilizar carimbo"
# Confere manifesto da ordem (bloco 5) e integridade sha256 das cópias protegidas.
confere_manifesto "$V/ordem/manifesto"
[ -f "$V/atual/rodada" ] && grep -Eq '^[0-9]{8}-[0-9]{6}$' "$V/atual/rodada" || fail "a rodada nova de backup não está protegida (rode o bloco 5)"
rod_mf="$(sed -n 's/^rodada=//p' "$V/ordem/manifesto")"
grep '^arquivo|' "$V/ordem/manifesto" >"$W/mf_arqs_chk"
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  if [ "$CASO" = A ] && [ "$acao" != troca ]; then continue; fi
  case "$tipo" in central) sd=central ;; *) if [ "${ORIGEM:-padrao}" = legado ]; then sd=legado; else sd="fam-$id"; fi ;; esac
  rd_esp="$sd/$banco-$rod_mf.dump"
  rr_esp="$sd/$banco-$rod_mf.retrato"
  linha_arq="$(awk -F'|' -v s="$suf" '$1 == "arquivo" && $2 == s { print; c++ } END { if (c != 1) exit 2 }' "$W/mf_arqs_chk")" || fail "entrada de arquivo ausente ou duplicada para $suf no manifesto"
  rd="$(printf '%s\n' "$linha_arq" | awk -F'|' '{ print $3 }')"
  ds="$(printf '%s\n' "$linha_arq" | awk -F'|' '{ print $4 }')"
  rr="$(printf '%s\n' "$linha_arq" | awk -F'|' '{ print $5 }')"
  rs="$(printf '%s\n' "$linha_arq" | awk -F'|' '{ print $6 }')"
  [ "$rd" = "$rd_esp" ] && [ "$rr" = "$rr_esp" ] || fail "caminhos do manifesto para $suf ($rd, $rr) diferem dos esperados pela ordem ($rd_esp, $rr_esp)"
  [ -f "$V/ordem/$rd" ] && [ ! -L "$V/ordem/$rd" ] && [ -f "$V/ordem/$rr" ] && [ ! -L "$V/ordem/$rr" ] || fail "falta arquivo protegido válido de $suf em $V/ordem"
  [ "$(sha256sum "$V/ordem/$rd" | awk '{ print $1 }')" = "$ds" ] || fail "sha256 do dump protegido de $suf não bate com o manifesto"
  [ "$(sha256sum "$V/ordem/$rr" | awk '{ print $1 }')" = "$rs" ] || fail "sha256 do retrato protegido de $suf não bate com o manifesto"
done <"$W/t"
# Bancos, donos, fechamento e histórico de migrações (prefixo do journal) para TODOS os bancos que subirão (inclusive os que ficam).
versao "$CALVO" "$J_CENTRAL" prefixo "central que vai valer ($CALVO)"
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  if [ "$tipo" = familia ]; then
    alvo_m="$(falvo "$acao" "$banco" "$rest")"
    existe_db "$alvo_m" || fail "o banco $alvo_m da Família $suf ($acao) não existe"
    versao "$alvo_m" "$J_FAMILIA" prefixo "Família $suf ($acao)"
  fi
  [ "$acao" = troca ] || continue
  existe_db "$banco" || fail "o banco em uso de $suf não existe"
  existe_db "$rest" || fail "o banco restaurado de $suf não existe (rode o bloco 2)"
  existe_db "$guard" && fail "o nome $guard já existe: não sobrescrevo"
  banco_fechado "$rest" || fail "o restaurado de $suf não está fechado"
  d1="$(P -d postgres -c "select pg_get_userbyid(datdba) from pg_database where datname = '$banco'")" || fail "não li o dono do banco de $suf"
  d2="$(P -d postgres -c "select pg_get_userbyid(datdba) from pg_database where datname = '$rest'")" || fail "não li o dono do restaurado de $suf"
  if [ "$tipo" = familia ] && [ "$suf" != principal ]; then
    [ "$d1" = finah_provisioner ] && [ "$d2" = "$SU" ] || fail "dono inesperado do banco da Família $suf (em uso: $d1; restaurado: $d2)"
  else
    [ "$d1" = "$d2" ] || fail "o dono do banco em uso de $suf ($d1) difere do restaurado ($d2): chame o responsável técnico"
  fi
done <"$W/t"
for r in finah_app finah_provisioner finah_admin; do
  [ "$(P -d postgres -c "select count(*) from pg_roles where rolname = '$r'")" = 1 ] || fail "papel $r não existe"
done
ok "manifesto, cópias protegidas, migrações, bancos restaurados fechados, nomes livres e donos conferidos"
lista_todas="$(lista_bancos_sql troca)"
conexoes() { P -d postgres -c "select count(*) from pg_stat_activity where datname in ($lista_todas) and pid <> pg_backend_pid() and backend_type = 'client backend'"; }
if [ "$modo" = pre ]; then
  confere_tudo
  ok "conferência de antes da parada concluída. Nada foi escrito. Pode parar os serviços e rodar a troca (mesmo bloco)."
  exit 0
fi
# Tudo parado: exigir ZERO conexões em TODAS as bases envolvidas (inclusive as que ficam) ANTES da conferência cruzada.
n=1
t=0
while [ "$t" -lt 20 ]; do
  n="$(conexoes)" || fail "não li as conexões de todas as bases envolvidas"
  [ "$n" = 0 ] && break
  sleep 1
  t=$((t + 1))
done
[ "$n" = 0 ] || fail "ainda há $n conexão(ões) nas bases envolvidas (inclusive as que ficam): nada foi trocado"
ok "zero conexões em todas as bases envolvidas antes da conferência parada"
confere_tudo
# Reconfirmar zero conexões imediatamente ANTES da transação de renomear.
n="$(conexoes)" || fail "não reli as conexões antes de renomear"
[ "$n" = 0 ] || fail "apareceu $n conexão(ões) antes de renomear: nada foi trocado"
# Guardar dono, privilégios do dono (CONNECT|CREATE|TEMP), privilégios originais (booleano normalizado t/f), manifesto efetivo e inventário de instâncias paradas.
[ -n "${INST_ATUAL:-}" ] || fail "inventário de instâncias paradas não recebido do host"
mkdir -p "$V/troca"
chmod 700 /backups/volta "$V" "$V/troca"
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$acao" = troca ] || continue
  mkdir -p "$V/troca/$suf"
  chmod 700 "$V/troca/$suf"
  P -d postgres -c "select pg_get_userbyid(datdba) from pg_database where datname = '$banco'" >"$V/troca/$suf/dono" || fail "não gravei o dono de $suf"
  P -d postgres -c "select (case when has_database_privilege(d.datdba, d.datname, 'CONNECT') then 't' else 'f' end) || '|' || (case when has_database_privilege(d.datdba, d.datname, 'CREATE') then 't' else 'f' end) || '|' || (case when has_database_privilege(d.datdba, d.datname, 'TEMP') then 't' else 'f' end) from pg_database d where d.datname = '$banco'" >"$V/troca/$suf/dono-privs" || fail "não gravei os privilégios do dono de $suf"
  [ "$(wc -l <"$V/troca/$suf/dono-privs" | tr -d ' ')" = 1 ] && grep -Eq '^t\|t\|(t|f)$' "$V/troca/$suf/dono-privs" || fail "privilégios do dono lidos de $suf fora do esperado (exigido CONNECT=t e CREATE=t; TEMP opcional)"
  P -d postgres -c "select coalesce(pg_get_userbyid(nullif(a.grantee, 0)), 'PUBLIC') || '|' || a.privilege_type || '|' || case when a.is_grantable then 't' else 'f' end from pg_database d cross join lateral aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where d.datname = '$banco' and a.grantee <> d.datdba order by 1" >"$V/troca/$suf/acl" || fail "não gravei os privilégios de $suf"
  grep -Evx '(PUBLIC|[a-z_][a-z0-9_]*)\|(CONNECT|CREATE|TEMPORARY)\|(t|f)' "$V/troca/$suf/acl" >/dev/null 2>&1 && fail "privilégios lidos de $suf fora do formato esperado"
  {
    printf '%s\n' PUBLIC finah_app finah_provisioner finah_admin
    awk -F'|' '{ print $1 }' "$V/troca/$suf/acl"
  } | sort -u >"$W/rev_guard_$suf"
  grep -Evx '(PUBLIC|[a-z_][a-z0-9_]*)' "$W/rev_guard_$suf" >/dev/null 2>&1 && fail "grantee inválido na lista de fechamento do guardado de $suf"
  chmod 600 "$V/troca/$suf/dono" "$V/troca/$suf/dono-privs" "$V/troca/$suf/acl"
done <"$W/t"
# No caso A, grava também contagem inicial da fila do central (preservada no bloco 8).
if [ "$CASO" = A ]; then
  jq_ex="$(P -d "$CENTRAL" -c "select to_regclass('pgboss.job') is not null")" || fail "não li a fila do central"
  if [ "$jq_ex" = t ]; then
    P -d "$CENTRAL" -c "select count(*) from pgboss.job" >"$V/troca/fila-antes" || fail "não contei a fila do central"
  else
    echo "ausente" >"$V/troca/fila-antes"
  fi
  chmod 600 "$V/troca/fila-antes"
fi
cp "$V/ordem/manifesto" "$V/troca/efetivo"
chmod 600 "$V/troca/efetivo"
printf '%s\n' "$INST_ATUAL" >"$V/troca/instancias"
chmod 600 "$V/troca/instancias"
date +%s >"$V/troca.ts"
chmod 600 "$V/troca.ts"
PASSO=troca
# A troca: UMA conexão, UMA transação. Se algo falhar, nada vale; o estado é decidido pelos nomes lidos depois.
{
  echo "begin;"
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    [ "$acao" = troca ] || continue
    echo "alter database \"$banco\" rename to \"$guard\";"
    echo "alter database \"$rest\" rename to \"$banco\";"
    if [ "$tipo" = familia ] && [ "$suf" != principal ]; then echo "alter database \"$guard\" owner to \"$SU\";"; fi
    while IFS= read -r rg; do
      [ -n "$rg" ] || continue
      [ "$rg" = "$SU" ] && continue
      if [ "$rg" = PUBLIC ]; then rge=public; else rge="\"$rg\""; fi
      echo "revoke all on database \"$guard\" from $rge;"
    done <"$W/rev_guard_$suf"
  done <"$W/t"
  echo "commit;"
} | psql -X -q -v ON_ERROR_STOP=1 -d postgres >/dev/null 2>&1 || echo "AVISO   a transação da troca devolveu erro; o estado será decidido pelos nomes"
# Estado decidido pelos nomes lidos agora.
trocados=0
intactos=0
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$acao" = troca ] || continue
  em="$(P -d postgres -c "select '' || (select count(*) from pg_database where datname = '$banco') || (select count(*) from pg_database where datname = '$rest') || (select count(*) from pg_database where datname = '$guard')")" || { echo "SAIDA 20"; fail "não li os nomes depois da troca: serviços continuam PARADOS, chame o responsável técnico"; }
  case "$em" in
    101) trocados=$((trocados + 1)) ;;
    110) intactos=$((intactos + 1)) ;;
    *) echo "SAIDA 20"; fail "estado dos nomes de $suf inesperado ($em): serviços continuam PARADOS, chame o responsável técnico" ;;
  esac
done <"$W/t"
if [ "$trocados" -ge 1 ] && [ "$intactos" = 0 ]; then
  if [ "$CASO" != A ]; then
    mc_pos="$(marca_central "$CENTRAL")" || { echo "SAIDA 20"; fail "troca feita, mas não gravei a marca pós-troca do central: serviços PARADOS, chame o responsável técnico"; }
    printf '%s\n' "$mc_pos" >"$V/troca/marca-central-pos-troca"
    chmod 600 "$V/troca/marca-central-pos-troca"
  fi
  ok "troca feita ($trocados banco(s)); serviços seguem parados"
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    [ "$acao" = troca ] || continue
    c="$(P -d postgres -c "select count(*) from pg_database d where d.datname = '$guard' and not exists (select 1 from aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where a.grantee <> d.datdba)")" || c=x
    [ "$c" = 1 ] && ok "guardado de $suf fechado (sem privilégio para ninguém além do dono)" || aviso "guardado de $suf: não confirmei o fechamento (veja o bloco 7)"
  done <"$W/t"
  echo "SAIDA 0"
  exit 0
fi
if [ "$intactos" -ge 1 ] && [ "$trocados" = 0 ]; then
  rm -rf "$V/troca" "$V/troca.ts"
  echo "SAIDA 10"
  fail "a troca NÃO aconteceu (nada foi renomeado)"
fi
echo "SAIDA 20"
fail "troca pela metade: serviços continuam PARADOS, chame o responsável técnico"
EOS
echo "== 1. Conferência com o app ainda no ar (nada é escrito)"
eos b6 pre || para "a conferência de antes da parada não passou. Nada mudou."
echo "== 2. Parando app, worker, backup e provisioner"
dc stop -t 60 app worker backup provisioner >/dev/null || true
if ! parados; then
  sobe || echo "NÃO OK  também falhou ao mandar subir os serviços: chame o responsável técnico agora."
  para "app, worker, backup e provisioner não pararam todos (ou há instância extra/migrate/backfill ativo). Nada foi trocado."
fi
INST_ATUAL="$(capturar_instancias)" || { sobe || true; para "não consegui registrar a identidade das instâncias paradas. Nada foi trocado."; }
export INST_ATUAL
bom "app, worker, backup e provisioner parados (inventário e identidades capturados; o caddy segue no ar)"
echo "== 3. Conferência de novo, tudo parado, e a troca"
saida_arq="$(mktemp)"
eos b6 troca | tee "$saida_arq"
code="${PIPESTATUS[0]}"
saida="$(sed -n 's/^SAIDA //p' "$saida_arq" | tail -n 1)"
rm -f "$saida_arq"
case "$code:$saida" in
  0:0) echo "TROCA FEITA. App, worker, backup e provisioner continuam PARADOS. Próximo: bloco 7 (conferência), depois bloco 8 (migrate)." ;;
  *:10)
    if sobe; then
      echo "A troca NÃO aconteceu; os bancos em uso são os mesmos de antes e os serviços foram mandados subir. Guarde só este texto e avise o responsável técnico."
    else
      echo "A troca NÃO aconteceu, mas FALHOU ao mandar subir os serviços. Chame o responsável técnico agora."
    fi
    ;;
  *) echo "ESTADO INCERTO ou troca pela metade. NÃO suba nada e NÃO repita o bloco. Guarde só este texto e avise o responsável técnico agora." ;;
esac
[ "$code" = 0 ]
}

# ==================== bloco 7 ====================
bloco7() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
RODADA="${RODADA:-}"
[[ "$RODADA" =~ ^[0-9]{8}-[0-9]{6}$ ]] || para "defina RODADA (aaaammdd-hhmmss, a da ordem)"
echo "Volta do dado com dois bancos, bloco 7 (conferência depois da troca; só leitura): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"
parados || para "app, worker, backup e provisioner não estão todos parados (ou há instância extra/migrate/backfill ativo): não siga (chame o responsável técnico)"
IFS= read -r -d '' EOS_b7 <<'EOS' || true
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
# retrato <arquivo.retrato> <banco> <tipo> <rótulo>: o banco bate com o retrato do mesmo instante da cópia (contagens e, nas Famílias, saldos).
# No central, só as linhas "tabela pgboss." são ignoradas, dos dois lados (a fila não é restaurada).
retrato() {
  local r="$1" db="$2" tp="$3" rot="$4" data sql tl
  data="$(sed -n 's/^data //p' "$r" | head -n 1)"
  [ -n "$data" ] && grep -q '^tabela ' "$r" || fail "retrato incompleto ($rot)"
  tl="$(sed -n 's/^tipo //p' "$r" | head -n 1)"
  # Cópia de antes do central pode não ter a linha "tipo": só a cópia legado (caso A, Família principal) vale assim, como Família.
  if [ -z "$tl" ] && [ "${ORIGEM:-padrao}" = legado ] && [ "$tp" = familia ]; then tl=familia; fi
  [ "$tl" = "$tp" ] || fail "o retrato não é do tipo $tp ($rot)"
  if [ "$tp" = central ]; then sql=/usr/local/bin/retrato-tabelas.sql; else sql=/usr/local/bin/retrato.sql; fi
  { echo "data $data"; echo "tipo $tp"; psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$data" -d "$db" -f "$sql" </dev/null; } >"$W/ret.b" 2>/dev/null || fail "não consegui ler o banco para o retrato ($rot)"
  if [ "$tp" = central ]; then
    grep -v -E '^tabela pgboss\.' "$r" >"$W/ret.a" || true
    grep -v -E '^tabela pgboss\.' "$W/ret.b" >"$W/ret.c" || true
  else
    cp "$r" "$W/ret.a"
    cp "$W/ret.b" "$W/ret.c"
  fi
  awk -v rot="$rot" '
    { k = $1 " " $2; if (!(k in seen)) { seen[k] = 1; keys[++n] = k } }
    NR == FNR { a[k] = $3; next }
    { b[k] = $3 }
    END {
      for (i = 1; i <= n; i++) {
        k = keys[i]; split(k, p, " ")
        if (p[1] == "data" || p[1] == "tipo") continue
        okk = (k in a) && (k in b) && a[k] == b[k]
        if (p[1] == "tabela") {
          t++
          if (!okk) { td++; print "        " rot " " p[2] ": retrato " ((k in a) ? a[k] : "-") ", banco " ((k in b) ? b[k] : "-") }
        } else { s++; if (!okk) sd++ }
      }
      print "        " rot ": " t + 0 " tabelas e " s + 0 " saldos conferidos, " td + 0 " tabelas e " sd + 0 " saldos diferentes"
      exit (td + sd > 0)
    }' "$W/ret.a" "$W/ret.c" || fail "contagens ou saldos de $rot não batem com o retrato"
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
# Bloco 7 (fase 7), dentro do contêiner: leitura depois da troca, serviços parados. Não escreve nada.
printf '%s' "${RODADA:-}" | grep -Eq '^[0-9]{8}-[0-9]{6}$' || fail "RODADA inválida (aaaammdd-hhmmss, a da ordem)"
if [ "$CASO" = A ]; then printf '%s' "${MARCA:-}" | grep -Eq '^[0-9a-f]{16}$' || fail "caso A: defina MARCA com a linha MARCA= do bloco 4"; fi
[ -f "$V/troca.ts" ] || fail "não há registro de troca em $V (o bloco 6 não terminou com troca feita)"
confere_manifesto "$V/troca/efetivo"
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$acao" = troca ] || continue
  existe_db "$banco" && existe_db "$guard" || fail "faltam o banco em uso ou o guardado de $suf"
  existe_db "$rest" && fail "o nome $rest ainda existe: troca incompleta"
  # Conferir o dono efetivo E as permissões (fechado) de cada banco guardado.
  dg="$(P -d postgres -c "select pg_get_userbyid(datdba) from pg_database where datname = '$guard'")" || fail "não li o dono efetivo do guardado de $suf"
  if [ "$tipo" = familia ] && [ "$suf" != principal ]; then
    [ "$dg" = "$SU" ] || fail "o dono efetivo do guardado de $suf é $dg (esperava superusuário $SU)"
  else
    dorig="$(cat "$V/troca/$suf/dono")" || fail "não li o dono original guardado de $suf"
    [ "$dg" = "$dorig" ] && [ "$dg" != finah_app ] && [ "$dg" != finah_provisioner ] || fail "dono efetivo inesperado do guardado de $suf ($dg)"
  fi
  c="$(P -d postgres -c "select count(*) from pg_database d where d.datname = '$guard' and not exists (select 1 from aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where a.grantee <> d.datdba)")" || fail "não li os privilégios do guardado de $suf"
  [ "$c" = 1 ] || fail "o guardado de $suf ainda dá privilégio a outro papel"
  ok "$suf: em uso = a cópia restaurada, guardado fechado com dono efetivo $dg"
  case "$tipo" in central) sd=central ;; *) if [ "${ORIGEM:-padrao}" = legado ]; then sd=legado; else sd="fam-$id"; fi ;; esac
  if [ "$tipo" = central ]; then tp=central; else tp=familia; fi
  retrato "$V/ordem/$sd/$banco-$RODADA.retrato" "$banco" "$tp" "$suf"
done <"$W/t"
vivas
ok "Famílias ativas ou bloqueadas do central em uso batem com LINHAS"
[ "$(P -d "$CENTRAL" -c "select count(*) from public.central_meta where key = 'backfill_closed'")" = 1 ] || fail "o central em uso não tem backfill_closed"
P -d "$CENTRAL" -c "select db_name from public.households where status in ('active', 'blocked') order by 1" >"$W/dbs" || fail "não li os bancos das Famílias"
while IFS= read -r n; do
  nome_de_banco_valido "$n" && existe_db "$n" || fail "uma Família ativa ou bloqueada aponta para banco que não existe"
done <"$W/dbs"
ok "todas as Famílias ativas ou bloqueadas têm banco"
CALVO="$CENTRAL"
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$tipo" = familia ] || continue
  if cruzada "$CENTRAL" "$id" "$banco"; then ok "Família $suf: cruzada com o central em uso = zero diferenças ($CRZ_AQUI ids)"; else fail "Família $suf: cruzada NÃO fechou (sem vínculo $CRZ_SEM, outra Família $CRZ_OUTRA, desta $CRZ_AQUI, ativo sem usuário $CRZ_ORF)"; fi
done <"$W/t"
if [ "$CASO" = A ]; then
  m="$(marca_central "$CENTRAL")" || fail "não calculei a marca do central"
  [ "$m" = "$MARCA" ] && ok "caso A: o central segue o mesmo (marca igual)" || fail "caso A: o central mudou (marca diferente)"
fi
echo "PRONTO  troca conferida (manifesto, donos efetivos, fechamento, retratos e cruzada); serviços seguem parados. Próximo: bloco 8 (migrate)."
EOS
eos b7
code=$?
[ "$code" = 0 ] && echo "Bloco 7: OK. Próximo: bloco 8." || echo "Bloco 7: NÃO OK (saída $code). Serviços continuam PARADOS. Guarde só este texto e avise o responsável técnico."
}

# ==================== bloco 8 ====================
bloco8() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
echo "Volta do dado com dois bancos, bloco 8 (migrate das versões novas sobre os bancos trocados; serviços PARADOS): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"
parados || para "app, worker, backup e provisioner não estão todos parados (ou há instância extra/migrate/backfill ativo): não siga (chame o responsável técnico)"
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
imagem_ok || para "IMG_ID da ordem não bate com finah:local, app, worker, provisioner ou migrate (condição de parada)"
ler_journals || para "imagem sem banco central ou journals ilegíveis"
[ "$MC" = "$MIG_CENTRAL" ] && [ "$MF" = "$MIG_FAMILIA" ] || para "a imagem traz $MC (central) e $MF (Famílias) migrações, e a ordem diz $MIG_CENTRAL e $MIG_FAMILIA"
bom "imagem com banco central confirmada: $MC migrações do central (última $ULT_C) e $MF das Famílias (última $ULT_F)"
IFS= read -r -d '' EOS_b8 <<'EOS' || true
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
# ---- conferência de migrações pelo histórico temporal (when do _journal.json, como src/db/household-migrate.ts) ----
# versao <banco> <lista_when_virgula> <modo: prefixo|exato> <rótulo>: recusa falha de leitura, histórico divergente ou banco à frente.
versao() {
  local db="$1" jlist="$2" modo="$3" rot="$4" ex
  printf '%s' "$jlist" | grep -Eq '^[0-9]+(,[0-9]+)*$' || fail "journal da imagem inválido para $rot"
  printf '%s\n' "$jlist" | tr ',' '\n' >"$W/v_img"
  ex="$(P -d "$db" -c "select to_regclass('drizzle.__drizzle_migrations') is not null")" || fail "não consegui ler o catálogo de migrações de $rot"
  case "$ex" in
    t)
      P -d "$db" -c "select coalesce(created_at::text, 'NULL') from drizzle.__drizzle_migrations order by created_at asc, id asc" >"$W/v_db" || fail "não consegui ler o histórico de migrações de $rot"
      ;;
    f)
      : >"$W/v_db"
      ;;
    *)
      fail "resposta inválida ao ler o catálogo de migrações de $rot"
      ;;
  esac
  awk -v rot="$rot" -v modo="$modo" '
    NR == FNR { img[++ni] = $1 + 0; next }
    {
      if ($0 !~ /^[0-9]+$/) { print "NÃO OK  " rot ": registro de migração inválido"; exit 2 }
      db[++nd] = $1 + 0
      if (nd > 1 && db[nd] <= db[nd - 1]) { print "NÃO OK  " rot ": histórico de migrações fora de ordem ou duplicado"; exit 2 }
    }
    END {
      if (nd > ni) { print "NÃO OK  " rot " está À FRENTE da versão que sobe (" nd " de " ni ")"; exit 2 }
      if (nd > 0 && db[nd] > img[ni]) { print "NÃO OK  " rot " tem migração mais nova que a versão que sobe"; exit 2 }
      for (i = 1; i <= nd; i++) {
        if (db[i] != img[i]) { print "NÃO OK  " rot ": histórico de migrações diverge do journal da imagem na posição " i; exit 2 }
      }
      if (modo == "exato" && nd != ni) { print "NÃO OK  " rot ": esperava " ni " migrações exatas, achei " nd; exit 2 }
      if (nd < ni) { print "AVISO   " rot " está atrasado: " nd " de " ni " (prefixo confere; o migrate aplica o resto)"; exit 0 }
      print "OK      " rot ": " nd " de " ni " migrações conferem com o journal da imagem"
    }' "$W/v_img" "$W/v_db" || exit 1
}
if [ "${1:-}" = pre ]; then
  # Conferência prévia ANTES de chamar migrate (recusa execução fora de ordem, manifesto divergente ou conexões ativas; somente leitura no caso A; em B/C, após todas as pré-checagens, libera apenas CONNECT em $CENTRAL para finah_provisioner, mantendo PUBLIC/finah_app/finah_admin fechados e hh_* sem pré-grant).
  [ -f "$V/troca.ts" ] && [ ! -L "$V/troca.ts" ] || fail "não há registro de troca em $V (o bloco 6 não terminou com troca feita)"
  confere_manifesto "$V/troca/efetivo"
  vivas
  if [ "$CASO" = A ]; then
    [ -f "$V/troca/fila-antes" ] && [ ! -L "$V/troca/fila-antes" ] || fail "caso A: falta o registro inicial da fila ($V/troca/fila-antes)"
  fi
  lista_todas="$(lista_bancos_sql troca)"
  n="$(P -d postgres -c "select count(*) from pg_stat_activity where datname in ($lista_todas) and pid <> pg_backend_pid() and backend_type = 'client backend'")" || fail "não li as conexões das bases envolvidas antes do migrate"
  [ "$n" = 0 ] || fail "há $n conexão(ões) nas bases envolvidas (inclusive as que ficam) antes do migrate"
  if [ "$CASO" != A ]; then
    psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "grant connect on database \"$CENTRAL\" to finah_provisioner" >/dev/null 2>&1 || fail "não consegui liberar CONNECT em $CENTRAL para finah_provisioner antes do migrate"
    c_pre="$(P -d postgres -c "select count(*) from pg_database d where d.datname = '$CENTRAL' and has_database_privilege('finah_provisioner', d.datname, 'CONNECT') and not has_database_privilege('public', d.datname, 'CONNECT') and not has_database_privilege('finah_app', d.datname, 'CONNECT') and not has_database_privilege('finah_admin', d.datname, 'CONNECT') and not exists (select 1 from aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where a.grantee <> d.datdba and not (a.grantee <> 0 and pg_get_userbyid(a.grantee) = 'finah_provisioner' and a.privilege_type = 'CONNECT'))")" || fail "não conferi os privilégios de $CENTRAL após liberar CONNECT para finah_provisioner"
    [ "$c_pre" = 1 ] || fail "privilégios inesperados em $CENTRAL antes do migrate (esperava apenas CONNECT para finah_provisioner, com PUBLIC/finah_app/finah_admin fechados)"
    ok "conferência prévia do bloco 8 OK (troca.ts, manifesto efetivo, Famílias, zero conexões e CONNECT em $CENTRAL liberado só para finah_provisioner; PUBLIC/app/admin fechados; hh_* sem pré-grant)"
  else
    ok "conferência prévia do bloco 8: troca.ts, manifesto efetivo, Famílias e zero conexões OK (somente leitura)"
  fi
  exit 0
fi
# Bloco 8 (fase 8), dentro do contêiner: confere igualdade EXATA do histórico de migrações (central e Famílias), fila (vazia em B/C; preservada em A) e devolve o dono dos bancos hh_ trocados.
printf '%s' "${ULT_C:-}" | grep -Eq '^[0-9A-Za-z_]+$' && printf '%s' "${ULT_F:-}" | grep -Eq '^[0-9A-Za-z_]+$' || fail "ULT_C e ULT_F ilegíveis"
confere_manifesto "$V/troca/efetivo"
vivas
versao "$CENTRAL" "$J_CENTRAL" exato "central em uso"
j="$(P -d "$CENTRAL" -c "select to_regclass('pgboss.job') is not null")" || fail "não li a fila do central"
if [ "$CASO" = A ]; then
  # Caso A: o central não trocou; preservar e conferir a fila sem apagar tarefas.
  [ -f "$V/troca/fila-antes" ] && [ ! -L "$V/troca/fila-antes" ] || fail "caso A: falta o registro inicial da fila ($V/troca/fila-antes)"
  qa="$(cat "$V/troca/fila-antes")"
  case "$qa" in
    ausente) ;;
    *[!0-9]* | '') fail "caso A: valor ilegível em $V/troca/fila-antes" ;;
  esac
  if [ "$j" = t ]; then
    qj="$(P -d "$CENTRAL" -c "select count(*) from pgboss.job")" || fail "não contei a fila do central no caso A"
    if [ "$qa" != ausente ] && [ "$qj" -lt "$qa" ]; then
      fail "caso A: tarefas da fila do central diminuíram durante o migrate (antes $qa, agora $qj)"
    fi
    ok "caso A: central original mantido; fila preservada ($qj tarefa(s) em pgboss.job; antes: $qa)"
  else
    [ "$qa" = ausente ] || fail "caso A: a fila do central (pgboss.job) desapareceu durante o migrate (antes tinha $qa tarefa(s))"
    ok "caso A: fila ainda não criada no central original (antes: ausente)"
  fi
else
  # Casos B e C: o central foi restaurado sem a fila; exigir fila vazia.
  if [ "$j" = t ]; then
    [ "$(P -d "$CENTRAL" -c "select count(*) from pgboss.job")" = 0 ] && ok "fila do central restaurado vazia" || fail "a fila (pgboss.job) do central restaurado tem linhas: recusa"
  else
    ok "fila do central restaurado ainda não criada (o worker cria ao subir)"
  fi
fi
P -d "$CENTRAL" -c "select id || '|' || db_name || '|' || coalesce(schema_version, '') from public.households where status in ('active', 'blocked') order by 1" >"$W/hv" || fail "não li as Famílias do central"
while IFS='|' read -r id db sv; do
  nome_de_banco_valido "$db" || fail "nome de banco inválido numa Família"
  [ "$db" = "$PGDATABASE" ] && s=principal || s="${db#hh_}"
  versao "$db" "$J_FAMILIA" exato "Família $s"
  [ "$sv" = "$ULT_F" ] || fail "Família $s: schema_version no central ($sv) difere da última da imagem ($ULT_F)"
  ok "Família $s: schema_version = $ULT_F"
done <"$W/hv"
# Dono do banco das Famílias hh_ trocadas (menos a principal): finah_provisioner, como todo banco de Família provisionado.
while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
  [ "$tipo" = familia ] && [ "$acao" = troca ] && [ "$suf" != principal ] || continue
  psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "alter database \"$banco\" owner to finah_provisioner" >/dev/null 2>&1 || fail "não consegui devolver o dono do banco da Família $suf"
  o="$(P -d postgres -c "select pg_get_userbyid(datdba) from pg_database where datname = '$banco'")" || fail "não li o dono da Família $suf"
  [ "$o" = finah_provisioner ] && ok "Família $suf: dono do banco = finah_provisioner" || fail "Família $suf: dono do banco não ficou finah_provisioner"
done <"$W/t"
echo "PRONTO  migrate conferido (histórico exato do central e das Famílias, fila e donos). Serviços seguem parados."
EOS
echo "== 1. Conferência prévia (troca.ts, manifesto efetivo, Famílias e zero conexões; em B/C libera CONNECT em finah_central só para finah_provisioner)"
eos b8 pre || para "conferência prévia do bloco 8 falhou: o migrate NÃO rodou. Serviços continuam PARADOS."
bom "conferência prévia OK (migrate liberado)"
echo "== 2. migrate (até 30 minutos; não interrompa; saída bruta fica só em diagnóstico local 0600)"
DIAG="$DIAG_DIR/finah-volta-diag/$CARIMBO"
mkdir -p "$DIAG_DIR/finah-volta-diag" "$DIAG"
chmod 700 "$DIAG_DIR/finah-volta-diag" "$DIAG"
log="$DIAG/bloco8-migrate.log"
install -m 600 /dev/null "$log"
code=0
timeout 1800 docker compose run --rm --no-deps -T migrate >"$log" 2>&1 </dev/null || code=$?
if [ "$code" != 0 ]; then
  echo "NÃO OK  fase 8/migrate: saiu com código $code. Serviços continuam PARADOS. NÃO repita e NÃO suba nada: guarde só este texto e avise o responsável técnico (diagnóstico local 0600 em $log; não colar fora do servidor)."
  exit 1
fi
rm -f "$log"
bom "fase 8/migrate: terminou com código 0"
echo "== 3. Conferência exata das migrações, fila e dono dos bancos hh_ trocados"
eos b8
code=$?
[ "$code" = 0 ] && echo "Bloco 8: OK. Serviços seguem PARADOS. Próximo: bloco 9 (casos B e C) ou bloco 10 (caso A)." || echo "Bloco 8: NÃO OK (saída $code). Serviços continuam PARADOS. Guarde só este texto e avise o responsável técnico."
}

# ==================== bloco 9 ====================
bloco9() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
echo "Volta do dado com dois bancos, bloco 9 (sessões e linha de base; casos B e C; serviços PARADOS): $(date '+%d/%m/%Y %H:%M:%S')"
if [ "$CASO" = A ]; then echo "Caso A: o central não troca; não há nada a fazer aqui. Próximo: bloco 10."; exit 0; fi
dc ps -a >/dev/null || para "o docker compose não respondeu"
parados || para "app, worker, backup e provisioner não estão todos parados (ou há instância extra/migrate/backfill ativo): não siga (chame o responsável técnico)"
ts="$(docker compose run --rm --no-deps -T --entrypoint cat backup "/backups/volta/$CARIMBO/troca.ts" </dev/null 2>/dev/null)" || ts=""
[[ "$ts" =~ ^[0-9]+$ ]] || para "não li o registro da troca (bloco 6) desta ordem"
INST_ATUAL="$(capturar_instancias)" || para "não li a identidade e o início das instâncias paradas"
while IFS='|' read -r s _ ep; do
  [[ "$ep" =~ ^[0-9]+$ ]] || para "registro de início inválido para $s: linha de base recusada"
  [ "$s" = backfill_max ] && { [ "$ep" -lt "$ts" ] || para "backfill iniciou depois da troca: linha de base recusada"; continue; }
  [ "$ep" -lt "$ts" ] || para "$s iniciou depois da troca: a linha de base NÃO será gravada agora (chame o responsável técnico)"
done <<< "$INST_ATUAL"
export INST_ATUAL
bom "app, worker, backup e provisioner parados e não iniciados desde a troca"
IFS= read -r -d '' EOS_b9 <<'EOS' || true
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
# Zero convites VÁLIDOS no banco $1 (válido = o que o app aceita hoje: não usado, não revogado e não vencido, pelo now() desta conferência).
# Só lê. Vazio, ilegível ou erro = recusa.
convites_validos() { # convites_validos <banco> <rótulo>
  local n
  n="$(P -d "$1" -c "select count(*) from public.invites where used_at is null and revoked_at is null and expires_at > now()")" || fail "não consegui contar os convites válidos do central $2: nada foi gravado e os serviços seguem PARADOS"
  case "$n" in '' | *[!0-9]*) fail "contagem de convites válidos do central $2 ilegível: nada foi gravado e os serviços seguem PARADOS" ;; esac
  [ "$n" = 0 ] || fail "há $n convite(s) válido(s) (não usados, não revogados e não vencidos) no central $2: nada foi gravado e os serviços seguem PARADOS (a troca já foi feita). Decisão de quem deu a ordem, com a segurança: volta (bloco 12) ou nova ordem"
  ok "central $2: zero convites válidos"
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
# contas <banco A, a cópia> <banco B, o em uso: a sessão roda nele>: imprime em "$W/cmp" as linhas dif|tabela|tipo|n e perda|tabela|n.
# Tipos: some (só em B), volta (só em A), reativa (A devolve ou amplia acesso, inclusive titularidade, Família ou prazo de convite), muda (outra diferença de estado), credencial (senha, segundo fator, códigos).
# Fora da conta: último passo do autenticador, versão de sessão, last_seen_at e updated_at.
contas() {
  local A="$1" B="$2" t
  local pa pb pr_a pr_b
  pa="$(P -d "$A" -c "select (to_regclass('public.provision_retries') is not null)::int")" || fail "comparação de contas: não li a tabela provision_retries do banco A (nada foi alterado)"
  pb="$(P -d "$B" -c "select (to_regclass('public.provision_retries') is not null)::int")" || fail "comparação de contas: não li a tabela provision_retries do banco B (nada foi alterado)"
  case "$pa$pb" in [01][01]) ;; *) fail "comparação de contas: leitura de provision_retries ilegível (nada foi alterado)" ;; esac
  if [ "$pa" = 1 ]; then pr_a="count(*) from public.provision_retries"; else pr_a="0"; fi
  if [ "$pb" = 1 ]; then pr_b="(select count(*) from public.provision_retries)::bigint"; else pr_b="0::bigint"; fi
  local ca cb ua sa ub sb
  ca="$(P -d "$A" -c "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'invites' and column_name in ('used_by_account_id', 'signup_deleted_at')")" || fail "comparação de contas: não li as colunas de invites do banco A (nada foi alterado)"
  cb="$(P -d "$B" -c "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'invites' and column_name in ('used_by_account_id', 'signup_deleted_at')")" || fail "comparação de contas: não li as colunas de invites do banco B (nada foi alterado)"
  case "$ca$cb" in [02][02]) ;; *) fail "comparação de contas: invites com UMA só das 2 colunas da 0004 (used_by_account_id, signup_deleted_at) em um dos bancos: chame o responsável técnico (nada foi alterado)" ;; esac
  if [ "$ca" = 2 ]; then ua="used_by_account_id"; sa="signup_deleted_at"; else ua="null::uuid"; sa="null::timestamptz"; fi
  if [ "$cb" = 2 ]; then ub="used_by_account_id"; sb="signup_deleted_at"; else ub="null::uuid"; sb="null::timestamptz"; fi
  [ "$ca" = "$cb" ] || aviso "convites: as 2 colunas da 0004 existem só em um dos bancos (a migração ainda não rodou no outro): comparadas como vazias"
  {
    echo "begin;"
    echo "create temp table a_acc (id uuid, email text, name text, status text, password_hash text, totp_secret text, totp_pending_secret text, totp_enabled_at timestamptz, recovery_code_hashes text[], pending_recovery_code_hashes text[]) on commit drop;"
    echo "create temp table a_mem (account_id uuid, household_id uuid, role text, left_at timestamptz) on commit drop;"
    echo "create temp table a_hh (id uuid, db_name text, status text) on commit drop;"
    echo "create temp table a_inv (id uuid, kind text, household_id uuid, expires_at timestamptz, used_at timestamptz, revoked_at timestamptz, used_by_account_id uuid, signup_deleted_at timestamptz) on commit drop;"
    echo "create temp table b_inv on commit drop as select id, kind::text as kind, household_id, expires_at, used_at, revoked_at, $ub as used_by_account_id, $sb as signup_deleted_at from public.invites;"
    echo "create temp table a_del (id uuid, kind text, household_id uuid, status text, done_at timestamptz) on commit drop;"
    echo "create temp table a_adm (id uuid, email text, password_hash text, totp_secret text, totp_pending_secret text, totp_enabled_at timestamptz, recovery_code_hashes text[]) on commit drop;"
    echo "create temp table a_cnt (t text, n bigint) on commit drop;"
    echo "create temp table b_prn on commit drop as select $pr_b as n;"
    for t in \
      "a_acc|select id, email, name, status::text, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes, pending_recovery_code_hashes from public.accounts" \
      "a_mem|select account_id, household_id, role::text, left_at from public.memberships" \
      "a_hh|select id, db_name, status::text from public.households" \
      "a_inv|select id, kind::text, household_id, expires_at, used_at, revoked_at, $ua, $sa from public.invites" \
      "a_del|select id, kind::text, household_id, status::text, done_at from public.deletion_requests" \
      "a_adm|select id, email, password_hash, totp_secret, totp_pending_secret, totp_enabled_at, recovery_code_hashes from public.admin_users" \
      "a_cnt|select 'account_audit', count(*) from public.account_audit union all select 'admin_audit', count(*) from public.admin_audit union all select 'provision_retries', $pr_a"; do
      echo "copy ${t%%|*} from stdin;"
      # Leitura com falha manda uma linha inválida: o copy recusa e a transação inteira cai.
      psql -X -q -tA -v ON_ERROR_STOP=1 -d "$A" -c "copy (${t#*|}) to stdout" 2>/dev/null </dev/null || echo leitura-falhou
      echo '\.'
    done
    cat <<'SQL'
select 'dif|' || t || '|' || tipo || '|' || n
from (
  select 'accounts' t, tipo, n from (
    select 'some' tipo, count(*) n from public.accounts b where not exists (select 1 from a_acc a where a.id = b.id)
    union all select 'volta', count(*) from a_acc a where not exists (select 1 from public.accounts b where b.id = a.id)
    union all select 'reativa', count(*) from a_acc a join public.accounts b on b.id = a.id
      where a.status = 'active' and b.status::text <> 'active'
    union all select 'muda', count(*) from a_acc a join public.accounts b on b.id = a.id
      where not (a.status = 'active' and b.status::text <> 'active')
        and (a.email, a.name, a.status) is distinct from (b.email, b.name, b.status::text)
    union all select 'credencial', count(*) from a_acc a join public.accounts b on b.id = a.id
      where (a.password_hash, a.totp_secret, a.totp_pending_secret, a.totp_enabled_at, a.recovery_code_hashes, a.pending_recovery_code_hashes)
        is distinct from (b.password_hash, b.totp_secret, b.totp_pending_secret, b.totp_enabled_at, b.recovery_code_hashes, b.pending_recovery_code_hashes)
  ) q
  union all select 'memberships', tipo, n from (
    select 'some' tipo, count(*) n from public.memberships b where not exists (select 1 from a_mem a where a.account_id = b.account_id)
    union all select 'volta', count(*) from a_mem a where not exists (select 1 from public.memberships b where b.account_id = a.account_id)
    union all select 'reativa', count(*) from a_mem a join public.memberships b on b.account_id = a.account_id
      where a.left_at is null and (
        b.left_at is not null
        or (a.role = 'titular' and b.role::text <> 'titular')
        or a.household_id <> b.household_id
      )
    union all select 'muda', count(*) from a_mem a join public.memberships b on b.account_id = a.account_id
      where not (
        a.left_at is null and (
          b.left_at is not null
          or (a.role = 'titular' and b.role::text <> 'titular')
          or a.household_id <> b.household_id
        )
      )
        and (a.household_id, a.role, a.left_at) is distinct from (b.household_id, b.role::text, b.left_at)
  ) q
  union all select 'households', tipo, n from (
    select 'some' tipo, count(*) n from public.households b where not exists (select 1 from a_hh a where a.id = b.id)
    union all select 'volta', count(*) from a_hh a where not exists (select 1 from public.households b where b.id = a.id)
    union all select 'reativa', count(*) from a_hh a join public.households b on b.id = a.id
      where (a.status = 'active' and b.status::text <> 'active') or (b.status::text in ('deleting', 'deleted') and a.status <> b.status::text)
    union all select 'muda', count(*) from a_hh a join public.households b on b.id = a.id
      where not ((a.status = 'active' and b.status::text <> 'active') or (b.status::text in ('deleting', 'deleted') and a.status <> b.status::text))
        and (a.db_name, a.status) is distinct from (b.db_name, b.status::text)
  ) q
  union all select 'invites', tipo, n from (
    select 'some' tipo, count(*) n from b_inv b where not exists (select 1 from a_inv a where a.id = b.id)
    union all select 'volta', count(*) from a_inv a where not exists (select 1 from b_inv b where b.id = a.id)
    union all select 'reativa', count(*) from a_inv a join b_inv b on b.id = a.id
      where a.used_at is null and a.revoked_at is null and (
        b.used_at is not null
        or b.revoked_at is not null
        or (a.expires_at > b.expires_at and a.expires_at > now())
        or (a.expires_at > now() and (a.kind, a.household_id) is distinct from (b.kind::text, b.household_id))
      )
    union all select 'muda', count(*) from a_inv a join b_inv b on b.id = a.id
      where not (
        a.used_at is null and a.revoked_at is null and (
          b.used_at is not null
          or b.revoked_at is not null
          or (a.expires_at > b.expires_at and a.expires_at > now())
          or (a.expires_at > now() and (a.kind, a.household_id) is distinct from (b.kind::text, b.household_id))
        )
      )
        and (a.kind, a.household_id, a.expires_at, a.used_at, a.revoked_at, a.used_by_account_id, a.signup_deleted_at) is distinct from (b.kind::text, b.household_id, b.expires_at, b.used_at, b.revoked_at, b.used_by_account_id, b.signup_deleted_at)
  ) q
  union all select 'deletion_requests', tipo, n from (
    select 'some' tipo, count(*) n from public.deletion_requests b where not exists (select 1 from a_del a where a.id = b.id)
    union all select 'volta', count(*) from a_del a where not exists (select 1 from public.deletion_requests b where b.id = a.id)
    union all select 'reativa', count(*) from a_del a join public.deletion_requests b on b.id = a.id
      where a.status in ('pending', 'approved', 'waiting_exports') and b.status::text in ('cancelled', 'done')
    union all select 'muda', count(*) from a_del a join public.deletion_requests b on b.id = a.id
      where not (a.status in ('pending', 'approved', 'waiting_exports') and b.status::text in ('cancelled', 'done'))
        and (a.kind, a.household_id, a.status, a.done_at) is distinct from (b.kind::text, b.household_id, b.status::text, b.done_at)
  ) q
  union all select 'admin_users', tipo, n from (
    select 'some' tipo, count(*) n from public.admin_users b where not exists (select 1 from a_adm a where a.id = b.id)
    union all select 'volta', count(*) from a_adm a where not exists (select 1 from public.admin_users b where b.id = a.id)
    union all select 'muda', count(*) from a_adm a join public.admin_users b on b.id = a.id where a.email is distinct from b.email
    union all select 'credencial', count(*) from a_adm a join public.admin_users b on b.id = a.id
      where (a.password_hash, a.totp_secret, a.totp_pending_secret, a.totp_enabled_at, a.recovery_code_hashes)
        is distinct from (b.password_hash, b.totp_secret, b.totp_pending_secret, b.totp_enabled_at, b.recovery_code_hashes)
  ) q
) d
where n > 0
union all
select 'perda|account_audit|' || (select count(*) from public.account_audit) - (select n from a_cnt where t = 'account_audit')
where (select count(*) from public.account_audit) > (select n from a_cnt where t = 'account_audit')
union all
select 'perda|admin_audit|' || (select count(*) from public.admin_audit) - (select n from a_cnt where t = 'admin_audit')
where (select count(*) from public.admin_audit) > (select n from a_cnt where t = 'admin_audit')
union all
select 'perda|provision_retries|' || (select n from b_prn) - (select n from a_cnt where t = 'provision_retries')
where (select n from b_prn) > (select n from a_cnt where t = 'provision_retries')
order by 1;
commit;
SQL
  } | psql -X -q -tA -v ON_ERROR_STOP=1 -d "$B" >"$W/cmp" 2>/dev/null || fail "comparação de contas: leitura falhou (nada foi alterado)"
}

# esperadas: só reprova a diferença FORA da ordem. ESPERADAS e SIM_CIBER: linhas "tabela:tipo:quantidade".
# Tipos volta, reativa e credencial (devolvem ou ampliam acesso) só passam com a mesma linha em SIM_CIBER.
esperadas() {
  local f="[a-z_]+:(some|volta|reativa|muda|credencial):[0-9]+"
  printf '%s\n' "${ESPERADAS:-}" | sed 's/[[:space:]]*$//; /^$/d' | sort >"$W/esp"
  printf '%s\n' "${SIM_CIBER:-}" | sed 's/[[:space:]]*$//; /^$/d' | sort >"$W/sim"
  if grep -Evx "$f" "$W/esp" "$W/sim" >/dev/null 2>&1; then fail "ESPERADAS ou SIM_CIBER fora do formato tabela:tipo:quantidade"; fi
  grep '^dif|' "$W/cmp" | awk -F'|' '{ print $2 ":" $3 ":" $4 }' | sort >"$W/real" || true
  if ! cmp -s "$W/real" "$W/esp"; then
    echo "        diferentes fora da ordem (tabela:tipo:quantidade):"
    comm -23 "$W/real" "$W/esp" | sed 's/^/          achei e a ordem não cobre: /'
    comm -13 "$W/real" "$W/esp" | sed 's/^/          a ordem espera e não achei: /'
    fail "a comparação de contas não é a da ordem"
  fi
  while IFS=: read -r tb tp n; do
    case "$tp" in
      volta | reativa | credencial) grep -qx "$tb:$tp:$n" "$W/sim" || fail "falta SIM da segurança para $tb:$tp:$n" ;;
    esac
  done <"$W/esp"
  ok "diferenças do central iguais às da ordem ($(wc -l <"$W/esp" | tr -d ' ') linhas; SIM do dia ${SIM_CIBER_DIA})"
  grep '^perda|' "$W/cmp" | sed 's/^perda|/        auditoria que se perde: /; s/|/ /' || true
}
# Bloco 9 (fase 9), dentro do contêiner: casos B e C, serviços parados e nunca subidos desde a troca.
# Confere manifesto efetivo, compara contas, leva maior totp_last_step, sobe session_version e grava a linha de base com credenciais separadas (senha, TOTP ativo, TOTP pendente, recuperação), vínculos (com papel) e convites (com uso, prazo e destino).
confere_manifesto "$V/troca/efetivo"
[ ! -e "$V/troca/tentou-subir" ] || fail "já houve tentativa de subida (bloco 10): recuso regravar a linha de base"
[ -f "$V/troca/instancias" ] || fail "falta o inventário de instâncias da troca em $V/troca/instancias"
printf '%s\n' "${INST_ATUAL:-}" >"$W/inst_now"
cmp -s "$V/troca/instancias" "$W/inst_now" || fail "as instâncias mudaram desde a troca (bloco 6): recuso gravar ou regravar a linha de base"
ok "identidade e início de todas as instâncias idênticos aos da troca"
GUARD="$(awk -F'|' '$1 == "central" { print $5 }' "$W/t")"
[ -n "$GUARD" ] || fail "não achei o nome do central guardado"
lista_todas="$(lista_bancos_sql volta)"
n=1
t=0
while [ "$t" -lt 20 ]; do
  n="$(P -d postgres -c "select count(*) from pg_stat_activity where datname in ($lista_todas) and pid <> pg_backend_pid() and backend_type = 'client backend'")" || fail "não li as conexões"
  [ "$n" = 0 ] && break
  sleep 1
  t=$((t + 1))
done
[ "$n" = 0 ] || fail "há $n conexão(ões) nas bases envolvidas"
existe_db "$CENTRAL" && existe_db "$GUARD" || fail "falta o central em uso ou o guardado"
convites_validos "$CENTRAL" "novo, em uso"
convites_validos "$GUARD" "antigo, guardado"
# Mesma comparação do bloco 4, agora entre o central NOVO (em uso) e o ANTIGO (guardado, parado desde a troca).
contas "$CENTRAL" "$GUARD"
esperadas
# Versão de sessão: acima dos DOIS centrais e do relógio.
mx() { P -d "$1" -c "select greatest(coalesce((select max(session_version) from public.accounts), 0), coalesce((select max(session_version) from public.admin_users), 0))"; }
mn="$(mx "$CENTRAL")" && mo="$(mx "$GUARD")" || fail "não li a versão de sessão"
printf '%s%s' "$mn" "$mo" | grep -Eq '^[0-9]+$' || fail "versão de sessão ilegível"
relogio=$(($(date +%s) - 1767225600))
SV=$relogio
[ $((mn + 1)) -le "$SV" ] || SV=$((mn + 1))
[ $((mo + 1)) -le "$SV" ] || SV=$((mo + 1))
[ "$SV" -lt 2000000000 ] || fail "versão de sessão calculada grande demais"
ok "versão de sessão nova calculada (acima do relógio e dos dois centrais)"
# Aplica no central NOVO, numa transação: último passo do autenticador = o maior dos dois; session_version em todas as contas e admins.
{
  echo "begin;"
  echo "create temp table o_acc (id uuid, step bigint) on commit drop;"
  echo "create temp table o_adm (id uuid, step bigint) on commit drop;"
  echo "copy o_acc from stdin;"
  psql -X -q -tA -v ON_ERROR_STOP=1 -d "$GUARD" -c "copy (select id, totp_last_step from public.accounts) to stdout" 2>/dev/null </dev/null || echo leitura-falhou
  echo '\.'
  echo "copy o_adm from stdin;"
  psql -X -q -tA -v ON_ERROR_STOP=1 -d "$GUARD" -c "copy (select id, totp_last_step from public.admin_users) to stdout" 2>/dev/null </dev/null || echo leitura-falhou
  echo '\.'
  cat <<SQL
update public.accounts a set totp_last_step = o.step from o_acc o where o.id = a.id and o.step is not null and (a.totp_last_step is null or o.step > a.totp_last_step);
update public.admin_users a set totp_last_step = o.step from o_adm o where o.id = a.id and o.step is not null and (a.totp_last_step is null or o.step > a.totp_last_step);
update public.accounts set session_version = $SV;
update public.admin_users set session_version = $SV;
commit;
SQL
} | psql -X -q -v ON_ERROR_STOP=1 -d "$CENTRAL" >/dev/null 2>&1 || fail "não consegui aplicar sessões e último passo no central novo (nada foi gravado)"
r="$(P -d "$CENTRAL" -c "select (select count(*) from public.accounts where session_version <> $SV) + (select count(*) from public.admin_users where session_version <> $SV)")" || fail "não reli as sessões"
[ "$r" = 0 ] && ok "todas as contas e administradores com a mesma versão de sessão nova (todos terão de entrar de novo)" || fail "versão de sessão não ficou igual em todas as contas"
# Linha de base: estado de acesso e digests separados de credenciais do central novo ANTES de qualquer acesso (arquivo 0600).
# Credenciais separadas em: senha | TOTP ativo (secret, enabled_at) | TOTP pendente | códigos de recuperação.
ci="$(P -d "$CENTRAL" -c "select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'invites' and column_name in ('used_by_account_id', 'signup_deleted_at')")" || fail "não li as colunas de invites do central novo: nada foi gravado"
case "$ci" in 0) INV_UB="'-'"; INV_SD="'-'" ;; 2) INV_UB="coalesce(used_by_account_id::text, '-')"; INV_SD="coalesce(signup_deleted_at::text, '-')" ;; *) fail "invites do central novo com UMA só das 2 colunas da 0004: nada foi gravado" ;; esac
base="$V/linha-de-base"
{
  echo "carimbo $CARIMBO"
  echo "caso $CASO"
  echo "ordem $ORDEM_SHA"
  P -d "$CENTRAL" -v ub="$INV_UB" -v sd="$INV_SD" <<'SQL'
select 'accounts|' || id || '|' || status::text
  || '|' || encode(sha256(convert_to(format('%L', password_hash), 'UTF8')), 'hex')
  || '|' || encode(sha256(convert_to(format('%L,%L', totp_secret, totp_enabled_at), 'UTF8')), 'hex')
  || '|' || encode(sha256(convert_to(format('%L,%L', totp_pending_secret, pending_recovery_code_hashes), 'UTF8')), 'hex')
  || '|' || encode(sha256(convert_to(format('%L', recovery_code_hashes), 'UTF8')), 'hex')
from public.accounts
union all select 'memberships|' || account_id || '|' || household_id || '|' || role::text || '|' || coalesce(left_at::text, '-') from public.memberships
union all select 'households|' || id || '|' || db_name || '|' || status::text from public.households
union all select 'invites|' || id || '|' || kind::text || '|' || coalesce(household_id::text, '-') || '|' || expires_at::text || '|' || coalesce(used_at::text, '-') || '|' || coalesce(revoked_at::text, '-') || '|' || :ub || '|' || :sd from public.invites
union all select 'deletion_requests|' || id || '|' || status::text || '|' || coalesce(done_at::text, '-') from public.deletion_requests
union all select 'admin_users|' || id
  || '|' || encode(sha256(convert_to(format('%L', password_hash), 'UTF8')), 'hex')
  || '|' || encode(sha256(convert_to(format('%L,%L', totp_secret, totp_enabled_at), 'UTF8')), 'hex')
  || '|' || encode(sha256(convert_to(format('%L', totp_pending_secret), 'UTF8')), 'hex')
  || '|' || encode(sha256(convert_to(format('%L', recovery_code_hashes), 'UTF8')), 'hex')
from public.admin_users
order by 1;
SQL
} >"$base.tmp" || { rm -f "$base.tmp"; fail "não gravei a linha de base"; }
[ "$(grep -c '^accounts|' "$base.tmp")" = "$(P -d "$CENTRAL" -c "select count(*) from public.accounts")" ] || { rm -f "$base.tmp"; fail "a linha de base não tem todas as contas"; }
chmod 600 "$base.tmp"
mv -f "$base.tmp" "$base"
ok "linha de base gravada em $V (0600): $(wc -l <"$base" | tr -d ' ') linhas, carimbo $CARIMBO, ordem $ORDEM_SHA"
echo "PRONTO  sessões, último passo e linha de base prontos. Serviços seguem parados."
EOS
eos b9
code=$?
[ "$code" = 0 ] && echo "Bloco 9: OK. Próximo: bloco 10 (subir)." || echo "Bloco 9: NÃO OK (saída $code). Serviços continuam PARADOS. Guarde só este texto e avise o responsável técnico."
}

# ==================== bloco 10 ====================
bloco10() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
echo "Volta do dado com dois bancos, bloco 10 (SOBE app, worker, backup e provisioner sobre os bancos trocados): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"
parados || para "app, worker, backup e provisioner não estão todos parados (ou há instância extra/migrate/backfill ativo): este bloco só sobe a partir de tudo parado"
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
imagem_ok || para "IMG_ID da ordem não bate com finah:local, app, worker, provisioner ou migrate (condição de parada)"
IFS= read -r -d '' EOS_b10 <<'EOS' || true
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
# Bloco 10 (dentro do contêiner): modo "pre" confere manifesto/base e grava tentou-subir; modo "pos" confere recorrências (deleted_at IS NULL), fila e central.
case "${1:-}" in
  pre)
    confere_manifesto "$V/troca/efetivo"
    if [ "$CASO" != A ]; then
      base="$V/linha-de-base"
      [ -f "$base" ] && [ ! -L "$base" ] || fail "linha de base ausente (rode o bloco 9 antes de subir)"
      [ "$(sed -n 1p "$base")" = "carimbo $CARIMBO" ] && [ "$(sed -n 2p "$base")" = "caso $CASO" ] && [ "$(sed -n 3p "$base")" = "ordem $ORDEM_SHA" ] || fail "linha de base não corresponde a esta ordem completa: não suba"
      ok "linha de base desta ordem completa presente"
    fi
    date +%s >"$V/troca/tentou-subir"
    chmod 600 "$V/troca/tentou-subir"
    ok "marcador durável de tentativa de subida gravado em $V/troca/tentou-subir"
    ;;
  pos)
    vivas
    P -d "$CENTRAL" -c "select db_name from public.households where status in ('active', 'blocked') order by 1" >"$W/dbs" || fail "não li os bancos das Famílias"
    while IFS= read -r db; do
      nome_de_banco_valido "$db" || fail "nome de banco inválido"
      s="${db#hh_}"
      [ "$db" = "$PGDATABASE" ] && s=principal
      d="$(P -d "$db" -c "select count(*) from (select 1 from public.transactions where recurring_template_id is not null and deleted_at is null group by recurring_template_id, occurrence_month having count(*) > 1) x")" || fail "não li as recorrências da Família $s"
      [ "$d" = 0 ] && ok "Família $s: nenhuma recorrência ativa duplicada" || fail "Família $s: $d recorrência(s) ativa(s) duplicada(s)"
    done <"$W/dbs"
    jq_ex="$(P -d "$CENTRAL" -c "select to_regclass('pgboss.job') is not null")" || fail "não li o esquema da fila no central"
    [ "$jq_ex" = t ] && ok "fila do central (pgboss.job) criada e acessível" || fail "fila do central (pgboss.job) ainda não foi criada pelo worker"
    a="$(P -d "$CENTRAL" -c "select count(*) from public.accounts")" || fail "não li as contas do central"
    ok "central em uso responde ($a contas)"
    ;;
  *) fail "modo inválido do bloco 10" ;;
esac
EOS
eos b10 pre || para "pré-condição de subida falhou (manifesto ou linha de base). Serviços seguem PARADOS."
echo "== 1. Subindo"
sobe && bom "docker compose up retornou 0" || ruim "docker compose up falhou"
echo "== 2. Saúde do app e de todos os serviços (até 3 min)"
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
if curl -s --max-time 10 http://127.0.0.1:3000/login 2>/dev/null | grep -q 'Finah'; then bom "página de entrada responde"; else ruim "página de entrada não respondeu como esperado"; fi
echo "== 3. Espera de 60 s e conferência de recorrências e fila"
sleep 60
eos b10 pos && bom "recorrências e fila conferidas" || ruim "a conferência de recorrências ou da fila falhou (acima)"
titulo "Resultado"
echo "$bons OK, $ruins NÃO OK"
if [ "$ruins" = 0 ]; then
  echo "SUBIU. Operador: entre manualmente (login real, com o segundo fator) e confira. Em B e C todos terão de entrar de novo. Próximo: bloco 11 (rodada completa de backup), só com ordem aprovada."
else
  echo "HÁ NÃO OK: o app está no ar sobre os bancos trocados. NÃO repita este bloco: guarde só este texto e avise o responsável técnico agora (quem decide voltar é quem deu a ordem; o caminho de volta é o bloco 12)."
  exit 1
fi
}

# ==================== bloco 11 ====================
bloco11() {
# Valores da ordem (os export vêm antes do bloco). Conferência de forma; o conteúdo é conferido de novo dentro do contêiner.
CASO="${CASO:-}"
CARIMBO="${CARIMBO:-}"
LINHAS="${LINHAS:-}"
ORIGEM="${ORIGEM:-padrao}"
MIG_CENTRAL="${MIG_CENTRAL:-}"
MIG_FAMILIA="${MIG_FAMILIA:-}"
IMG_ID="${IMG_ID:-}"
PROCEDENCIA_LOCAL="${PROCEDENCIA_LOCAL:-}"
SIM_CIBER_DIA="${SIM_CIBER_DIA:-}"
case "$CASO" in A | B | C) ;; *) para "defina CASO (A, B ou C), igual ao da ordem" ;; esac
[[ "$CARIMBO" =~ ^[0-9]{8}_[0-9]{4}$ ]] || para "CARIMBO inválido: use aaaammdd_hhmm, o da ordem"
[ -n "$LINHAS" ] || para "defina LINHAS (as linhas da ordem, coladas como estão)"
[[ "$MIG_CENTRAL" =~ ^[0-9]+$ ]] && [[ "$MIG_FAMILIA" =~ ^[0-9]+$ ]] || para "defina MIG_CENTRAL e MIG_FAMILIA (números da ordem)"
case "$ORIGEM" in padrao | legado) ;; *) para "ORIGEM é padrao ou legado" ;; esac
[[ "$IMG_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || para "defina IMG_ID (sha256:... da imagem aprovada com banco central, lida no bloco 0)"
if [ "$CASO" != A ]; then
  [[ "$SIM_CIBER_DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || para "casos B e C exigem SIM_CIBER_DIA (aaaa-mm-dd do SIM escrito da segurança no dia, mesmo sem diferenças)"
fi
DB="$(dc exec -T db sh -c 'printf %s "$POSTGRES_DB"')"
case "$DB" in '' | *[!a-z0-9_]*) para "nome do banco principal ilegível" ;; esac
[ "${CONFIRMO:-}" = "$DB" ] || para "o banco principal é '$DB' e CONFIRMO está '${CONFIRMO:-vazio}'. Confira o nome com o bloco 0."
echo "Volta do dado com dois bancos, bloco 11 (rodada COMPLETA de backup depois da troca): $(date '+%d/%m/%Y %H:%M:%S')"
dc ps -a >/dev/null || para "o docker compose não respondeu"
if janela_ruim; then para "agora é $(TZ=America/Sao_Paulo date +%H%M): janela da geração diária ou da cópia das 03h; espere"; fi
for f in publicacao-pendente rollback-travado; do
  [ ! -e "$E/$f" ] && [ ! -L "$E/$f" ] || para "$f existe: não siga (chame o responsável técnico)"
done
todos_no_ar || para "app, worker, backup, provisioner e db não estão todos no ar (1 instância saudável cada)"
IFS= read -r -d '' EOS_b11 <<'EOS' || true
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
# ---- rodada nova de backup: confere que todos os bancos têm o MESMO carimbo, depois de INICIO, e protege uma cópia em /backups/volta ----
rodada_nova() { # rodada_nova <destino: atual|depois>
  local dest="$1" st="" tipo banco sub base f b s sd
  printf '%s' "${INICIO:-}" | grep -Eq '^[0-9]+$' || fail "INICIO inválido (hora do começo do backup, em segundos)"
  listar_alvos >"$W/alvos" 2>/dev/null || fail "não consegui listar os bancos do backup"
  [ -s "$W/alvos" ] || fail "a lista de bancos do backup veio vazia"
  mkdir -p "$V/$dest"
  chmod 700 /backups/volta "$V" "$V/$dest"
  while read -r tipo banco sub; do
    base="$(alvo_caminho /backups "$sub")"
    f="$(ls -1t "$base/daily/$banco-"*.dump 2>/dev/null | head -n 1)" || true
    [ -n "$f" ] && [ ! -L "$f" ] && [ -f "$f" ] && [ "$(stat -c %Y "$f")" -ge "$INICIO" ] || fail "não achei o backup novo de $banco (feito depois do começo desta rodada)"
    b="${f##*/}"
    s="${b#"$banco"-}"
    s="${s%.dump}"
    [ -z "$st" ] || [ "$st" = "$s" ] || fail "os backups novos não são da mesma rodada (carimbos diferentes)"
    st="$s"
    [ -f "${f%.dump}.retrato" ] && [ ! -L "${f%.dump}.retrato" ] || fail "o backup novo de $banco não tem .retrato válido"
    pg_restore --list "$f" >/dev/null 2>&1 </dev/null || fail "o backup novo de $banco não abre"
    case "$tipo" in central) sd=central ;; familia) sd="fam-${sub#households/}" ;; legado) sd=legado ;; *) fail "tipo de alvo desconhecido no backup" ;; esac
    mkdir -p "$V/$dest/$sd"
    chmod 700 "$V/$dest/$sd"
    cp -p "$f" "${f%.dump}.retrato" "$V/$dest/$sd/" || fail "não consegui proteger o backup novo de $banco"
    cmp -s "$f" "$V/$dest/$sd/$b" && cmp -s "${f%.dump}.retrato" "$V/$dest/$sd/${b%.dump}.retrato" || fail "a cópia protegida de $banco não é igual à original"
    chmod 600 "$V/$dest/$sd/$b" "$V/$dest/$sd/${b%.dump}.retrato"
  done <"$W/alvos"
  while IFS='|' read -r tipo id banco rest guard acao suf pasta; do
    [ "$tipo" = familia ] || continue
    if [ "$CASO" = A ] && [ "$acao" != troca ]; then continue; fi
    grep -q " $banco " "$W/alvos" || fail "o banco $banco da ordem não está na lista do backup"
  done <"$W/t"
  printf '%s\n' "$st" >"$V/$dest/rodada"
  chmod 600 "$V/$dest/rodada"
  ok "rodada nova $st protegida em $V/$dest ($(wc -l <"$W/alvos" | tr -d ' ') bancos, mesmo carimbo)"
}
# Bloco 11 (fase 11), dentro do contêiner: confere manifesto efetivo e protege a rodada completa de DEPOIS da troca.
confere_manifesto "$V/troca/efetivo"
rodada_nova depois
echo "PRONTO  carimbo da rodada: $(cat "$V/depois/rodada")"
EOS
DIAG="$DIAG_DIR/finah-volta-diag/$CARIMBO"
mkdir -p "$DIAG_DIR/finah-volta-diag" "$DIAG"
chmod 700 "$DIAG_DIR/finah-volta-diag" "$DIAG"
log="$DIAG/bloco11-backup.log"
install -m 600 /dev/null "$log"
INICIO="$(date +%s)"
code=0
timeout 2400 docker compose exec -T backup backup.sh >"$log" 2>&1 </dev/null || code=$?
case "$code" in
  0) rm -f "$log"; bom "fase 11/backup: rodada completa terminou com código 0" ;;
  75) echo "AVISO   fase 11/backup: código 75 (cópia local feita e validada; só o envio externo falhou: o envio fica pendente, avise quem deu a ordem; diagnóstico local 0600 em $log, não colar fora do servidor)." ;;
  *) para "fase 11/backup: saiu com código $code. Não repita em seguida: guarde só este texto e avise o responsável técnico (diagnóstico local 0600 em $log; não colar fora do servidor)" ;;
esac
eos b11
code=$?
[ "$code" = 0 ] && echo "Bloco 11: OK. Rodada completa protegida em /backups/volta/$CARIMBO/depois. Hora de término: $(date '+%d/%m/%Y %H:%M:%S')." || echo "Bloco 11: NÃO OK (saída $code). Guarde só este texto e avise o responsável técnico."
}

# Recusa antes de qualquer bloco começar: sem valor padrão para nenhum caminho.
[ "$#" = 1 ] && [[ "$1" =~ ^([0-9]|1[01])$ ]] || para "uso: bash scripts/troca-dois-bancos.sh <0 a 11>"
APP="${APP_DIR:-}"
E="${DEPLOY_STATE_DIR:-}"
[[ "$APP" == /* ]] && [ -d "$APP" ] || para "defina APP_DIR (caminho absoluto da pasta do app)"
[[ "$E" == /* ]] && [ -d "$E" ] || para "defina DEPLOY_STATE_DIR (caminho absoluto da pasta do estado de deploy, que já existe)"
case "$1" in
  5 | 8 | 11)
    [[ "${DIAG_DIR:-}" == /* ]] && [ -d "$DIAG_DIR" ] || para "defina DIAG_DIR (caminho absoluto de uma pasta que já existe, para o diagnóstico local)"
    ;;
esac
cd "$APP" || para "não achei $APP"
"bloco$1"
