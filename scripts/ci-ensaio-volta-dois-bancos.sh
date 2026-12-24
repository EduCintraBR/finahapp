#!/usr/bin/env bash
# Só para a CI: ensaia scripts/volta-dois-bancos.sh em Docker real com dados inventados, em 8 cenários com nome próprio.
# O arquivo ensaiado é o do repositório, byte a byte (VOLTA_SHA256). A troca que prepara cada cenário é a de
# scripts/troca-dois-bancos.sh do mesmo commit (blocos 0 a 10); a soma dele é travada no ensaio da troca, não aqui.
# A saída é pública: só linhas de prefixo conhecido, senhas geradas mascaradas, nada guardado como artefato.
set -euo pipefail

# Mudou o script de volta? O ensaio anterior não vale: atualize a soma no mesmo PR, com nova revisão.
VOLTA_SHA256=ee7cbf517a3edc1b53504a0ff6673dc70278f2ed83e83a26f61490cae0c291be
BANCO_A=hh_0123456789ab # nome inventado, no formato que o roteiro exige de uma Família que não é a principal
APP=/opt/finah          # as duas pastas fixas do script de volta
E=/var/lib/finah-deploy
PREFIXOS='^(OK|NÃO OK|HÁ NÃO OK|AVISO|PAROU|PRONTO|TUDO OK|Bloco |TROCA FEITA|SUBIU|Caso A|[0-9]+ OK|== |SAIDA |VOLTOU|A volta|ESTADO|Volta do dado|Use só|Os bancos)'
CENARIOS=(""
  "volta depois do passo 6 e depois do passo 9, sem o app ter aberto"
  "volta depois do passo 10: recusa sem confirmação; com ela, o dado novo fica em falhou_* fechado"
  "Família em trânsito entre as duas leituras"
  "falha na segunda leitura"
  "senha e segundo fator trocados depois do passo 10: a volta leva os novos e derruba as sessões"
  "acesso retirado depois do passo 10: a volta recusa"
  "religar pelo bloco 10 depois de uma recusa"
  "donos e privilégios dos bancos iguais aos de antes")
FEITO=()

die() {
  echo "ci-ensaio-volta: $*"
  exit 1
}

[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] ||
  die "só roda em runner descartável do GitHub Actions; nunca em servidor."
[ -z "$(docker ps -aq)" ] && [ -z "$(docker volume ls -q)" ] || die "a máquina já tem contêiner ou volume: recusado."
[ ! -e "$APP" ] && [ ! -e "$E" ] || die "$APP ou $E já existe: recusado."

REPO="$PWD"
echo "$VOLTA_SHA256  $REPO/scripts/volta-dois-bancos.sh" | sha256sum -c --strict --quiet - ||
  die "o script de volta não é o da soma travada"
RESUMO="${GITHUB_STEP_SUMMARY:-/dev/null}"
resumo() { echo "$*" | tee -a "$RESUMO"; }

ROOT="$(mktemp -d)"
COMPLETO=
# Qualquer saída antes do fim reprova, mesmo com código 0.
fim() {
  local rc=$? n
  [ -n "$COMPLETO" ] && return 0
  for n in 1 2 3 4 5 6 7 8; do
    [ -n "${FEITO[n]:-}" ] || resumo "- NÃO OK: cenário $n não concluído: ${CENARIOS[n]}"
  done
  [ "$rc" != 0 ] || exit 1
}
trap fim EXIT

sudo install -d -m 755 -o "$(id -u)" -g "$(id -g)" "$APP" "$E"
mkdir -p "$ROOT/saida" "$ROOT/shim" "$ROOT/shim-volta" "$ROOT/rclone"
git archive HEAD | tar -x -C "$APP"
echo "$VOLTA_SHA256  $APP/scripts/volta-dois-bancos.sh" | sha256sum -c --strict --quiet - ||
  die "a cópia em $APP não é a da soma travada"

