#!/usr/bin/env bash
# Só para a CI (EDU-217): ensaia scripts/troca-dois-bancos.sh, blocos 0 a 11, nos casos A, B e C, em Docker real com
# dados inventados. O arquivo ensaiado é o do repositório, byte a byte (ROTEIRO_SHA256). Ordem, carimbos, Famílias e
# senhas são de exemplo, gerados aqui. A saída é pública: OK/NÃO OK, tempos, contagens e nomes fictícios. Nada é guardado
# como artefato. Os tempos são do runner, não de um servidor.
set -euo pipefail

# Mudou o roteiro? O ensaio anterior não vale: atualize a soma no mesmo PR, com nova revisão.
ROTEIRO_SHA256=b935f9fec05768f8a814599da8aa0a370363d92eb4987ff8362f932819e7dd9e
BANCO_A=hh_0123456789ab # nome inventado, no formato que o roteiro exige de uma Família que não é a principal
VOLUME=20000            # linhas inventadas em audit_log, por banco de Família
LIMITE_FALHA=900        # segundos com o app fora do ar
LIMITE_AVISO=300

die() {
  echo "ci-ensaio-troca: $*"
  exit 1
}

[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] ||
  die "só roda em runner descartável do GitHub Actions; nunca em servidor."
[ -z "$(docker ps -aq)" ] && [ -z "$(docker volume ls -q)" ] || die "a máquina já tem contêiner ou volume: recusado."

REPO="$PWD"
ROTEIRO="$REPO/scripts/troca-dois-bancos.sh"
echo "$ROTEIRO_SHA256  $ROTEIRO" | sha256sum -c --strict --quiet - || die "o roteiro não é o da soma travada"
SHA="$(git rev-parse HEAD)"
ARVORE="$(git rev-parse 'HEAD^{tree}')"
RESUMO="${GITHUB_STEP_SUMMARY:-/dev/null}"
resumo() { echo "$*" | tee -a "$RESUMO"; }

ROOT="$(mktemp -d)"
APP="$ROOT/app"
POLLER=
trap '[ -z "$POLLER" ] || kill "$POLLER" 2>/dev/null || true' EXIT
mkdir -p "$APP" "$ROOT/saida" "$ROOT/shim" "$ROOT/rclone"
git archive HEAD | tar -x -C "$APP"

# Única troca no ambiente do roteiro: as janelas de horário (00h05 e 03h) não são ensaiadas.
cat >"$ROOT/shim/date" <<EOF
#!/bin/sh
[ "\$#" = 1 ] && [ "\$1" = +%H%M ] && { echo 1200; exit 0; }
exec $(command -v date) "\$@"
EOF
chmod 755 "$ROOT/shim/date"

# quieto <o que é> <comando...>: a saída só aparece se falhar (tudo aqui é inventado).
quieto() {
  local what="$1"
  shift
  "$@" >"$ROOT/saida/quieto.log" 2>&1 </dev/null || {
    tail -n 30 "$ROOT/saida/quieto.log"
    die "falhou: $what"
  }
}

secret() { openssl rand -hex 24; }
PG_PASS="$(secret)"
APP_PASS="$(secret)"
PROV_PASS="$(secret)"
AUTH="$(secret)"
SENHA1="$(secret)"
SENHA2="$(secret)"
for s in "$PG_PASS" "$APP_PASS" "$PROV_PASS" "$AUTH" "$SENHA1" "$SENHA2"; do echo "::add-mask::$s"; done

