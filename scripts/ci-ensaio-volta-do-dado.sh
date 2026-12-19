#!/usr/bin/env bash
# Só para a CI (EDU-199): ensaio da volta do dado (troca de banco por renomear) com Docker real e dados inventados.
# Roda os MESMOS arquivos de scripts/volta-do-dado/bloco-*.sh que o roteiro manda colar, trocando só quatro linhas
# (pasta do app, pasta de estado, hora e porta), e prova por diff que mais nada mudou (prepara-blocos.sh).
# Nada vem de servidor: código deste repositório, .env e senhas gerados na hora, banco criado do zero.
# A saída é pública: só OK/NÃO OK, nomes de banco do ensaio, contagens e tempos. Nada é guardado como artefato.
set -euo pipefail
umask 077

die() {
  echo "ci-volta: $*"
  exit 1
}

[ "${GITHUB_ACTIONS:-}" = true ] || die "só roda no GitHub Actions; nunca em servidor."
[ ! -e /opt/finah ] && [ ! -e /opt/finah-dev ] || die "máquina com instalação do Finah: recusado."

# O alvo é a main com a migração 0013 em publicação separada (release/edu-39-0013); a partida é a main com a fase 0.
# Mudou a main que vai para produção? Troque só estas linhas e rode de novo.
ALVO_SHA=d0662d4a51edd8b99e16993feb3c43b013338ce0
FASE0_SHA=0a20b17b0c86d05f687578c1534bc0c3b6326ee8
PROD_SHA=131b2236bfa2d2d59738e4627f2a36878f9729a6 # main antiga que ainda traz o seed (só para inventar os dados)

SRC="$PWD"
ROOT="$(mktemp -d)"
P=finah-ci-volta
PD=finah-ci-volta-dados
APP_PORT=14100
DB_PORT=16433
VIVO="$ROOT/vivo"
ESTADO="$ROOT/estado"
BL="$ROOT/blocos"
LOGDIR="$ROOT/saidas"
export COMPOSE_PROJECT_NAME="$P"

falhas=0
passou=0
ULTIMO_MIN=""

say() { printf 'ci-volta: %s\n' "$*"; }
ok() { passou=$((passou + 1)); say "ok: $*"; }
nok() { falhas=$((falhas + 1)); say "FALHOU: $*"; }
# confere "descrição" <comando...>: conta passou/falhou sem parar o ensaio.
confere() {
  local d="$1"
  shift
  if "$@" >/dev/null 2>&1; then ok "$d"; else nok "$d"; fi
}
quieto() {
  local what="$1"
  shift
  "$@" >/dev/null 2>&1 || die "falhou: $what"
}

cleanup() {
  local rc=$?
  set +e
  [ -d "$VIVO" ] && (cd "$VIVO" && docker compose down -v --remove-orphans >/dev/null 2>&1)
  docker compose -p "$PD" down -v --remove-orphans >/dev/null 2>&1
  cd "$SRC" && git worktree prune >/dev/null 2>&1
  sudo rm -rf "$ROOT"
  exit "$rc"
}
trap cleanup EXIT

# ── árvores e imagens ──
for sha in "$ALVO_SHA" "$FASE0_SHA" "$PROD_SHA"; do
  git cat-file -e "$sha^{commit}" 2>/dev/null || die "commit $sha não existe neste clone (fetch-depth 0?)"
done
git worktree add -q --detach "$ROOT/alvo" "$ALVO_SHA"
git worktree add -q --detach "$ROOT/fase0" "$FASE0_SHA"
git worktree add -q --detach "$ROOT/prod" "$PROD_SHA"
N13="$(grep -c '"tag"' "$ROOT/fase0/drizzle/meta/_journal.json")"
MIG="$(grep -c '"tag"' "$ROOT/alvo/drizzle/meta/_journal.json")"
[ "$MIG" = "$((N13 + 1))" ] || die "o alvo deveria ter uma migração a mais que a fase 0 ($N13 -> $MIG)"
cmp -s "$ROOT/alvo/docker-compose.yml" "$ROOT/fase0/docker-compose.yml" || die "o Compose do alvo difere do da fase 0: o ensaio parte de Compose igual"
say "migrações: fase 0 = $N13, alvo = $MIG"