# Blocos da troca: as janelas de horário não são ensaiadas.
cat >"$ROOT/shim/date" <<EOF
#!/bin/sh
[ "\$#" = 1 ] && [ "\$1" = +%H%M ] && { echo 1200; exit 0; }
exec $(command -v date) "\$@"
EOF
# Script de volta: registra os comandos do Docker e, se houver gancho, roda-o entre a 1ª e a 2ª leitura de trânsito
# (imediatamente antes do "compose run" do modo "volta", com os serviços já parados). O script não é alterado.
DOCKER="$(command -v docker)"
cat >"$ROOT/shim-volta/docker" <<EOF
#!/bin/sh
ult=
for a in "\$@"; do ult=\$a; done
echo "\$1 \$2" >>"$ROOT/chamadas"
if [ "\$1 \$2 \$ult" = "compose run volta" ] && [ -f "$ROOT/gancho" ]; then
  bash "$ROOT/gancho" </dev/null >&2 || exit 99
  mv "$ROOT/gancho" "$ROOT/gancho.rodou"
fi
exec $DOCKER "\$@"
EOF
chmod 755 "$ROOT/shim/date" "$ROOT/shim-volta/docker"

# quieto <o que é> <comando...>
# Em falha sai o código; as últimas linhas só nas construções de imagem, que não recebem senha.
quieto() {
  local what="$1" rc=0
  shift
  "$@" >"$ROOT/saida/quieto.log" 2>&1 </dev/null || rc=$?
  [ "$rc" = 0 ] && return 0
  case "$what" in imagem*) tail -n 30 "$ROOT/saida/quieto.log" | sed 's/^/AVISO   construção: /' ;; esac
  die "falhou: $what (código $rc)"
}

secret() { openssl rand -hex 24; }
PG_PASS="$(secret)"
APP_PASS="$(secret)"
PROV_PASS="$(secret)"
AUTH="$(secret)"
SENHA1="$(secret)"
SENHA2="$(secret)"
for s in "$PG_PASS" "$APP_PASS" "$PROV_PASS" "$AUTH" "$SENHA1" "$SENHA2"; do echo "::add-mask::$s"; done

resumo "## Ensaio da volta com dois bancos (dados inventados)"
resumo ""
resumo "- commit ensaiado: \`$(git rev-parse HEAD)\`"
resumo "- soma do script de volta: \`$VOLTA_SHA256\`"
resumo "- Docker Engine: $(docker version --format '{{.Server.Version}}'); Compose: $(docker compose version --short)"
resumo "- não cobre: dados, tempo nem configuração da produção; o caso B; as janelas de horário"

echo "ci-ensaio-volta: construindo as imagens"
# Imagens construídas fora de /opt, como no ensaio da troca.
FONTE="$ROOT/fonte"
mkdir "$FONTE"
git archive HEAD | tar -x -C "$FONTE"
quieto "imagem do app" docker build -t finah:local "$FONTE"
quieto "imagem da semente" docker build --target build -t finah-seed-ensaio:local "$FONTE"
quieto "imagem do backup" docker build -t finah-backup:local "$FONTE/docker/backup"
# Trava: sem execução nestes scripts o backup não sobe.
quieto "imagem do backup: script sem permissão de execução" docker run --rm --network none --entrypoint sh finah-backup:local -c \
  'cd /usr/local/bin && for f in entrypoint.sh backup.sh restore.sh ensaio.sh banco-novo.sh; do [ -x "$f" ] || { ls -l "$f"; exit 1; }; done'

install -m 600 /dev/null "$APP/.env"
cat >"$APP/.env" <<EOF
POSTGRES_USER=finah
POSTGRES_PASSWORD=$PG_PASS
POSTGRES_DB=finah
FINAH_APP_DB_PASSWORD=$APP_PASS
FINAH_PROVISIONER_DB_PASSWORD=$PROV_PASS
AUTH_SECRET=$AUTH
APP_PORT=3000
DB_PORT=16432
EOF
export COMPOSE_FILE=docker-compose.yml COMPOSE_PROFILES='' COMPOSE_PROJECT_NAME=finah-ci-volta
export RCLONE_REMOTE='' BACKUP_AGE_RECIPIENT='' RCLONE_CONFIG_DIR="$ROOT/rclone"
cd "$APP"