resumo "## Ensaio dos blocos 0 a 11 (dados inventados)"
resumo ""
resumo "- commit ensaiado: \`$SHA\`"
resumo "- árvore: \`$ARVORE\`"
resumo "- soma do roteiro: \`$ROTEIRO_SHA256\`"
resumo "- Docker Engine: $(docker version --format '{{.Server.Version}}'); Compose: $(docker compose version --short)"
resumo "- volume declarado: $VOLUME linhas inventadas em audit_log em cada um dos 2 bancos de Família; o central não recebe volume"
resumo "- diferenças em relação ao uso real:"
resumo "  1. runner descartável no lugar do servidor; as três pastas do roteiro são temporárias"
resumo "  2. projeto Compose \`finah-ci-troca\`, .env e senhas gerados na hora, sem cópia externa"
resumo "  3. \`date +%H%M\` responde 1200: as janelas de horário não são ensaiadas"
resumo "  4. ordem escrita inventada (caso, carimbo, linhas, diferenças esperadas, datas)"
resumo "  5. espera automática pelos serviços saudáveis antes dos blocos 0, 5 e 11"
resumo "  6. depois da cópia, o ensaio grava uma marca nos bancos para provar qual dado ficou no ar"
resumo "  7. o tempo fora do ar não inclui pausa humana entre os blocos"
resumo "- reprova: bloco com NÃO OK, dado no banco errado, volume perdido ou app fora do ar por mais de $LIMITE_FALHA s"
resumo "- só informa: segundos por bloco, tamanho dos bancos e aviso acima de $LIMITE_AVISO s fora do ar"

echo "ci-ensaio-troca: construindo as imagens"
quieto "imagem do app" docker build -t finah:local "$APP"
quieto "imagem da semente" docker build --target build -t finah-seed-ensaio:local "$APP"
quieto "imagem do backup" docker build -t finah-backup:local "$APP/docker/backup"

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
export COMPOSE_FILE=docker-compose.yml COMPOSE_PROFILES='' COMPOSE_PROJECT_NAME=finah-ci-troca
export RCLONE_REMOTE='' BACKUP_AGE_RECIPIENT='' RCLONE_CONFIG_DIR="$ROOT/rclone"

# sql <banco> <comando>: como superusuário, por dentro do contêiner do Postgres.
sql() { docker compose exec -T db psql -U finah -d "$1" -X -q -tA -v ON_ERROR_STOP=1 -c "$2" </dev/null; }

# Espera app, db, worker, backup e provisioner saudáveis.
no_ar() {
  local i
  for i in $(seq 1 120); do
    if docker compose ps -a --format '{{.Service}}|{{.State}}|{{.Health}}' |
      awk -F'|' '$1 ~ /^(app|db|worker|backup|provisioner)$/ && $2 == "running" && ($3 == "healthy" || $3 == "") { n++ } END { exit n != 5 }'; then
      return 0
    fi
    sleep 3
  done
  docker compose ps -a
  die "os serviços não ficaram saudáveis"
}

# semente <comando node...>: imagem de build na rede do app (a semente não vai na imagem de produção).
semente() {
  docker run --rm --network "container:$(docker compose ps -q app)" "$@"
}

preparar_pilha() {
  local central="postgres://finah_provisioner:$PROV_PASS@db:5432/finah_central"
  quieto "subir a pilha" docker compose up -d --no-build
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
  mkdir -p "$ROOT/$CASO/smoke"
  SMOKE_SUPER_URL="postgres://finah:$PG_PASS@db:5432/postgres" FINAH_APP_DB_PASSWORD="$APP_PASS" \
    FINAH_PROVISIONER_DB_PASSWORD="$PROV_PASS" AUTH_SECRET="$AUTH" \
    quieto "semente: segunda Família" semente -v "$ROOT/$CASO/smoke:/smoke" -e NODE_ENV=test -e SMOKE_DIR=/smoke \
    -e SMOKE_SUPER_URL -e FINAH_APP_DB_PASSWORD -e FINAH_PROVISIONER_DB_PASSWORD -e AUTH_SECRET \
    finah-seed-ensaio:local node dist/semear-duas.mjs familia A
  # A segunda Família recebe um nome de banco no formato de produção, com os serviços de dados parados.
  quieto "parar os serviços" docker compose stop app worker provisioner backup
  sql postgres "alter database hh_smoke_a rename to $BANCO_A" >/dev/null
  [ "$(sql finah_central "update public.households set db_name = '$BANCO_A' where db_name = 'hh_smoke_a' returning 1")" = 1 ] ||
    die "não renomeei a segunda Família no central"
  quieto "subir de novo" docker compose up -d --no-build
  no_ar
  local db
  for db in finah "$BANCO_A"; do
    sql "$db" "insert into public.audit_log (entity, entity_id, action, after)
      select 'ensaio_volume', gen_random_uuid(), 'CREATE', jsonb_build_object('texto', repeat('dado fictício ', 40))
      from generate_series(1, $VOLUME)" >/dev/null
    resumo "  - caso $CASO, banco $db: $(sql "$db" 'select pg_size_pretty(pg_database_size(current_database()))')"
  done
}