IMG_PROD=finah-ci-volta-prod:img
IMG_F0=finah-ci-volta-fase0:img
IMG_ALVO=finah-ci-volta-alvo:img
say "construindo as imagens"
quieto "imagem antiga (seed)" docker build -t "$IMG_PROD" "$ROOT/prod"
quieto "imagem da fase 0" docker build -t "$IMG_F0" "$ROOT/fase0"
quieto "imagem do alvo" docker build -t "$IMG_ALVO" "$ROOT/alvo"

# ── .env inventado (senhas geradas aqui, nunca impressas) ──
secret() { openssl rand -hex 24; }
PG_PASS="$(secret)"
APP_PASS="$(secret)"
PROV_PASS="$(secret)"
mkdir -p "$ROOT/prod" "$VIVO" "$ESTADO" "$LOGDIR"
cat >"$ROOT/env.base" <<EOF
POSTGRES_USER=finah
POSTGRES_PASSWORD=$PG_PASS
POSTGRES_DB=finah
FINAH_APP_DB_PASSWORD=$APP_PASS
FINAH_PROVISIONER_DB_PASSWORD=$PROV_PASS
AUTH_SECRET=$(secret)
APP_PORT=$APP_PORT
DB_PORT=$DB_PORT
SEED_USER1_NAME=Pessoa Um
SEED_USER1_EMAIL=um@example.com
SEED_USER1_PASSWORD=$(secret)
SEED_USER2_NAME=Pessoa Dois
SEED_USER2_EMAIL=dois@example.com
SEED_USER2_PASSWORD=$(secret)
SEED_OPENING_BALANCE=1.234,56
SEED_OPENING_BALANCE_DATE=2026-10-01
EOF
install -m 600 "$ROOT/env.base" "$ROOT/prod/.env"

# ── banco inventado com o seed da versão antiga: só para ter dados; depois vai para a pilha da fase 0 ──
dados() { FINAH_IMAGE="$IMG_PROD" docker compose -p "$PD" --project-directory "$ROOT/prod" -f "$ROOT/prod/docker-compose.yml" "$@"; }
DUMP0="$ROOT/dados.dump"
quieto "banco inventado" dados up -d --wait db
quieto "migrações antigas" dados run --rm -T migrate
quieto "seed" dados run --rm --no-deps -T app node dist/seed.mjs
dados exec -T db pg_dump -U finah -d finah -Fc >"$DUMP0" 2>/dev/null || die "falhou: dump dos dados inventados"
quieto "limpeza do banco inventado" dados down -v --remove-orphans