# O erro do psql pode citar a linha recusada: fica em arquivo, fora do log público.
sql() {
  docker compose exec -T db psql -U finah -d "$1" -X -q -tA -v ON_ERROR_STOP=1 -c "$2" </dev/null 2>"$ROOT/saida/sql.log" || {
    echo "ci-ensaio-volta: falhou uma consulta ao banco $1" >&2
    return 1
  }
}

no_ar() {
  local i
  for i in $(seq 1 120); do
    if docker compose ps -a --format '{{.Service}}|{{.State}}|{{.Health}}' |
      awk -F'|' '$1 ~ /^(app|db|worker|backup|provisioner)$/ && $2 == "running" && ($3 == "healthy" || $3 == "") { n++ } END { exit n != 5 }'; then
      return 0
    fi
    sleep 3
  done
  docker compose ps -a --format '{{.Service}}|{{.State}}|{{.Health}}' | sed 's/^/AVISO   serviço|estado|saúde: /' || true
  die "os serviços não ficaram saudáveis"
}

# app, worker, backup e provisioner: os 4 existem e estão parados.
parados() {
  docker compose ps -a --format '{{.Service}}|{{.State}}' |
    awk -F'|' '$1 ~ /^(app|worker|backup|provisioner)$/ { n++; if ($2 != "exited") x++ } END { exit !(n == 4 && !x) }'
}

semente() { docker run --rm --network "container:$(docker compose ps -q app)" "$@"; }

# Só quando o `up` falha: tempo, fim da saída do Compose, estado de cada contêiner e fim do registro do migrate.
# Cada linha sai com prefixo e sem as senhas geradas; `\r` e `##[` são quebrados para o runner não ler comando.
limpa() {
  tr '\r' '\n' | sed -E -e "s/($PG_PASS|$APP_PASS|$PROV_PASS|$AUTH|$SENHA1|$SENHA2)/***/g" \
    -e 's#(postgres(ql)?://[^:/@ ]*:)[^@ ]*@#\1***@#g' -e 's/##\[/## [/g' -e "s/^/AVISO   $1: /"
}

# subir <o que é>: um `up` só, sem repetir; em falha diagnostica e reprova.
subir() {
  local rc=0 t0=$SECONDS
  docker compose up -d --no-build >"$ROOT/saida/up.log" 2>&1 </dev/null || rc=$?
  [ "$rc" = 0 ] && return 0
  echo "AVISO   $1: falhou em $((SECONDS - t0)) s (código $rc)"
  tail -n 30 "$ROOT/saida/up.log" | limpa compose || true
  docker compose ps -a --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}' </dev/null 2>&1 |
    limpa 'serviço|estado|saúde|código' || true
  docker compose logs --no-color --no-log-prefix --tail=30 migrate </dev/null 2>&1 | limpa migrate || true
  die "falhou: $1 (código $rc)"
}

preparar_pilha() {
  local central="postgres://finah_provisioner:$PROV_PASS@db:5432/finah_central"
  subir "subir a pilha"
  no_ar
  quieto "semente: Família principal" semente \
    -e NODE_ENV=development \
    -e DATABASE_URL="postgres://finah_provisioner:$PROV_PASS@db:5432/finah" \
    -e CENTRAL_DATABASE_URL="$central" \
    finah-seed-ensaio:local node dist/seed.mjs household
  quieto "semente: dados da Família principal" semente \
    -e NODE_ENV=development \
    -e DATABASE_URL="postgres://finah_app:$APP_PASS@db:5432/finah" \
    -e CENTRAL_DATABASE_URL="postgres://finah_app:$APP_PASS@db:5432/finah_central" \
    -e SEED_SKIP_HOUSEHOLD=1 \
    -e SEED_USER1_NAME="Pessoa Um" -e SEED_USER1_EMAIL=um@example.com -e SEED_USER1_PASSWORD="$SENHA1" \
    -e SEED_USER2_NAME="Pessoa Dois" -e SEED_USER2_EMAIL=dois@example.com -e SEED_USER2_PASSWORD="$SENHA2" \
    -e SEED_OPENING_BALANCE=1.234,56 -e SEED_OPENING_BALANCE_DATE=2026-10-01 \
    finah-seed-ensaio:local node dist/seed.mjs
  mkdir -p "$PASTA/smoke"
  SMOKE_SUPER_URL="postgres://finah:$PG_PASS@db:5432/postgres" FINAH_APP_DB_PASSWORD="$APP_PASS" \
    FINAH_PROVISIONER_DB_PASSWORD="$PROV_PASS" AUTH_SECRET="$AUTH" \
    quieto "semente: segunda Família" semente -v "$PASTA/smoke:/smoke" -e NODE_ENV=test -e SMOKE_DIR=/smoke \
    -e SMOKE_SUPER_URL -e FINAH_APP_DB_PASSWORD -e FINAH_PROVISIONER_DB_PASSWORD -e AUTH_SECRET \
    finah-seed-ensaio:local node dist/semear-duas.mjs familia A
  quieto "parar os serviços" docker compose stop app worker provisioner backup
  sql postgres "alter database hh_smoke_a rename to $BANCO_A" >/dev/null
  [ "$(sql finah_central "update public.households set db_name = '$BANCO_A' where db_name = 'hh_smoke_a' returning 1")" = 1 ] ||
    die "não renomeei a segunda Família no central"
  subir "subir de novo"
  no_ar
}

