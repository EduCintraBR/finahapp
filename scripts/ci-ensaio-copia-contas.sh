#!/usr/bin/env bash
# ensaio descartável da cópia das contas, dados inventados
# Docker real, só num runner do GitHub. A saída é pública: só pass, FALHA, contagens e tempos.
set -euo pipefail

BASE_SHA=15cae2fd2953232cb2e88f5346dcc7cdd538e532 # commit testado: único lugar a trocar

die() {
  echo "ensaio: FALHA: $*"
  exit 1
}

# ── travas: tudo aqui vem antes do primeiro comando docker ──
[ "${GITHUB_ACTIONS:-}" = true ] || die "só roda no GitHub Actions"
[ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || die "só roda em runner do GitHub"
for d in /opt/finah /opt/finah-dev /var/lib/finah-deploy; do
  [ ! -e "$d" ] || die "máquina com instalação do Finah"
done
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-finah-ensaio-contas}"
case "$COMPOSE_PROJECT_NAME" in *ensaio*) ;; *) die "nome de projeto sem \"ensaio\"" ;; esac
export COMPOSE_FILE=docker-compose.yml
unset FINAH_IMAGE RCLONE_REMOTE BACKUP_DIR RCLONE_CONFIG_DIR
cd "$(dirname "$0")/.."
novos=$'.github/workflows/ensaio-copia-contas.yml\nscripts/ci-ensaio-copia-contas.sh'
mudou="$(git diff --no-renames --name-only "$BASE_SHA" HEAD 2>/dev/null)" || die "commit base ausente"
[ "$mudou" = "$novos" ] || die "o código difere do commit base além dos 2 arquivos do ensaio"
[ ! -e .env ] || die ".env já existe"

filtro="label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
conteineres="$(docker ps -aq --filter "$filtro" 2>/dev/null)" || die "docker indisponível"
volumes="$(docker volume ls -q --filter "$filtro" 2>/dev/null)" || die "docker indisponível"
[ -z "$conteineres$volumes" ] || die "o projeto do ensaio já existe"

# ── dados inventados e limpeza ──
secret() { openssl rand -hex 24; }
app_db="$(secret)"
tmp="$(mktemp -d)"
install -m 600 /dev/null .env
cat >.env <<EOF
POSTGRES_USER=finah
POSTGRES_PASSWORD=$(secret)
POSTGRES_DB=finah
FINAH_APP_DB_PASSWORD=$app_db
FINAH_PROVISIONER_DB_PASSWORD=$(secret)
AUTH_SECRET=$(secret)
DB_PORT=16432
RCLONE_REMOTE=
EOF

atual=preparo
limpar() {
  local rc=$?
  trap - EXIT
  [ "$rc" = 0 ] || echo "ensaio: FALHA: $atual"
  # só o projeto do ensaio
  if docker compose down -v --remove-orphans >/dev/null 2>&1; then
    echo "ensaio: limpeza: pass"
  else
    echo "ensaio: limpeza: FALHA"
    rc=1
  fi
  rm -rf "$tmp" .env
  exit "$rc"
}
trap limpar EXIT

# A saída dos comandos fica em arquivo, nunca no log.
quieto() { "$@" >"$tmp/log" 2>&1 </dev/null; }

titular=um@example.com
quieto docker compose build migrate backup || die "construção das imagens"
quieto docker build --target build -t "$COMPOSE_PROJECT_NAME-seed" . || die "construção da imagem do seed"
quieto docker compose up -d --wait db || die "banco"
quieto docker compose run --rm migrate || die "migrações"
quieto docker run --rm --network "${COMPOSE_PROJECT_NAME}_default" \
  -e NODE_ENV=development -e DATABASE_URL="postgres://finah_app:$app_db@db:5432/finah" \
  -e SEED_USER1_NAME="Pessoa Um" -e SEED_USER1_EMAIL="$titular" -e SEED_USER1_PASSWORD="$(secret)" \
  -e SEED_USER2_NAME="Pessoa Dois" -e SEED_USER2_EMAIL=dois@example.com -e SEED_USER2_PASSWORD="$(secret)" \
  -e SEED_OPENING_BALANCE=0,00 -e SEED_OPENING_BALANCE_DATE=2026-01-01 \
  "$COMPOSE_PROJECT_NAME-seed" node dist/seed.mjs || die "dados inventados"