# ── pilha "ao vivo": Compose do alvo (igual ao da fase 0), pasta própria ──
cp -R "$ROOT/alvo/docker-compose.yml" "$ROOT/alvo/docker" "$VIVO/"
install -m 600 "$ROOT/env.base" "$VIVO/.env"
mkdir -p "$VIVO/backups/daily"
usa_imagem() {
  grep -v '^FINAH_IMAGE=' "$VIVO/.env" >"$VIVO/.env.novo" || true
  echo "FINAH_IMAGE=$1" >>"$VIVO/.env.novo"
  install -m 600 "$VIVO/.env.novo" "$VIVO/.env"
  rm -f "$VIVO/.env.novo"
}
dcv() { (cd "$VIVO" && docker compose "$@"); }
sql() { dcv exec -T db psql -X -q -tA -v ON_ERROR_STOP=1 -U finah -d "$1" -c "$2" 2>/dev/null; }
# como o app (finah_app) ou o provisionador, pelo contêiner do backup (que enxerga o db)
como() {
  local user="$1" pass="$2" banco="$3" cmd="$4"
  dcv exec -T -e PGUSER="$user" -e PGPASSWORD="$pass" -e PGDATABASE="$banco" backup psql -X -q -tA -v ON_ERROR_STOP=1 -c "$cmd" 2>/dev/null
}
no_ar() {
  local i h
  for i in $(seq 1 90); do
    h="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$APP_PORT/api/health" 2>/dev/null || true)"
    [ "$h" = 200 ] && break
    sleep 2
  done
  [ "$h" = 200 ] || return 1
  for i in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(dcv ps -q worker)" 2>/dev/null || true)" = healthy ] && return 0
    sleep 3
  done
  return 1
}
parados() { [ -z "$(dcv ps --format '{{.Service}}|{{.State}}' 2>/dev/null | grep -E '^(app|worker|backup)\|running' || true)" ]; }
# nomes de banco levam o minuto: dois trocas no mesmo minuto colidem de propósito; espera virar o minuto.
novo_minuto() {
  while [ "$(date +%Y%m%d%H%M)" = "$ULTIMO_MIN" ]; do sleep 5; done
}
marca_minuto() { ULTIMO_MIN="$(date +%Y%m%d%H%M)"; }
ultimo_dump() { dcv exec -T backup sh -c 'ls -1t /backups/daily/finah-*.dump | head -n 1 | xargs -r basename' | tr -d '\r'; }

say "fase 0: banco inventado, papéis e migrações da fase 0"
usa_imagem "$IMG_F0"
quieto "imagem do backup" dcv build backup
quieto "banco da pilha" dcv up -d --wait db
dcv exec -T db pg_restore -U finah -d finah --no-owner --no-privileges --exit-on-error <"$DUMP0" >/dev/null 2>&1 || die "falhou: dados iniciais"
quieto "migrate da fase 0" dcv run --rm --no-deps -T migrate
[ "$(sql finah 'select count(*) from drizzle.__drizzle_migrations')" = "$N13" ] || die "a fase 0 deveria ter $N13 migrações"
quieto "app, worker e backup da fase 0" dcv up -d --no-build app worker backup
no_ar || die "a fase 0 não ficou saudável"
# usuário com segundo fator inventado (valores sem sentido): o ensaio confere que o último código nunca volta atrás
sql finah "update users set totp_secret = 'v1:ensaio', totp_enabled_at = now(), totp_last_step = 100, session_version = 3 where email = 'um@example.com'" >/dev/null
sql finah "select count(*) from users where totp_last_step = 100" | grep -qx 1 || die "não consegui inventar o segundo fator"
quieto "backup da fase 0" dcv exec -T backup backup.sh
D13="$(ultimo_dump)"
[ -n "$D13" ] || die "sem dump da fase 0"
dcv exec -T backup test -f "/backups/daily/${D13%.dump}.retrato" || die "dump da fase 0 sem retrato"
ok "partida: fase 0 com $N13 migrações e dump anterior à 0013"

say "alvo: publica a 0013 (migrate e troca de imagem)"
usa_imagem "$IMG_ALVO"
quieto "migrate do alvo" dcv run --rm --no-deps -T migrate
quieto "app, worker e backup do alvo" dcv up -d --no-build app worker backup
no_ar || die "o alvo não ficou saudável"
[ "$(sql finah 'select count(*) from drizzle.__drizzle_migrations')" = "$MIG" ] || die "o alvo deveria ter $MIG migrações"
[ "$(sql finah "select to_regclass('public.bot_messages') is null")" = t ] || die "bot_messages deveria ter sumido"
quieto "backup do alvo" dcv exec -T backup backup.sh
D14="$(ultimo_dump)"
[ -n "$D14" ] && [ "$D14" != "$D13" ] || die "sem dump do alvo"
ok "estado de produção depois do #243: $MIG migrações, dump novo"