mostrar() { grep -E "$PREFIXOS" "$1" || true; }

# bloco <n> <texto que só aparece quando o bloco da troca deu certo>
bloco() {
  local n="$1" marca="$2" rc=0
  SAIDA="$ROOT/saida/$PILHA-bloco$n.log"
  PATH="$ROOT/shim:$PATH" bash scripts/troca-dois-bancos.sh "$n" >"$SAIDA" 2>&1 </dev/null || rc=$?
  echo "::group::pilha $PILHA (caso $CASO), bloco $n"
  mostrar "$SAIDA"
  echo "::endgroup::"
  if [ "$rc" != 0 ] || grep -Eq '^(NÃO OK|HÁ NÃO OK|PAROU)|: NÃO OK' "$SAIDA" || ! grep -qF -- "$marca" "$SAIDA"; then
    mostrar "$SAIDA"
    die "caso $CASO, bloco $n: NÃO OK (saída $rc)"
  fi
}

donos() {
  sql postgres "select d.datname || '|' || pg_get_userbyid(d.datdba) || '|' || coalesce(pg_get_userbyid(nullif(a.grantee, 0)), 'PUBLIC') || '|' || a.privilege_type || '|' || a.is_grantable
    from pg_database d cross join lateral aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
    where d.datname in ('finah_central', 'finah', '$BANCO_A') order by 1"
}
# oid junto do nome: renomear e desfazer também aparece.
bancos() { sql postgres "select oid || '|' || datname from pg_database where not datistemplate order by datname"; }
marcados() { sql "$1" "select count(*) from public.$2 where name like '%(depois da cópia)'"; }