# bloco <n> <texto que só aparece quando o bloco deu certo>. As funções 1 a 11 saem com 0 mesmo quando reprovam:
# valem o código, a falta de NÃO OK e a presença da marca.
bloco() {
  local n="$1" marca="$2" t0 rc=0
  SAIDA="$ROOT/saida/$CASO-bloco$n.log"
  t0="$(date +%s)"
  PATH="$ROOT/shim:$PATH" bash "$ROTEIRO" "$n" >"$SAIDA" 2>&1 </dev/null || rc=$?
  echo "::group::caso $CASO, bloco $n"
  grep -E '^(OK|NÃO OK|HÁ NÃO OK|AVISO|PAROU|PRONTO|TUDO OK|Bloco |TROCA FEITA|SUBIU|Caso A|[0-9]+ OK|== )' "$SAIDA" || true
  echo "::endgroup::"
  if [ "$rc" != 0 ] || grep -Eq '^(NÃO OK|HÁ NÃO OK|PAROU)|: NÃO OK' "$SAIDA" || ! grep -qF -- "$marca" "$SAIDA"; then
    tail -n 40 "$SAIDA"
    # Blocos 5, 8 e 11 guardam a saída bruta só no diagnóstico local, que some com o runner.
    tail -n 40 "$DIAG_DIR/finah-volta-diag/$CARIMBO/"*.log 2>/dev/null || true
    resumo "| $CASO | $n | NÃO OK | $(($(date +%s) - t0)) |"
    die "caso $CASO, bloco $n: NÃO OK (saída $rc)"
  fi
  resumo "| $CASO | $n | OK | $(($(date +%s) - t0)) |"
}

marcados() { sql "$1" "select count(*) from public.$2 where name like '%(depois da cópia)'"; }

# conferir <banco em uso> <tabela> <troca|fica> <sufixo>: conferência exigida, por fora do roteiro.
conferir() {
  local db="$1" tab="$2" acao="$3" guardado="guardado_${CARIMBO}_$4"
  if [ "$acao" = troca ]; then
    [ "$(marcados "$db" "$tab")" = 0 ] || die "caso $CASO: $db deveria estar com o dado da cópia"
    sql postgres "alter database \"$guardado\" allow_connections true" >/dev/null || die "caso $CASO: falta $guardado"
    [ "$(marcados "$guardado" "$tab")" = 1 ] || die "caso $CASO: $guardado perdeu o dado que estava no ar"
  else
    [ "$(marcados "$db" "$tab")" = 1 ] || die "caso $CASO: $db não deveria ter mudado"
    [ "$(sql postgres "select count(*) from pg_database where datname = '$guardado'")" = 0 ] ||
      die "caso $CASO: $guardado não deveria existir"
  fi
}

# linha <tipo> <id> <banco> <sufixo> <troca|fica>: uma linha de LINHAS.
linha() {
  if [ "$5" = troca ]; then
    echo "$1|$2|$3|restaurado_${CARIMBO}_$4|guardado_${CARIMBO}_$4|troca"
  else
    echo "$1|$2|$3|-|-|fica"
  fi
}