quieto docker compose up -d backup || die "serviço de cópia"
echo "ensaio: preparo: pass (${SECONDS}s)"

sql() { # sql <banco>, comando pela entrada
  docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -qtA -U "$POSTGRES_USER" -d "$1"' sh "$1" 2>"$tmp/log"
}
contagens() { # contas|vínculos|famílias|convites
  sql finah_central <<<'SELECT (SELECT count(*) FROM accounts), (SELECT count(*) FROM memberships), (SELECT count(*) FROM households), (SELECT count(*) FROM invites)'
}
conferir() { # conferir <IGUAL|DIFERENTE> <código esperado>
  local rc=0
  quieto docker compose --profile backfill run --rm backfill --conferir --titular "$titular" || rc=$?
  [ "$rc" = "$2" ] || die "conferência saiu com código $rc"
  grep -qF "[backfill] $1 (users: 2, accounts: 2, memberships: 2)" "$tmp/log" || die "conferência sem $1"
}
copiar_e_conferir() {
  local versao gravada
  quieto docker compose --profile backfill run --rm backfill --titular "$titular" || die "cópia das contas"
  conferir IGUAL 0
  quieto docker compose run --rm --no-deps migrate || die "migrate depois da cópia"
  versao="$(docker compose run --rm --no-deps -T migrate node -p "require('./drizzle/meta/_journal.json').entries.at(-1).tag" 2>"$tmp/log" </dev/null)" || die "versão da imagem"
  gravada="$(sql finah_central <<<'SELECT schema_version FROM households')" || die "leitura da schema_version"
  [ -n "$versao" ] && [ "$gravada" = "$versao" ] || die "schema_version diferente da imagem"
  conferir IGUAL 0
}

# ── comandos a ensaiar, copiados sem mudança (só a pasta e o projeto são os do ensaio) ──
copia_de_seguranca() {
docker compose exec -T backup backup.sh </dev/null; echo "rc=$?"
}
ler_copia() {
docker compose exec -T backup sh -c 'f=$(ls -1t /backups/central/daily/finah_central-*.dump | head -n 1); ls -l "$f"; pg_restore --list "$f" >/dev/null && echo DUMP-OK; grep -E "public\.(accounts|memberships|households) " "${f%.dump}.retrato"' </dev/null
}
contar_banco() {
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -qtA -U "$POSTGRES_USER" -d finah_central -c "SELECT (SELECT count(*) FROM accounts), (SELECT count(*) FROM memberships), (SELECT count(*) FROM households)"' </dev/null
}
apagar_copia() {
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -qtA -U "$POSTGRES_USER" -d finah_central' <<'SQL'
BEGIN;
DO $$
DECLARE f constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF EXISTS (SELECT 1 FROM central_meta WHERE key = 'backfill_closed') THEN
    RAISE EXCEPTION 'PARE: a cópia já foi fechada';
  END IF;
  IF (SELECT count(*) FROM households) <> 1 OR NOT EXISTS (SELECT 1 FROM households WHERE id = f) THEN
    RAISE EXCEPTION 'PARE: households não é só a Família 1';
  END IF;
  IF EXISTS (SELECT 1 FROM invites) OR EXISTS (SELECT 1 FROM deletion_requests) THEN
    RAISE EXCEPTION 'PARE: há convite ou pedido de exclusão no central';
  END IF;
  IF EXISTS (SELECT 1 FROM accounts a WHERE NOT EXISTS
      (SELECT 1 FROM memberships m WHERE m.account_id = a.id AND m.household_id = f AND m.left_at IS NULL)) THEN
    RAISE EXCEPTION 'PARE: há conta fora da Família 1';
  END IF;
END $$;
DELETE FROM accounts;
DO $$
BEGIN
  IF (SELECT count(*) FROM accounts) <> 0 OR (SELECT count(*) FROM memberships) <> 0 OR (SELECT count(*) FROM households) <> 1 THEN
    RAISE EXCEPTION 'PARE: contagem inesperada depois de apagar';
  END IF;
END $$;
COMMIT;
SELECT (SELECT count(*) FROM accounts), (SELECT count(*) FROM memberships), (SELECT count(*) FROM households);
SQL
}

passo1() { copiar_e_conferir; }