# montar <pilha> <caso> <carimbo> <último bloco: 6, 9 ou 10> <ação do central> <ação da principal> <ação da segunda>
montar() {
  export CASO="$2" CARIMBO="$3"
  local ultimo="$4" id_p id_a db
  PILHA="$1" A_CENTRAL="$5" A_PRINCIPAL="$6" A_SEGUNDA="$7" PASTA="$ROOT/pilha$1"
  quieto "desmontar a pilha anterior" docker compose down -v --remove-orphans
  find "$E" -mindepth 1 -delete
  export BACKUP_DIR="$PASTA/backups" APP_DIR="$APP" DEPLOY_STATE_DIR="$E" DIAG_DIR="$PASTA/diag"
  mkdir -p "$BACKUP_DIR" "$DIAG_DIR"
  unset MARCA RODADA FIM1B ESPERADAS SIM_CIBER SIM_CIBER_DIA
  echo "ci-ensaio-volta: pilha $PILHA (caso $CASO, até o bloco $ultimo)"
  preparar_pilha

  FIM1B="$(TZ=America/Sao_Paulo date +%Y%m%d-%H%M%S)"
  sleep 2
  quieto "cópia de partida" docker compose exec -T backup backup.sh
  RODADA="$(docker compose exec -T backup ls /backups/central/daily </dev/null |
    sed -n 's/^finah_central-\([0-9-]*\)\.dump$/\1/p' | sort | tail -n 1)"
  [ -n "$RODADA" ] || die "a cópia de partida não apareceu"
  sql finah_central "update public.accounts set name = name || ' (depois da cópia)'
    where id = (select id from public.accounts order by email limit 1)" >/dev/null
  for db in finah "$BANCO_A"; do
    sql "$db" "update public.users set name = name || ' (depois da cópia)'
      where id = (select id from public.users order by id limit 1)" >/dev/null
  done

  id_p="$(sql finah_central "select id from public.households where db_name = 'finah'")"
  id_a="$(sql finah_central "select id from public.households where db_name = '$BANCO_A'")"
  LINHAS="$(
    linha central - finah_central central "$A_CENTRAL"
    linha familia "$id_p" finah principal "$A_PRINCIPAL"
    linha familia "$id_a" "$BANCO_A" "${BANCO_A#hh_}" "$A_SEGUNDA"
  )"
  IMG_ID="$(docker image inspect --format '{{.Id}}' finah:local)"
  MIG_CENTRAL="$(jq '.entries | length' drizzle-central/meta/_journal.json)"
  MIG_FAMILIA="$(jq '.entries | length' drizzle/meta/_journal.json)"
  CONFIRMO=finah
  PROCEDENCIA_LOCAL=sim
  export LINHAS IMG_ID MIG_CENTRAL MIG_FAMILIA CONFIRMO PROCEDENCIA_LOCAL RODADA
  if [ "$CASO" != A ]; then
    SIM_CIBER_DIA="$(TZ=America/Sao_Paulo date +%F)"
    ESPERADAS=accounts:muda:1
    export FIM1B SIM_CIBER_DIA ESPERADAS
  fi

  no_ar
  bloco 0 "TUDO OK para a leitura"
  bloco 1 "Bloco 1: OK"
  bloco 2 "Bloco 2: OK"
  bloco 3 "Bloco 3: OK"
  bloco 4 "Bloco 4: OK"
  if [ "$CASO" = A ]; then
    MARCA="$(sed -n 's/^MARCA=\([0-9a-f]\{16\}\)$/\1/p' "$SAIDA" | tail -n 1)"
    [ -n "$MARCA" ] || die "o bloco 4 não imprimiu a MARCA"
    export MARCA
  fi
  no_ar
  bloco 5 "PRONTO  cópias da ordem"
  DONOS_ANTES="$(donos)"
  [ -n "$DONOS_ANTES" ] || die "não li os donos dos bancos antes da troca"
  bloco 6 "TROCA FEITA"
  [ "$ultimo" != 6 ] || return 0
  bloco 7 "Bloco 7: OK"
  bloco 8 "Bloco 8: OK"
  if [ "$CASO" = A ]; then
    bloco 9 "Caso A: o central não troca"
  else
    bloco 9 "Bloco 9: OK"
  fi
  [ "$ultimo" != 9 ] || return 0
  bloco 10 "SUBIU."
}

# linha <tipo> <id> <banco> <sufixo> <troca|fica>
linha() {
  if [ "$5" = troca ]; then
    echo "$1|$2|$3|restaurado_${CARIMBO}_$4|guardado_${CARIMBO}_$4|troca"
  else
    echo "$1|$2|$3|-|-|fica"
  fi
}

# volta <rótulo>: roda o script de volta como o operador roda; saída em $SAIDA, código em $RC.
volta() {
  SAIDA="$ROOT/saida/$PILHA-volta-$1.log"
  : >"$ROOT/chamadas"
  rm -f "$ROOT/gancho.rodou"
  RC=0
  PATH="$ROOT/shim-volta:$PATH" bash scripts/volta-dois-bancos.sh >"$SAIDA" 2>&1 </dev/null || RC=$?
  echo "::group::pilha $PILHA (caso $CASO), volta: $1"
  mostrar "$SAIDA"
  echo "::endgroup::"
}
tem() { grep -qF -- "$1" "$SAIDA" || die "a saída da volta não tem \"$1\""; }