# ── blocos preparados (só 4 trocas, provadas por cmp) ──
bash "$SRC/scripts/volta-do-dado/prepara-blocos.sh" "$SRC/scripts/volta-do-dado" "$BL" "$VIVO" "$ESTADO" "$APP_PORT" || die "os blocos não passaram na prova de só 4 trocas"

# bloco <nome> [VAR=valor ...]: roda o bloco preparado, guarda a saída, imprime-a e devolve o código em $RC.
RC=0
bloco() {
  local n="$1" f
  shift
  f="$LOGDIR/$n.txt"
  say "---- bloco $n"
  RC=0
  env "$@" bash "$BL/bloco-$n.sh" >"$f" 2>&1 </dev/null || RC=$?
  cat "$f"
  say "---- bloco $n saiu com $RC"
}
saida_tem() { grep -q -- "$2" "$LOGDIR/$1.txt"; }
existe_banco() { [ "$(sql postgres "select count(*) from pg_database where datname = '$1'")" = 1 ]; }
contagem_tx() { sql finah "select count(*) from transactions"; }
fecha_conn() { dcv exec -T db psql -X -q -U finah -d postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname = 'finah' and query like 'select pg_sleep%'" >/dev/null 2>&1 || true; }

# O passo de acesso dentro dos blocos 3 e 4 tem de ser, byte a byte, o texto que a Cibersecurity revisou (sha256 abaixo).
ACESSO_SHA=f0dceb9238ca7c174e9aa09244e06150166db28e0a677d4c1eec856a86acb609
extrai_acesso() { # $1 = bloco; imprime o texto entre "sh -s -- ... <<'EOS'" e "EOS"
  awk '/docker compose exec -T db sh -s -- .*<<.EOS.$/ { dentro = 1; next } dentro && /^EOS$/ { exit } dentro { print }' "$BL/bloco-$1.sh"
}
for b in 3-subir 4-voltar-atras; do
  [ "$(extrai_acesso "$b" | sha256sum | cut -d' ' -f1)" = "$ACESSO_SHA" ] && ok "bloco $b: o passo de acesso é o texto revisado" || nok "bloco $b: o passo de acesso mudou"
done
SV0="$(sql finah 'select max(session_version) from users')"
TX0="$(contagem_tx)"

# ── caso 3: dump truncado ──
say "caso 3: dump truncado"
TRUNC=finah-20200101-000000.dump
dcv exec -T backup sh -c "head -c 4096 /backups/daily/$D14 >/backups/daily/$TRUNC && cp /backups/daily/${D14%.dump}.retrato /backups/daily/${TRUNC%.dump}.retrato"
bloco 1-restaurar ARQ="$TRUNC"
saida_tem 1-restaurar "NÃO OK" && ! saida_tem 1-restaurar "Bloco 1: OK" && ok "bloco 1 recusou o dump truncado" || nok "bloco 1 aceitou o dump truncado"
if existe_banco finah_volta; then nok "caso 3: sobrou finah_volta"; else ok "caso 3: nenhuma cópia incompleta sobrou"; fi
[ "$(contagem_tx)" = "$TX0" ] && ok "caso 3: banco em uso intacto" || nok "caso 3: banco em uso mudou"
dcv exec -T backup sh -c "rm -f /backups/daily/$TRUNC /backups/daily/${TRUNC%.dump}.retrato"

# ── caso 10: nomes e entradas inválidas ──
say "caso 10: recusas"
bloco 1-restaurar ARQ="../$D14"
saida_tem 1-restaurar "NÃO OK" && ! saida_tem 1-restaurar "Bloco 1: OK" && ok "bloco 1 recusou nome com .." || nok "bloco 1 aceitou nome com .."
bloco 2-trocar CONFIRMO=outro_nome
[ "$RC" != 0 ] && ok "bloco 2 recusou CONFIRMO errado" || nok "bloco 2 aceitou CONFIRMO errado"
for nome in finah finah_ensaio finah_restore hh_ensaio; do
  antes=0
  existe_banco "$nome" && antes=1
  bloco 6-apagar-banco APAGAR="$nome"
  depois=0
  existe_banco "$nome" && depois=1
  if [ "$RC" != 0 ] && [ "$antes" = "$depois" ]; then ok "bloco 6 recusou apagar $nome"; else nok "bloco 6 não recusou $nome"; fi
done
existe_banco finah && ok "banco em uso segue de pé" || nok "banco em uso sumiu"

# ── caso 1 (feliz, cópia posterior à 0013) com os casos 4, 7 e 8 ──
say "caso 1: cópia posterior à 0013"
bloco 0-conferir
saida_tem 0-conferir "TUDO OK" && ok "bloco 0: TUDO OK" || nok "bloco 0 com NÃO OK"
bloco 1-restaurar ARQ="$D14"
saida_tem 1-restaurar "Bloco 1: OK" && ok "bloco 1 restaurou e bateu com o retrato" || nok "bloco 1 não deu OK"
sql finah_volta 'select 1' >/dev/null && ok "cópia finah_volta existe" || nok "sem finah_volta"

say "bloco 2 sem o bloco 1b: recusa antes de parar qualquer serviço"
bloco 2-trocar CONFIRMO=finah
[ "$RC" != 0 ] && saida_tem 2-trocar "/backups/volta" && ok "bloco 2 recusou sem as cópias protegidas" || nok "bloco 2 não exigiu as cópias protegidas"
no_ar && ok "app seguiu no ar" || nok "app caiu na recusa"

bloco 1b-proteger-copias ARQ="$D14"
saida_tem 1b-proteger-copias "PRONTO" && ok "bloco 1b: cópia da ordem protegida antes do backup, backup novo e cópia nova protegida" || nok "bloco 1b não deu PRONTO"
dcv exec -T backup sh -c "[ -f /backups/volta/$D14 ] && [ -f /backups/volta/${D14%.dump}.retrato ]" && ok "a cópia da ordem e o retrato estão em /backups/volta" || nok "cópia da ordem ou retrato ausente em /backups/volta"

say "caso 4: conexão aberta no banco em uso"
(dcv exec -T db psql -X -q -U finah -d finah -c "select pg_sleep(600)" >/dev/null 2>&1 &) || true
sleep 5
bloco 2-trocar CONFIRMO=finah
[ "$RC" != 0 ] && saida_tem 2-trocar "conexões abertas" && ok "bloco 2 recusou com conexão aberta" || nok "bloco 2 não recusou com conexão aberta"
existe_banco finah_volta && ! existe_banco "finah_antes_volta_$(date +%Y%m%d%H%M)" && ok "nada foi renomeado" || nok "algo foi renomeado"
fecha_conn
no_ar && ok "serviços subiram de novo" || nok "serviços não voltaram depois da recusa"

novo_minuto
bloco 2-trocar CONFIRMO=finah
marca_minuto
VELHO1="$(grep -Eo 'finah_antes_volta_[0-9]{12}' "$LOGDIR/2-trocar.txt" | head -n 1 || true)"
[ "$RC" = 0 ] && [ -n "$VELHO1" ] && ok "bloco 2 trocou ($VELHO1)" || die "bloco 2 não trocou; sem isso o resto do caso 1 não tem sentido"
parados && ok "app, worker e backup parados depois da troca" || nok "serviços seguem no ar depois da troca"

say "caso 8: banco guardado fechado"
if como finah_app "$APP_PASS" "$VELHO1" 'select 1'; then nok "finah_app entrou no banco guardado"; else ok "finah_app recusado no banco guardado"; fi
if como finah_provisioner "$PROV_PASS" "$VELHO1" 'select 1'; then nok "finah_provisioner entrou no banco guardado"; else ok "finah_provisioner recusado no banco guardado"; fi
[ "$(sql "$VELHO1" 'select 1')" = 1 ] && ok "superusuário entra no banco guardado" || nok "superusuário não entra"

bloco 3-subir ARQ="$D14" VELHO="$VELHO1" MIG="$MIG"
[ "$RC" = 0 ] && saida_tem 3-subir "TUDO OK" && ok "bloco 3: TUDO OK" || nok "bloco 3 com NÃO OK"
say "caso 7: sessões e segundo fator"
SVN="$(sql finah 'select min(session_version) from users')"
[ "$SVN" -gt "$SV0" ] 2>/dev/null && [ "$SVN" = "$(sql finah 'select max(session_version) from users')" ] && ok "sessões antigas deixaram de valer (versão $SV0 -> $SVN)" || nok "versão das sessões não subiu para todos"
[ "$(sql finah "select totp_last_step from users where email = 'um@example.com'")" -ge 100 ] 2>/dev/null && ok "último código do autenticador não voltou atrás" || nok "último código do autenticador voltou atrás"
[ "$(como finah_app "$APP_PASS" finah 'select count(*) from public.users')" -ge 1 ] 2>/dev/null && ok "finah_app lê" || nok "finah_app não lê"
como finah_app "$APP_PASS" finah "update public.users set name = name where false" >/dev/null && ok "finah_app tem permissão de escrita" || nok "finah_app sem permissão de escrita"
[ "$(sql finah 'select count(*) from drizzle.__drizzle_migrations')" = "$MIG" ] && ok "caso 1: $MIG migrações" || nok "caso 1: migrações diferentes de $MIG"
bloco 5-backup-novo
saida_tem 5-backup-novo "OK      backup\|AVISO" && ok "bloco 5: backup novo" || nok "bloco 5 sem OK"

# ── caso 9: voltar atrás depois do bloco 3 completo, com troca de senha no banco novo e o bloco 4 interrompido e repetido ──
say "caso 9: bloco 4 depois do bloco 3 completo"
# Uma pessoa troca a senha e sai de todos os aparelhos no banco novo (já no ar): a volta tem de levar isso.
sql finah "update users set password_hash = password_hash || 'NNN', session_version = session_version + 5 where email = 'um@example.com'" >/dev/null
SVN2="$(sql finah 'select max(session_version) from users')"
# Simula o bloco 4 parando logo depois do passo de acesso: serviços parados, passo 'volta' feito, nomes ainda não trocados.
dcv stop app worker backup >/dev/null 2>&1
extrai_acesso 4-voltar-atras >"$ROOT/acesso.sh"
dcv exec -T db sh -s -- finah "$VELHO1" volta <"$ROOT/acesso.sh" >"$LOGDIR/acesso-manual.txt" 2>&1 && ok "passo de acesso 'volta' feito (simulando a interrupção)" || nok "passo de acesso 'volta' falhou"
rm -f "$ROOT/acesso.sh"
novo_minuto
bloco 4-voltar-atras VELHO="$VELHO1" MIG="$MIG"
marca_minuto
saida_tem 4-voltar-atras " 0 NÃO OK" && ok "bloco 4 repetido depois da interrupção: 0 NÃO OK" || nok "bloco 4 repetido com NÃO OK"
FALHOU1="$(sql postgres "select datname from pg_database where datname ~ '^finah_falhou_[0-9]{12}\$' order by 1 limit 1")"
[ -n "$FALHOU1" ] && ! existe_banco "$VELHO1" && ok "o antigo voltou a ser o banco em uso; o que falhou ficou como $FALHOU1" || nok "nomes depois do bloco 4 não conferem"
[ "$(sql finah "select count(*) from users where email = 'um@example.com' and password_hash like '%NNN'")" = 1 ] && ok "a senha trocada no banco novo foi levada ao antigo" || nok "a senha trocada voltou atrás"
[ "$(sql finah 'select min(session_version) from users')" -gt "$SVN2" ] 2>/dev/null && ok "as sessões encerradas não reabrem (versão acima de $SVN2)" || nok "versão das sessões não ficou acima da do banco novo"
if como finah_app "$APP_PASS" "${FALHOU1:-x}" 'select 1'; then nok "finah_app entrou no banco que falhou"; else ok "banco que falhou está fechado"; fi
[ "$(como finah_app "$APP_PASS" finah 'select count(*) from public.users')" -ge 1 ] 2>/dev/null && ok "finah_app lê o banco antigo devolvido (sem migrate)" || nok "finah_app não lê depois da volta"
como finah_app "$APP_PASS" finah "update public.users set name = name where false" >/dev/null && ok "finah_app escreve no banco devolvido" || nok "finah_app sem permissão de escrita depois da volta"
[ "$(sql postgres "select count(*) from pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a where d.datname in ('finah', '$FALHOU1') and a.grantee = 0 and a.privilege_type = 'CONNECT'")" = 0 ] && ok "PUBLIC sem CONNECT nos dois bancos" || nok "PUBLIC tem CONNECT"

# Desfaz a troca de senha inventada para os casos seguintes partirem de credenciais iguais às dos dumps.
sql finah "update users set password_hash = left(password_hash, length(password_hash) - 3) where email = 'um@example.com' and password_hash like '%NNN'" >/dev/null || nok "não consegui desfazer a senha inventada"

# ── caso 2: cópia anterior à 0013 ──
say "caso 2: cópia anterior à 0013 (partida da fase 0)"
bloco 1-restaurar ARQ="$D13"
saida_tem 1-restaurar "Bloco 1: OK" && ok "bloco 1 restaurou a cópia anterior" || nok "bloco 1 não restaurou a cópia anterior"
[ "$(sql finah_volta "select to_regclass('public.bot_messages') is not null")" = t ] && ok "a cópia anterior traz bot_messages" || nok "a cópia anterior não traz bot_messages"
bloco 1b-proteger-copias ARQ="$D13"
saida_tem 1b-proteger-copias "PRONTO" && ok "bloco 1b com a cópia anterior" || nok "bloco 1b falhou com a cópia anterior"
novo_minuto
bloco 2-trocar CONFIRMO=finah
marca_minuto
VELHO2="$(grep -Eo 'finah_antes_volta_[0-9]{12}' "$LOGDIR/2-trocar.txt" | head -n 1 || true)"
[ "$RC" = 0 ] && [ -n "$VELHO2" ] || die "bloco 2 não trocou no caso 2"
bloco 3-subir ARQ="$D13" VELHO="$VELHO2" MIG="$MIG"
[ "$RC" = 0 ] && saida_tem 3-subir "TUDO OK" && ok "bloco 3 aplicou a 0013 sobre a cópia anterior" || nok "bloco 3 com NÃO OK no caso 2"
[ "$(sql finah "select to_regclass('public.bot_messages') is null")" = t ] && ok "bot_messages sumiu depois do migrate" || nok "bot_messages continua"
[ "$(sql finah 'select count(*) from drizzle.__drizzle_migrations')" = "$MIG" ] && ok "caso 2: $MIG migrações" || nok "caso 2: migrações diferentes de $MIG"

# ── caso 6: senha trocada depois do dump ──
say "caso 6: credencial diferente entre o guardado e a cópia"
quieto "backup antes do caso 6" dcv exec -T backup backup.sh
DX="$(ultimo_dump)"
sql finah "update users set password_hash = password_hash || 'XXX' where email = 'um@example.com'" >/dev/null
bloco 1-restaurar ARQ="$DX"
bloco 1b-proteger-copias ARQ="$DX"
novo_minuto
bloco 2-trocar CONFIRMO=finah
marca_minuto
VELHO3="$(grep -Eo 'finah_antes_volta_[0-9]{12}' "$LOGDIR/2-trocar.txt" | head -n 1 || true)"
[ "$RC" = 0 ] && [ -n "$VELHO3" ] || die "bloco 2 não trocou no caso 6"
bloco 3-subir ARQ="$DX" VELHO="$VELHO3" MIG="$MIG"
[ "$RC" != 0 ] && saida_tem 3-subir "DIFERENTES" && ok "bloco 3 parou na credencial diferente" || nok "bloco 3 não parou na credencial diferente"
parados && ok "app e worker não subiram" || nok "app ou worker subiram com credencial diferente"
novo_minuto
bloco 4-voltar-atras VELHO="$VELHO3" MIG="$MIG"
marca_minuto
saida_tem 4-voltar-atras " 0 NÃO OK" && ok "bloco 4 devolveu o banco antigo" || nok "bloco 4 com NÃO OK depois do caso 6"
[ "$(sql finah "select count(*) from users where password_hash like '%XXX' and email = 'um@example.com'")" = 1 ] && ok "a senha trocada voltou a valer só porque o banco antigo voltou" || nok "o banco em uso não é o antigo"

# ── caso 5: migrate falha ──
say "caso 5: migrate falha no bloco 3"
quieto "backup antes do caso 5" dcv exec -T backup backup.sh
DY="$(ultimo_dump)"
bloco 1-restaurar ARQ="$DY"
bloco 1b-proteger-copias ARQ="$DY"
novo_minuto
bloco 2-trocar CONFIRMO=finah
marca_minuto
VELHO4="$(grep -Eo 'finah_antes_volta_[0-9]{12}' "$LOGDIR/2-trocar.txt" | head -n 1 || true)"
[ "$RC" = 0 ] && [ -n "$VELHO4" ] || die "bloco 2 não trocou no caso 5"
cp -p "$VIVO/.env" "$ROOT/env.certo"
grep -v '^POSTGRES_PASSWORD=' "$ROOT/env.certo" >"$VIVO/.env.novo"
echo "POSTGRES_PASSWORD=$(secret)" >>"$VIVO/.env.novo"
install -m 600 "$VIVO/.env.novo" "$VIVO/.env"
rm -f "$VIVO/.env.novo"
bloco 3-subir ARQ="$DY" VELHO="$VELHO4" MIG="$MIG"
install -m 600 "$ROOT/env.certo" "$VIVO/.env"
[ "$RC" != 0 ] && saida_tem 3-subir "migrate saiu com" && ok "bloco 3 parou no migrate" || nok "bloco 3 não parou no migrate"
parados && ok "app e worker não subiram" || nok "app ou worker subiram com migrate falhando"
# Usuário criado no banco novo depois da cópia, sem ele nunca ter subido: a volta tem de devolver o app mesmo assim.
sql finah "insert into users (name, email, password_hash) values ('Pessoa Tres', 'tres@example.com', 'x')" >/dev/null && ok "usuário inventado criado depois da cópia" || nok "não consegui criar o usuário inventado"
novo_minuto
bloco 4-voltar-atras VELHO="$VELHO4" MIG="$MIG"
marca_minuto
saida_tem 4-voltar-atras " 0 NÃO OK" && ok "bloco 4 devolveu o banco antigo e o app lê" || nok "bloco 4 com NÃO OK depois do caso 5"
[ "$(como finah_app "$APP_PASS" finah 'select count(*) from public.users')" -ge 1 ] 2>/dev/null && ok "finah_app lê depois da volta" || nok "finah_app não lê depois da volta"

# ── caso 10 (parte 2): bloco 6 só apaga os nomes do roteiro ──
say "caso 10: bloco 6 apaga só os nomes do roteiro"
for nome in $(sql postgres "select datname from pg_database where datname ~ '^finah_(antes_volta|falhou)_[0-9]{12}\$' order by 1"); do
  bloco 6-apagar-banco APAGAR="$nome"
  existe_banco "$nome" && nok "bloco 6 não apagou $nome" || ok "bloco 6 apagou $nome"
done
existe_banco finah && ok "banco em uso segue de pé depois das limpezas" || nok "banco em uso sumiu"

say "resultado: $passou ok, $falhas falhas"
[ "$falhas" = 0 ] || exit 1
say "ensaio da volta do dado: PASSOU"