passo2() {
  local n
  n="$(sql finah <<<"WITH u AS (UPDATE users SET totp_last_step = coalesce(totp_last_step, 0) + 1 WHERE email = '$titular' RETURNING 1) SELECT count(*) FROM u")" || die "alteração"
  [ "$n" = 1 ] || die "esperava 1 linha alterada"
}

passo3() { conferir DIFERENTE 1; }

passo4() {
  local carimbo banco contas vinculos familias linha
  copia_de_seguranca >"$tmp/copia" 2>&1 || true
  grep -qx 'rc=0' "$tmp/copia" || die "cópia de segurança sem rc=0 ($(grep -x 'rc=[0-9]*' "$tmp/copia" || echo sem código))"
  grep -qF '[backup] ok finah_central ' "$tmp/copia" || die "sem a linha de ok do banco central"
  carimbo="$(sed -n 's|.*gerando /backups/central/daily/finah_central-\([0-9-]*\)\.dump .*|\1|p' "$tmp/copia")"
  [ -n "$carimbo" ] || die "sem o carimbo desta rodada"
  ler_copia >"$tmp/retrato" 2>&1 || die "leitura da cópia"
  grep -qF "/finah_central-$carimbo.dump" "$tmp/retrato" || die "o arquivo mais novo não é desta rodada"
  grep -qx DUMP-OK "$tmp/retrato" || die "arquivo ilegível"
  banco="$(contar_banco 2>"$tmp/log")" || die "contagens do banco"
  [ "$banco" = '2|2|1' ] || die "contagens do banco inesperadas"
  IFS='|' read -r contas vinculos familias <<<"$banco"
  for linha in "tabela public.accounts $contas" "tabela public.memberships $vinculos" "tabela public.households $familias"; do
    grep -qx "$linha" "$tmp/retrato" || die "contagens do retrato diferentes das do banco"
  done
  echo "ensaio: contas $contas, vínculos $vinculos, famílias $familias"
}

passo5() {
  local antes n rc=0
  n="$(sql finah_central <<<"INSERT INTO invites (token_hash, kind, expires_at) VALUES ('ensaio-inventado', 'titular', now() + interval '1 day') RETURNING 1")" || die "convite inventado"
  [ "$n" = 1 ] || die "convite inventado não entrou"
  antes="$(contagens)" || die "contagens"
  apagar_copia >"$tmp/sql" 2>"$tmp/erro" || rc=$?
  [ "$rc" != 0 ] || die "o bloco deveria recusar"
  grep -qF 'PARE: há convite ou pedido de exclusão no central' "$tmp/erro" || die "recusa por outro motivo"
  [ "$(contagens)" = "$antes" ] || die "as contagens mudaram na recusa"
  n="$(sql finah_central <<<"WITH d AS (DELETE FROM invites WHERE token_hash = 'ensaio-inventado' RETURNING 1) SELECT count(*) FROM d")" || die "retirada do convite"
  [ "$n" = 1 ] || die "convite inventado não saiu"
  [ "$(contagens)" = '2|2|1|0' ] || die "contagens depois de desfazer"
}

foto() { # foto <arquivo>: tudo o que o bloco não pode mudar
  {
    sql finah_central <<<'SELECT * FROM households ORDER BY id; SELECT * FROM invites ORDER BY id; SELECT * FROM deletion_requests ORDER BY id; SELECT * FROM central_meta ORDER BY key' &&
      sql finah <<<'SELECT * FROM users ORDER BY id'
  } >"$1"
}

passo6() {
  foto "$tmp/antes" || die "leitura antes"
  apagar_copia >"$tmp/sql" 2>"$tmp/erro" || die "bloco SQL"
  [ "$(cat "$tmp/sql")" = '0|0|1' ] || die "saída do bloco diferente de 0|0|1"
  foto "$tmp/depois" || die "leitura depois"
  cmp -s "$tmp/antes" "$tmp/depois" || die "o bloco mudou o que não devia"
  echo "ensaio: contas 0, vínculos 0, famílias 1"
}

passo7() {
  copiar_e_conferir
  [ "$(contagens)" = '2|2|1|0' ] || die "contagens finais"
}

for i in 1 2 3 4 5 6 7; do
  atual="passo $i"
  inicio=$SECONDS
  "passo$i"
  echo "ensaio: passo $i: pass ($((SECONDS - inicio))s)"
done
echo "ensaio: pass (${SECONDS}s)"