# recusa <rótulo> <texto do motivo> <10|11>: a volta recusa, nada é renomeado, tudo fica parado, nada é mandado subir.
recusa() {
  local antes
  antes="$(bancos)"
  volta "$1"
  [ "$RC" = 1 ] || die "$1: esperava recusa (saída 1), veio $RC"
  tem "$2"
  tem "SAIDA $3"
  tem "A volta NÃO aconteceu"
  [ "$(bancos)" = "$antes" ] || die "$1: algum banco foi renomeado"
  parados || die "$1: app, worker, backup e provisioner não ficaram parados"
  ! grep -q '^compose up' "$ROOT/chamadas" || die "$1: a volta mandou subir serviço"
  echo "OK      recusa ($1): nada renomeado, tudo parado, nenhum serviço mandado subir"
}

# feita <rótulo>: a volta acontece; os bancos de antes voltam, os trocados ficam em falhou_* fechados.
feita() {
  local par db tab acao suf falhou
  volta "$1"
  [ "$RC" = 0 ] || die "$1: a volta saiu com $RC"
  tem "SAIDA 0"
  tem "fila e versões devolvidas conferidas"
  for par in "finah_central accounts $A_CENTRAL central" "finah users $A_PRINCIPAL principal" \
    "$BANCO_A users $A_SEGUNDA ${BANCO_A#hh_}"; do
    read -r db tab acao suf <<<"$par"
    falhou="falhou_${CARIMBO}_$suf"
    [ "$(marcados "$db" "$tab")" = 1 ] || die "$1: $db não está com o dado de antes da troca"
    if [ "$acao" = troca ]; then
      [ "$(sql postgres "select count(*) from pg_database d where d.datname = '$falhou' and not exists (select 1 from aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where a.grantee <> d.datdba)")" = 1 ] ||
        die "$1: $falhou não existe ou não está fechado"
    else
      [ "$(sql postgres "select count(*) from pg_database where datname = '$falhou'")" = 0 ] || die "$1: $falhou não deveria existir"
    fi
  done
  [ "$(donos)" = "$DONOS_ANTES" ] || die "$1: donos ou privilégios diferentes dos de antes da troca"
  echo "OK      volta ($1): dados, falhou_* fechados, donos e privilégios conferidos"
}

gancho() {
  cat >"$ROOT/gancho" <<EOF
$DOCKER compose exec -T db psql -U finah -d finah_central -X -q -v ON_ERROR_STOP=1 -c "$1" </dev/null 2>"$ROOT/saida/sql.log"
EOF
}

transito() { # transito <rótulo>
  gancho "insert into public.households default values"
  recusa "$1" "há 1 Família(s) em trânsito" 11
  [ -f "$ROOT/gancho.rodou" ] || die "$1: a Família em trânsito não foi criada entre as leituras"
  tem "nenhuma Família em trânsito" # a 1ª leitura passou
  sql finah_central "delete from public.households where status = 'provisioning'" >/dev/null
}

cenario() { echo "== cenário $1: ${CENARIOS[$1]}"; }
concluido() {
  FEITO[$1]=1
  resumo "- OK: cenário $1: ${CENARIOS[$1]}"
}

resumo ""

# ---- pilha 1: caso A, até o passo 6 ----
montar 1 A 20000101_0001 6 fica fica troca
cenario 3
transito "trânsito, serviços parados"
cenario 4
gancho "alter table public.households rename to households_ensaio"
recusa "falha na segunda leitura" "não consegui contar as Famílias em trânsito" 11
[ -f "$ROOT/gancho.rodou" ] || die "a falha de leitura não foi provocada"
tem "nenhuma Família em trânsito"
sql finah_central "alter table public.households_ensaio rename to households" >/dev/null
concluido 4
cenario 1
feita "depois do passo 6"
tem "NUNCA=sim provado"

# ---- pilha 2: caso C, até o passo 9 ----
montar 2 C 20000101_0002 9 troca troca troca
cenario 1
feita "depois do passo 9"
tem "NUNCA=sim provado"
concluido 1

