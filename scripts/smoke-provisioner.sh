#!/usr/bin/env bash
# Smoke do serviço provisioner (EDU-87: criação de Família por consulta ao central pós-2FA), usado pelo scripts/compose-smoke.sh.
# Fica num arquivo próprio para ter testes unitários (scripts/smoke-provisioner.test.ts) sem precisar de Docker.
#
# Uso: source scripts/smoke-provisioner.sh; smoke_provisioner
# Exige no chamador: PG_PASS, APP_DB_PASS, PROV_DB_PASS, AUTH_SECRET, OPS_HEALTH_TOKEN e funções step, fail, ops_health, fechado.

smoke_provisioner() {
  # Intervalo padrão de 4 s para ficar abaixo do limite de 30 req/min de /api/health/ops.
  local wait_tries="${PROVISIONER_WAIT_TRIES:-20}"
  local wait_sleep="${PROVISIONER_WAIT_SLEEP:-4}"
  local hex prov_cid prov_env prov_url prov_role app_id worker_id prov_id dir_meta
  local r i acct1 inv1 hh1 db1 acct_sem2fa inv_sem2fa acct_bad inv_bad hh_bad db_retry
  local st1 ver1
  local bad_exists failed_at retry_status users_n primary_acct_n cats_n leftover
  local prov_app_url inv_cmd

  psql_central() {
    docker compose exec -T backup psql -d finah_central -X -q -tA -v ON_ERROR_STOP=1 -c "$1"
  }
  psql_pg() {
    docker compose exec -T backup psql -d postgres -X -q -tA -v ON_ERROR_STOP=1 -c "$1"
  }
  db_fechado() {
    [ "$(psql_pg "select has_database_privilege('public', '$1', 'CONNECT') or has_database_privilege('public', '$1', 'TEMPORARY') or has_database_privilege('public', '$1', 'CREATE') or has_database_privilege('finah_admin', '$1', 'CONNECT') or has_database_privilege('finah_admin', '$1', 'TEMPORARY') or has_database_privilege('finah_admin', '$1', 'CREATE')")" = f ]
  }

  [ -n "${AUTH_SECRET:-}" ] || fail "AUTH_SECRET ausente no teste"
  step "Provisioner: credenciais mínimas, UID próprio, sem rclone e isolamento em /ops-status"
  prov_cid="$(docker compose ps -q provisioner | head -n 1)"
  [ -n "$prov_cid" ] || fail "container provisioner não encontrado"
  prov_env="$(docker compose exec -T provisioner env)"
  grep -q '^POSTGRES_PASSWORD=' <<<"$prov_env" && fail "provisioner não deveria ter POSTGRES_PASSWORD no ambiente"
  grep -q '^AUTH_SECRET=' <<<"$prov_env" && fail "provisioner não deveria ter AUTH_SECRET no ambiente"
  grep -q '^FINAH_APP_DB_PASSWORD=' <<<"$prov_env" && fail "provisioner não deveria ter FINAH_APP_DB_PASSWORD no ambiente"
  grep -q '^FINAH_ADMIN_DB_PASSWORD=' <<<"$prov_env" && fail "provisioner não deveria ter FINAH_ADMIN_DB_PASSWORD no ambiente"
  grep -q '^DATABASE_URL=' <<<"$prov_env" && fail "provisioner não deveria ter DATABASE_URL no ambiente"
  grep -q '^OPS_HEALTH_TOKEN=' <<<"$prov_env" && fail "provisioner não deveria ter OPS_HEALTH_TOKEN no ambiente"
  grep -q '^RCLONE_REMOTE=' <<<"$prov_env" && fail "provisioner não deveria ter RCLONE_REMOTE no ambiente"
  grep -q '^BACKUP_AGE_RECIPIENT=' <<<"$prov_env" && fail "provisioner não deveria ter BACKUP_AGE_RECIPIENT no ambiente"
  grep -Fqf <(printf '%s\n' "$PG_PASS") <<<"$prov_env" \
    && fail "provisioner não deveria ter a senha do superusuário no ambiente"
  grep -Fqf <(printf '%s\n' "$APP_DB_PASS") <<<"$prov_env" \
    && fail "provisioner não deveria ter a senha de finah_app no ambiente"
  if grep -Fqf <(printf '%s\n' "$AUTH_SECRET") <<<"$prov_env"; then
    fail "provisioner não deveria ter o valor de AUTH_SECRET no ambiente"
  fi
  grep -Fqf <(printf '%s\n' "$OPS_HEALTH_TOKEN") <<<"$prov_env" \
    && fail "provisioner não deveria ter o valor de OPS_HEALTH_TOKEN no ambiente"

  prov_url="$(docker compose exec -T provisioner sh -c 'printf %s "$CENTRAL_DATABASE_URL"')"
  [ -n "$prov_url" ] || fail "provisioner sem CENTRAL_DATABASE_URL"
  prov_role="$(CHECK_DB_URL="$prov_url" docker compose exec -T -e CHECK_DB_URL backup sh -c \
    'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "select current_user || '\''|'\'' || current_database() || '\''|'\'' || rolsuper || '\''|'\'' || rolcreaterole || '\''|'\'' || rolbypassrls from pg_roles where rolname = current_user"')"
  [ "$prov_role" = "finah_provisioner|finah_central|false|false|false" ] \
    || fail "provisioner conectou no central como '$prov_role' (esperado: finah_provisioner|finah_central|false|false|false)"

  docker compose exec -T provisioner sh -c 'command -v rclone >/dev/null 2>&1 || test -e /config/rclone' \
    && fail "provisioner não deveria ter rclone nem /config/rclone"

  app_id="$(docker compose exec -T app sh -c 'printf %s:%s "$(id -u)" "$(id -g)"')"
  worker_id="$(docker compose exec -T worker sh -c 'printf %s:%s "$(id -u)" "$(id -g)"')"
  prov_id="$(docker compose exec -T provisioner sh -c 'printf %s:%s "$(id -u)" "$(id -g)"')"
  [ "$app_id" = "1001:1001" ] || fail "app deveria rodar como 1001:1001 (rodou como $app_id)"
  [ "$worker_id" = "1001:1001" ] || fail "worker deveria rodar como 1001:1001 (rodou como $worker_id)"
  [ "$prov_id" = "1002:1002" ] || fail "provisioner deveria rodar como 1002:1002 (rodou como $prov_id)"
  [ "$prov_id" != "$worker_id" ] || fail "provisioner não pode compartilhar UID:GID com worker ($worker_id)"
  [ "$prov_id" != "$app_id" ] || fail "provisioner não pode compartilhar UID:GID com app ($app_id)"

  dir_meta="$(docker compose exec -T backup stat -c '%u:%g %a' /ops-status/provisioner)"
  [ "$dir_meta" = "1002:1002 755" ] \
    || fail "/ops-status/provisioner deveria ser 1002:1002 755 (veio: $dir_meta)"
  docker compose exec -T app sh -c 'touch /ops-status/provisioner/x' 2>/dev/null \
    && fail "app não deveria gravar em /ops-status/provisioner"
  docker compose exec -T worker sh -c 'touch /ops-status/provisioner/x' 2>/dev/null \
    && fail "worker não deveria gravar em /ops-status/provisioner"
  docker compose exec -T provisioner sh -c 'touch /ops-status/x' 2>/dev/null \
    && fail "provisioner não deveria gravar na raiz de /ops-status"
  docker compose exec -T provisioner sh -c 'touch /ops-status/worker/x' 2>/dev/null \
    && fail "provisioner não deveria gravar em /ops-status/worker"
  docker compose exec -T provisioner sh -c 'touch /ops-status/backup/x' 2>/dev/null \
    && fail "provisioner não deveria gravar em /ops-status/backup"

  for i in $(seq 1 "$wait_tries"); do
    r="$(ops_health "$OPS_HEALTH_TOKEN")"
    grep -q '"provisioner":{"ok":true,"status":"ok"' <<<"$r" \
      && docker compose exec -T app test -r /ops-status/provisioner/provisioner-status.json 2>/dev/null \
      && break
    [ "$i" = "$wait_tries" ] && fail "sinal de vida do provisioner não ficou ok em /api/health/ops: $r"
    sleep "$wait_sleep"
  done
  echo "✓ provisioner 1002:1002, sem senhas indevidas/rclone, /ops-status isolado e /api/health/ops ok"

  step "Provisioner: criação por consulta pós-2FA, privilégios mínimos, recusa, repetição e limpeza (dados fictícios)"
  hex="$(openssl rand -hex 6)"

  # 1) Conta sem 2FA não pode receber Família.
  acct_sem2fa="$(psql_central "insert into public.accounts (email, name, password_hash, status) values ('smoke-sem2fa-${hex}@finah.invalid', 'Smoke Sem 2FA', '\$argon2id\$smoke', 'active') returning id")"
  inv_sem2fa="$(psql_central "insert into public.invites (token_hash, kind, expires_at, used_at, used_by_account_id) values (repeat('a', 52) || '${hex}', 'titular', now() + interval '1 day', now(), '${acct_sem2fa}') returning id")"

  # 2) Conta elegível (convite titular usado + 2FA ativo + sem vínculo) → provisioner cria e ativa.
  acct1="$(psql_central "insert into public.accounts (email, name, password_hash, totp_enabled_at, totp_secret, status) values ('smoke-prov-${hex}@finah.invalid', 'Smoke Titular', '\$argon2id\$smoke', now(), 'v1:smoke', 'active') returning id")"
  inv1="$(psql_central "insert into public.invites (token_hash, kind, expires_at, used_at, used_by_account_id) values (repeat('b', 52) || '${hex}', 'titular', now() + interval '1 day', now(), '${acct1}') returning id")"

  hh1=""
  db1=""
  for i in $(seq 1 "$wait_tries"); do
    r="$(psql_central "select h.id || '|' || h.db_name || '|' || h.status || '|' || coalesce(h.schema_version, '') from public.memberships m join public.households h on h.id = m.household_id where m.account_id = '${acct1}' and m.role = 'titular' and m.left_at is null")"
    if [ -n "$r" ]; then
      IFS='|' read -r hh1 db1 st1 ver1 <<<"$r"
      if [ "$st1" = active ] && [ -n "$ver1" ]; then
        break
      fi
    fi
    [ "$i" = "$wait_tries" ] && fail "provisioner não ativou a Família fictícia a tempo (último estado: ${r:-vazio})"
    sleep "$wait_sleep"
  done
  [[ "$db1" =~ ^hh_[0-9a-f]{12}$ ]] || fail "db_name criado fora do padrão hh_<12 hex>: $db1"

  # Conta sem 2FA continua sem vínculo depois do ciclo do provisioner.
  [ "$(psql_central "select count(*) from public.memberships where account_id = '${acct_sem2fa}'")" = 0 ] \
    || fail "conta sem 2FA recebeu vínculo de Família"

  # Banco fechado para PUBLIC e finah_admin + prova de mutação (tirar o REVOKE faz o teste falhar).
  db_fechado "$db1" || fail "banco novo $db1 ficou aberto para PUBLIC ou finah_admin"
  psql_pg "grant connect on database \"$db1\" to public" >/dev/null
  if db_fechado "$db1"; then
    psql_pg "revoke all on database \"$db1\" from public" >/dev/null || true
    fail "conferência de banco fechado aceitou CONNECT de PUBLIC em $db1"
  fi
  psql_pg "revoke all on database \"$db1\" from public" >/dev/null
  psql_pg "grant connect on database \"$db1\" to finah_admin" >/dev/null
  if db_fechado "$db1"; then
    psql_pg "revoke all on database \"$db1\" from finah_admin" >/dev/null || true
    fail "conferência de banco fechado aceitou CONNECT de finah_admin em $db1"
  fi
  psql_pg "revoke all on database \"$db1\" from finah_admin" >/dev/null
  db_fechado "$db1" || fail "banco $db1 não voltou a ficar fechado após revogação"

  # Privilégios mínimos e semeadura inicial: titular com marcador de login no central, conta principal e categorias,
  # sem DDL, sem UPDATE/DELETE em audit_log e sem SELECT em drizzle.__drizzle_migrations.
  prov_app_url="postgres://finah_app:${APP_DB_PASS}@db:5432/${db1}"
  users_n="$(CHECK_DB_URL="$prov_app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c \
    "env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql \"\$CHECK_DB_URL\" -X -q -tA -v ON_ERROR_STOP=1 -c \"select count(*) from public.users where id = '${acct1}' and password_hash = 'login-no-central' and totp_secret is null\"")"
  [ "$users_n" = 1 ] || fail "titular não foi semeado corretamente em $db1 (encontrado: $users_n)"
  primary_acct_n="$(CHECK_DB_URL="$prov_app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c \
    'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "select count(*) from public.bank_accounts where is_primary = true"')"
  [ "$primary_acct_n" = 1 ] || fail "conta principal ausente em $db1 (encontradas: $primary_acct_n)"
  cats_n="$(CHECK_DB_URL="$prov_app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c \
    'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "select count(*) from public.categories"')"
  [ "${cats_n:-0}" -ge 1 ] || fail "categorias padrão ausentes em $db1 (encontradas: $cats_n)"
  if CHECK_DB_URL="$prov_app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c \
    'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "create table _smoke_prov_proibido (id int)"' >/dev/null 2>&1; then
    fail "finah_app conseguiu rodar CREATE TABLE em $db1"
  fi
  if CHECK_DB_URL="$prov_app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c \
    'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "update audit_log set action = action where false"' >/dev/null 2>&1; then
    fail "finah_app conseguiu rodar UPDATE em audit_log em $db1"
  fi
  if CHECK_DB_URL="$prov_app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c \
    'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "delete from public.audit_log where false"' >/dev/null 2>&1; then
    fail "finah_app conseguiu rodar DELETE em audit_log em $db1"
  fi
  if CHECK_DB_URL="$prov_app_url" docker compose exec -T -e CHECK_DB_URL backup sh -c \
    'env -u PGUSER -u PGPASSWORD -u PGHOST -u PGDATABASE psql "$CHECK_DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "select count(*) from drizzle.__drizzle_migrations"' >/dev/null 2>&1; then
    fail "finah_app conseguiu ler drizzle.__drizzle_migrations em $db1"
  fi

  # 3) Recusa de db_name proibido (finah_*) e 4) repetição via provision_retries.
  acct_bad="$(psql_central "insert into public.accounts (email, name, password_hash, totp_enabled_at, totp_secret, status) values ('smoke-bad-${hex}@finah.invalid', 'Smoke Recusa', '\$argon2id\$smoke', now(), 'v1:smoke', 'active') returning id")"
  hh_bad="$(psql_central "insert into public.households (db_name, status, provision_attempts, provision_last_try_at) values ('finah_smoke_proibido', 'provisioning', 2, now() - interval '5 minutes') returning id")"
  psql_central "insert into public.memberships (account_id, household_id, role) values ('${acct_bad}', '${hh_bad}', 'titular')" >/dev/null

  # Só torne a conta elegível depois do vínculo, para não criar outra Família em paralelo.
  inv_bad="$(psql_central "insert into public.invites (token_hash, kind, expires_at, used_at, used_by_account_id) values (repeat('c', 52) || '${hex}', 'titular', now() + interval '1 day', now(), '${acct_bad}') returning id")"
  failed_at=""
  for i in $(seq 1 "$wait_tries"); do
    failed_at="$(psql_central "select coalesce(provision_failed_at::text, '') from public.households where id = '${hh_bad}'")"
    [ -n "$failed_at" ] && break
    [ "$i" = "$wait_tries" ] && fail "provisioner não marcou falha ao recusar db_name finah_smoke_proibido"
    sleep "$wait_sleep"
  done
  bad_exists="$(psql_pg "select count(*) from pg_database where datname = 'finah_smoke_proibido'")"
  [ "$bad_exists" = 0 ] || fail "banco proibido finah_smoke_proibido não deveria ter sido criado"
  [ "$(psql_central "select status from public.households where id = '${hh_bad}'")" = provisioning ] \
    || fail "Família com db_name proibido mudou de provisioning"
  for i in $(seq 1 "$wait_tries"); do
    r="$(ops_health "$OPS_HEALTH_TOKEN")"
    [ "${r%% *}" = 503 ] && grep -q '"provisioner":{"ok":false,"status":"failed"' <<<"$r" && break
    [ "$i" = "$wait_tries" ] && fail "falha aberta no provisioner deveria devolver 503 com provisioner failed em /api/health/ops: $r"
    sleep "$wait_sleep"
  done

  # Repetição: corrige db_name para hh_smk_<hex> e insere pedido em provision_retries.
  db_retry="hh_smk_${hex}"
  psql_central "update public.households set db_name = '${db_retry}' where id = '${hh_bad}'" >/dev/null
  psql_central "insert into public.provision_retries (household_id, requested_by_account_id) values ('${hh_bad}', '${acct_bad}')" >/dev/null
  for i in $(seq 1 "$wait_tries"); do
    retry_status="$(psql_central "select status || '|' || coalesce(provision_failed_at::text, '') from public.households where id = '${hh_bad}'")"
    [ "$retry_status" = "active|" ] && break
    [ "$i" = "$wait_tries" ] && fail "repetição via provision_retries não ativou a Família (estado: $retry_status)"
    sleep "$wait_sleep"
  done
  db_fechado "$db_retry" || fail "banco $db_retry criado na repetição ficou aberto para PUBLIC ou finah_admin"

  # Recuperação do alarme em /api/health/ops logo após o retry bem-sucedido (antes da limpeza dos registros).
  for i in $(seq 1 "$wait_tries"); do
    r="$(ops_health "$OPS_HEALTH_TOKEN")"
    [ "${r%% *}" = 200 ] && grep -q '"provisioner":{"ok":true,"status":"ok"' <<<"$r" && break
    [ "$i" = "$wait_tries" ] && fail "sinal de vida do provisioner não voltou a ok após repetição: $r"
    sleep "$wait_sleep"
  done

  # Convite de titular pelo comando (EDU-253), com o pacote da imagem. O link nunca vai para o log, que é público.
  convite() { docker compose exec -T provisioner node dist/convite.mjs "$@"; }
  r="$(convite criar https://smoke.finah.invalid 2>/dev/null)" || fail "comando de convite não criou o convite"
  grep -Eq '^https://smoke\.finah\.invalid/convite#[A-Za-z0-9_-]{43}$' <<<"$r" \
    || fail "comando de convite não mostrou o link"
  inv_cmd="$(sed -n 's/^Para cancelar: revogar //p' <<<"$r")"
  [[ "$inv_cmd" =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]] || fail "comando de convite não mostrou o id"
  r="$(convite listar 2>/dev/null)" || fail "comando de convite não listou"
  grep -q "^${inv_cmd} .* aberto$" <<<"$r" || fail "convite criado não apareceu aberto na lista"
  convite revogar "$inv_cmd" >/dev/null 2>&1 || fail "comando de convite não revogou"
  r="$(convite listar 2>/dev/null)" || fail "comando de convite não listou depois de revogar"
  grep -q "^${inv_cmd} .* revogado$" <<<"$r" || fail "convite revogado não apareceu revogado na lista"
  echo "✓ convite de titular pelo comando: criar, listar e revogar"

  # 5) Limpeza completa dos dados fictícios antes dos próximos passos do smoke.
  psql_pg "drop database if exists \"$db1\" with (force)" >/dev/null
  psql_pg "drop database if exists \"$db_retry\" with (force)" >/dev/null
  psql_pg "drop database if exists \"finah_smoke_proibido\" with (force)" >/dev/null
  psql_central "
    delete from public.provision_retries where household_id in ('${hh1}', '${hh_bad}');
    delete from public.memberships where household_id in ('${hh1}', '${hh_bad}');
    delete from public.invites where id in ('${inv1}', '${inv_sem2fa}', '${inv_bad}', '${inv_cmd}');
    delete from public.households where id in ('${hh1}', '${hh_bad}');
    delete from public.accounts where id in ('${acct1}', '${acct_sem2fa}', '${acct_bad}');
  " >/dev/null
  leftover="$(psql_pg "select count(*) from pg_database where datname in ('${db1}', '${db_retry}', 'finah_smoke_proibido')")"
  [ "$leftover" = 0 ] || fail "sobrou banco descartável do smoke do provisioner ($leftover)"

  for i in $(seq 1 "$wait_tries"); do
    r="$(ops_health "$OPS_HEALTH_TOKEN")"
    grep -q '"provisioner":{"ok":true,"status":"ok"' <<<"$r" && break
    [ "$i" = "$wait_tries" ] && fail "sinal de vida do provisioner não voltou a ok após limpeza: $r"
    sleep "$wait_sleep"
  done
  echo "✓ provisioner: ativação pós-2FA, banco fechado (+ mutação REVOKE), privilégios, recusa finah_*, repetição e limpeza"
}