# rodar_caso <A|B|C> <carimbo> <ação do central> <ação da principal> <ação da segunda>
rodar_caso() {
  export CASO="$1" CARIMBO="$2"
  local a_central="$3" a_principal="$4" a_segunda="$5" id_p id_a t_parou t_voltou fora db
  export BACKUP_DIR="$ROOT/$CASO/backups"
  export APP_DIR="$APP" DEPLOY_STATE_DIR="$ROOT/$CASO/estado" DIAG_DIR="$ROOT/$CASO/diag"
  mkdir -p "$BACKUP_DIR" "$DEPLOY_STATE_DIR" "$DIAG_DIR"
  unset MARCA RODADA FIM1B ESPERADAS SIM_CIBER SIM_CIBER_DIA
  cd "$APP"
  echo "ci-ensaio-troca: caso $CASO"
  preparar_pilha

  # Cópia de partida, com o carimbo anterior exigido em B e C; depois dela entra a marca.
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
    linha central - finah_central central "$a_central"
    linha familia "$id_p" finah principal "$a_principal"
    linha familia "$id_a" "$BANCO_A" "${BANCO_A#hh_}" "$a_segunda"
  )"
  IMG_ID="$(docker image inspect --format '{{.Id}}' finah:local)"
  MIG_CENTRAL="$(jq '.entries | length' "$APP/drizzle-central/meta/_journal.json")"
  MIG_FAMILIA="$(jq '.entries | length' "$APP/drizzle/meta/_journal.json")"
  CONFIRMO=finah
  PROCEDENCIA_LOCAL=sim
  export LINHAS IMG_ID MIG_CENTRAL MIG_FAMILIA CONFIRMO PROCEDENCIA_LOCAL RODADA
  if [ "$CASO" != A ]; then
    SIM_CIBER_DIA="$(TZ=America/Sao_Paulo date +%F)"
    ESPERADAS=accounts:muda:1
    export FIM1B SIM_CIBER_DIA ESPERADAS
  fi
  echo "ordem (exemplo): CASO=$CASO CARIMBO=$CARIMBO RODADA=$RODADA ESPERADAS=${ESPERADAS:-nenhuma}"
  echo "$LINHAS" | sed 's/^/  linha (exemplo): /'

  resumo ""
  resumo "| caso | bloco | resultado | segundos |"
  resumo "| --- | --- | --- | --- |"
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

  t_parou="$(date +%s)"
  bloco 6 "TROCA FEITA"
  bloco 7 "Bloco 7: OK"
  bloco 8 "Bloco 8: OK"
  if [ "$CASO" = A ]; then
    bloco 9 "Caso A: o central não troca"
  else
    bloco 9 "Bloco 9: OK"
  fi
  rm -f "$ROOT/$CASO/voltou"
  (
    for _ in $(seq 1 1200); do
      if curl -fsS -o /dev/null --max-time 5 http://127.0.0.1:3000/api/health 2>/dev/null; then
        date +%s >"$ROOT/$CASO/voltou"
        break
      fi
      sleep 1
    done
  ) &
  POLLER=$!
  bloco 10 "SUBIU."
  wait "$POLLER"
  POLLER=
  t_voltou="$(cat "$ROOT/$CASO/voltou")" || die "caso $CASO: a saúde do app não voltou"
  fora=$((t_voltou - t_parou))
  resumo ""
  resumo "Caso $CASO: app fora do ar por no máximo $fora s (do começo do bloco 6 à saúde verde no bloco 10, no runner)."
  [ "$fora" -le "$LIMITE_FALHA" ] || die "caso $CASO: app fora do ar por $fora s (limite $LIMITE_FALHA s)"
  [ "$fora" -le "$LIMITE_AVISO" ] || echo "::warning::caso $CASO: app fora do ar por $fora s"
  resumo ""
  resumo "| caso | bloco | resultado | segundos |"
  resumo "| --- | --- | --- | --- |"
  no_ar
  bloco 11 "Bloco 11: OK"

  conferir finah_central accounts "$a_central" central
  conferir finah users "$a_principal" principal
  conferir "$BANCO_A" users "$a_segunda" "${BANCO_A#hh_}"
  for db in finah "$BANCO_A"; do
    [ "$(sql "$db" "select count(*) from public.audit_log where entity = 'ensaio_volume'")" = "$VOLUME" ] ||
      die "caso $CASO: $db perdeu linhas do volume"
  done
  resumo ""
  resumo "Caso $CASO: OK. Troca e dados conferidos (marca depois da cópia e volume por banco)."
  quieto "desmontar a pilha" docker compose down -v --remove-orphans
  cd "$REPO"
}

rodar_caso A 20000101_0001 fica fica troca
rodar_caso B 20000101_0002 troca fica fica
rodar_caso C 20000101_0003 troca troca troca
resumo ""
resumo "**Ensaio completo: casos A, B e C OK.**"