# ---- pilha 3: caso C, até o passo 10 ----
montar 3 C 20000101_0003 10 troca troca troca
# Dado novo, gravado depois do passo 10: tem de ficar em falhou_*.
sql finah_central "insert into public.account_audit (account_id, action)
  select id, 'ensaio_pos_troca' from public.accounts order by email limit 1" >/dev/null
for db in finah "$BANCO_A"; do
  sql "$db" "insert into public.audit_log (entity, entity_id, action) values ('ensaio_pos_troca', gen_random_uuid(), 'CREATE')" >/dev/null
done

cenario 3
no_ar
transito "trânsito, serviços no ar"
concluido 3

cenario 6
sql finah_central "update public.memberships set left_at = now()
  where account_id = (select id from public.accounts where email = 'dois@example.com')" >/dev/null
export CONFIRMA_PERDA_POS_TROCA=sim
recusa "acesso retirado" "RETIRADA OU REDUÇÃO DE ACESSO depois da linha de base em memberships" 10
unset CONFIRMA_PERDA_POS_TROCA
concluido 6
sql finah_central "update public.memberships set left_at = null
  where account_id = (select id from public.accounts where email = 'dois@example.com')" >/dev/null

cenario 7
antes="$(bancos)"
bloco 10 "SUBIU."
[ "$(bancos)" = "$antes" ] || die "o bloco 10 mudou os bancos"
no_ar
concluido 7

cenario 2
recusa "sem confirmação" "CONFIRMA_PERDA_POS_TROCA=sim" 10

cenario 5
# Valores inventados; não servem para entrar.
credenciais() { sql finah_central "select password_hash || '|' || coalesce(totp_secret, '-') || '|' || recovery_code_hashes::text from public.accounts where email = '$1'"; }
sql finah_central "update public.accounts set password_hash = 'senha-nova-do-ensaio', totp_secret = 'fator-novo-do-ensaio',
  totp_enabled_at = now(), recovery_code_hashes = array['reserva-nova-do-ensaio'] where email = 'um@example.com'" >/dev/null
UM="$(credenciais um@example.com)"
DOIS="$(credenciais dois@example.com)"
SESSAO="$(sql finah_central "select max(session_version) from public.accounts")"
export CONFIRMA_PERDA_POS_TROCA=sim
feita "com confirmação"
unset CONFIRMA_PERDA_POS_TROCA
tem "contas(senha=1, totp=1, pend=0, rec=1)"
[ "$(credenciais um@example.com)" = "$UM" ] || die "a volta não levou a senha e o segundo fator novos"
[ "$(credenciais dois@example.com)" = "$DOIS" ] || die "a volta mudou a conta que não tinha mudado"
[ "$(sql finah_central "select count(*) from public.accounts where session_version <= $SESSAO")" = 0 ] ||
  die "ficou sessão anterior válida"
concluido 5

[ "$(sql finah_central "select count(*) from public.account_audit where action = 'ensaio_pos_troca'")" = 0 ] ||
  die "o dado novo do central continuou em uso"
[ "$(sql "falhou_${CARIMBO}_central" "select count(*) from public.account_audit where action = 'ensaio_pos_troca'")" = 1 ] ||
  die "o dado novo do central não está no falhou_*"
for par in "finah principal" "$BANCO_A ${BANCO_A#hh_}"; do
  read -r db suf <<<"$par"
  [ "$(sql "$db" "select count(*) from public.audit_log where entity = 'ensaio_pos_troca'")" = 0 ] ||
    die "o dado novo de $suf continuou em uso"
  [ "$(sql "falhou_${CARIMBO}_$suf" "select count(*) from public.audit_log where entity = 'ensaio_pos_troca'")" = 1 ] ||
    die "o dado novo de $suf não está no falhou_*"
done
concluido 2
concluido 8 # conferido em cada volta que aconteceu (função feita)

quieto "desmontar a pilha" docker compose down -v --remove-orphans
for n in 1 2 3 4 5 6 7 8; do
  [ -n "${FEITO[n]:-}" ] || die "cenário $n não rodou: ${CENARIOS[n]}"
done
COMPLETO=sim
resumo ""
resumo "**Ensaio completo: 8 de 8 cenários OK.**"
