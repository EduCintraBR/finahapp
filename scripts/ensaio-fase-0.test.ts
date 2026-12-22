/**
 * Testes automatizados do scripts/ensaio-fase-0.sh (EDU-79 / F0-E):
 *  - Trava contra produção: aponta para o projeto/pasta/porta real e comprova recusa ANTES de qualquer escrita.
 *  - Fluxo completo (passos 1 a 7) e provas da Cibersecurity (seção 5) com comandos stub em pasta temporária.
 *  - Higiene da saída: nenhum valor financeiro, nome real, IP privado ou senha aparece em stdout/stderr.
 *  - Partida descoberta pelo estado real (antes da fase 0, fase 0 ou misto) e retrato de papéis e permissões (EDU-185).
 *  - Limpeza garantida (passo 7) mesmo quando uma verificação falha.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyRoles } from '../src/db/roles';

// Cada caso roda o script inteiro (vários segundos sob carga): o limite padrão de 5 s derrubava casos ao acaso.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = join(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'scripts', 'ensaio-fase-0.sh');

const COMPOSE_BASE = `name: finah
services:
  db:
    image: postgres:16-alpine
    ports:
      - 127.0.0.1:\${DB_PORT:-5432}:5432
  app:
    image: \${FINAH_IMAGE:-finah:local}
    ports:
      - 127.0.0.1:\${APP_PORT:-3000}:3000
  worker:
    image: \${FINAH_IMAGE:-finah:local}
  backup:
    image: finah-backup:local
`;
// O `# fase0` é como o docker falso distingue o Compose novo do anterior.
const COMPOSE_FASE0 = `${COMPOSE_BASE}# fase0\n`;
// Versão atual já na fase 0: outro Compose, mas app e worker já entram com finah_app e o banco já tem os papéis.
const COMPOSE_ATUAL_FASE0 = `${COMPOSE_BASE}# papeis\n`;

let T: string;
let PROD_DIR: string;
let NEW_DIR: string;
let DUMP_FILE: string;
let NGINX_CONF: string;
let WORK_DIR: string;
let BIN_DIR: string;
let LOG_FILE: string;

function writeStub(name: string, body: string) {
  const file = join(BIN_DIR, name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

const DOCKER_STUB = [
  'set -euo pipefail',
  '# O script roda docker compose com `env -i`: as variáveis STUB_* chegam por arquivo, não pelo ambiente.',
  '[ ! -f "$(dirname "$0")/stub.env" ] || . "$(dirname "$0")/stub.env"',
  'echo "docker $*" >> "$STUB_LOG"',
  '# Memória do docker falso: para que imagem cada etiqueta aponta, quantas voltas a guarda já fez, o que está no ar.',
  'img() { cat "$STUB_TMP/tag-${1//[:\\/]/_}" 2>/dev/null || echo "sha256:$1"; }',
  'voltas="$(cat "$STUB_TMP/voltas" 2>/dev/null || echo 0)"',
  'read -r ar_user ar_img < "$STUB_TMP/no-ar" 2>/dev/null || { ar_user=nenhum; ar_img=nenhuma; }',
  '',
  'case "${1:-}" in',
  '  ps)',
  '    args="$*"',
  '    if [[ "$args" == *"label=com.docker.compose.project="* ]]; then',
  '      proj="${args##*label=com.docker.compose.project=}"',
  '      proj="${proj%% *}"',
  '      if [ "${STUB_EXISTING_PROJECT:-}" = "$proj" ]; then',
  '        echo "existing-cid-1"',
  '      fi',
  '      exit 0',
  '    fi',
  '    if [ -n "${STUB_PROD_CONTAINER_LINE:-}" ]; then',
  '      printf \'%s\\n\' "$STUB_PROD_CONTAINER_LINE"',
  '    fi',
  '    exit 0',
  '    ;;',
  '  volume)',
  '    exit 0',
  '    ;;',
  '  inspect)',
  '    if [[ "$*" == *"State.Health"* ]]; then',
  '      echo "healthy"',
  '      exit 0',
  '    fi',
  '    if [[ "$*" == *"State.Running"* ]]; then',
  '      if [ "${STUB_NOT_RUNNING:-0}" = 1 ] && [ -f "$STUB_TMP/falha_up" ]; then echo false; else echo true; fi',
  '      exit 0',
  '    fi',
  '    if [[ "$*" == *"State.ExitCode"* ]]; then',
  '      echo "${STUB_MIGRATE_EXIT:-0}"',
  '      exit 0',
  '    fi',
  '    if [[ "$*" == *"State.StartedAt"* ]]; then',
  '      echo "2026-01-01T00:00:00Z"',
  '      exit 0',
  '    fi',
  '    if [[ "$*" == *"Config.Env"* ]]; then',
  '      if [ "${STUB_LEAK_SUPER_ENV:-0}" = 1 ] || { [ "${STUB_P4_LEAK:-0}" = 1 ] && [ -f "$STUB_TMP/p4" ]; }; then',
  '        grep -E \'^POSTGRES_PASSWORD=\' "$STUB_WORK_DIR/.env" || true',
  '      fi',
  '      if [[ "${!#}" == *-worker* ]] && [ -n "${STUB_WORKER_USER:-}" ]; then ar_user="$STUB_WORKER_USER"; fi',
  '      echo "DATABASE_URL=postgres://$ar_user:efemera@db:5432/finah"',
  '      exit 0',
  '    fi',
  '    if [[ "$*" == *"{{.Image}}"* ]]; then echo "$ar_img"; exit 0; fi',
  '    exit 0',
  '    ;;',
  '  run)',
  '    if [ "${STUB_OLD_HAS_ROLES:-0}" = 1 ]; then exit 0; else exit 1; fi',
  '    ;;',
  '  image)',
  '    if [ "${2:-}" = inspect ] && [[ "${3:-}" == *-app:new ]] && [ "${STUB_IMAGE_EXISTS:-0}" != 1 ]; then exit 1; fi',
  '    exit 0',
  '    ;;',
  '  tag)',
  '    # Só a volta da guarda põe a imagem anterior de volta na etiqueta no ar.',
  '    if [ "${STUB_VOLTA_RECRIA:-0}" = 1 ] && [[ "${2:-}" == *:anterior ]]; then touch "$STUB_TMP/recriado"; fi',
  '    if [[ "${2:-}" == *:anterior ]]; then',
  '      echo $((voltas + 1)) > "$STUB_TMP/voltas"',
  '      if [ "${STUB_VOLTA_P2_IMAGEM_NOVA:-0}" = 1 ] && [ "$voltas" = 3 ]; then exit 0; fi',
  '    fi',
  '    img "$2" > "$STUB_TMP/tag.novo"; mv "$STUB_TMP/tag.novo" "$STUB_TMP/tag-${3//[:\\/]/_}"',
  '    exit 0',
  '    ;;',
  '  build)',
  '    exit 0',
  '    ;;',
  '  compose)',
  '    shift',
  '    echo "host=${DOCKER_HOST:-} context=${DOCKER_CONTEXT:-}" >> "$(dirname "$0")/compose-env.log"',
  '    proj="${COMPOSE_PROJECT_NAME:-}"',
  '    pdir="$PWD"',
  '    envf=""',
  '    files=()',
  '    while [ $# -gt 0 ]; do',
  '      case "$1" in',
  '        -p) proj="$2"; shift 2 ;;',
  '        --project-directory) pdir="$2"; shift 2 ;;',
  '        -f) files+=("$2"); shift 2 ;;',
  '        --env-file) envf="$2"; shift 2 ;;',
  '        *) break ;;',
  '      esac',
  '    done',
  '    if [ "${#files[@]}" = 0 ] && [ -n "${COMPOSE_FILE:-}" ]; then IFS=: read -ra files <<<"$COMPOSE_FILE"; fi',
  '    [ -n "$envf" ] || envf="$pdir/.env"',
  '    falha=""',
  '    for f in ${files[@]+"${files[@]}"}; do',
  '      case "$f" in *falha-roles*) falha=roles ;; *falha-migrate*) falha=migrate ;; *falha-app*) falha=app ;; esac',
  '    done',
  '    base="${files[0]:-docker-compose.yml}"',
  '    [[ "$base" == /* ]] || base="$pdir/$base"',
  '    fase=compose-old',
  '    if grep -q "^# fase0" "$base" 2>/dev/null; then fase=compose-new; fi',
  '    usuario=finah',
  '    if grep -Eq "^# (fase0|papeis)" "$base" 2>/dev/null; then usuario=finah_app; fi',
  '    # roles.mjs e migrate.mjs terminaram bem: papéis no banco e, se o código a tiver, a 0013 aplicada.',
  '    migrou() {',
  '      if [ "$usuario" = finah_app ]; then echo 3 > "$STUB_TMP/papeis"; fi',
  '      if [ "$fase" = compose-new ] && [ "${STUB_FASE0_0013:-0}" = 1 ]; then touch "$STUB_TMP/m0013"; fi',
  '    }',
  '    sub="${1:-}"; shift || true',
  '    case "$sub" in',
  '      config)',
  '        if [[ "$*" == *"--services"* ]]; then',
  "          printf 'db\\nmigrate\\napp\\nworker\\nbackup\\n'",
  '          exit 0',
  '        fi',
  '        if [[ "$*" == *"--format json"* ]]; then',
  '          dbuser="$usuario"',
  '          if [ "${STUB_GUARD_ACEITA:-0}" = 1 ]; then dbuser=finah_app; fi',
  '          if [ "${STUB_GUARD_RECUSA_P2:-0}" = 1 ] && [ "$voltas" = 3 ] && [[ "$base" == *previous* ]]; then dbuser=finah; fi',
  '          # A cópia guardada passa, mas o Compose que ficou depois da 1ª volta não usa o finah_app: a guarda sai com 3.',
  '          if [ "${STUB_GUARD_SAIDA_3:-0}" = 1 ] && [ "$voltas" = 1 ] && [[ "$base" != *previous* ]]; then dbuser=finah; fi',
  '          dbenv="\\"environment\\":{\\"DATABASE_URL\\":\\"postgres://$dbuser:x@db:5432/finah\\"}"',
  '          # Como o Compose real: variável do ambiente do processo vence o --env-file.',
  '          bdir="${BACKUP_DIR:-$(grep -E "^BACKUP_DIR=" "$envf" | cut -d= -f2-)}"',
  '          rdir="${RCLONE_CONFIG_DIR:-$(grep -E "^RCLONE_CONFIG_DIR=" "$envf" | cut -d= -f2-)}"',
  '          extra=""',
  '          if [ "${STUB_CFG_BAD_MOUNT:-0}" = 1 ]; then bdir=/opt/finah/backups; fi',
  '          if [ -n "${COMPOSE_PROFILES:-}" ] || [ "${STUB_CFG_CADDY:-0}" = 1 ]; then',
  `            extra=',"caddy":{"ports":[{"host_ip":"0.0.0.0","target":80,"published":"80"}]}'`,
  '          fi',
  '          appport=13000',
  '          dbport=15432',
  '          if [ "${STUB_CFG_BAD_PORT:-0}" = 1 ]; then appport=3000; fi',
  '          if [ "${STUB_CFG_SWAP_PORTS:-0}" = 1 ]; then appport=15432; dbport=13000; fi',
  '          vols=\'"pgdata":{"name":"\'"$proj"\'_pgdata"}\'',
  '          nets=\'"default":{"name":"\'"$proj"\'_default"}\'',
  '          case "${STUB_CFG_RECURSO:-}" in',
  '            volume_externo) vols=\'"pgdata":{"name":"\'"$proj"\'_pgdata","external":true}\' ;;',
  '            volume_nome_fixo) vols=\'"pgdata":{"name":"finah_pgdata"}\' ;;',
  '            rede_externa) nets=\'"default":{"name":"\'"$proj"\'_default","external":true}\' ;;',
  '            rede_nome_fixo) nets=\'"default":{"name":"finah_default"}\' ;;',
  '          esac',
  '          appx=""',
  '          if [ "${STUB_CFG_HOST_NET:-0}" = 1 ]; then appx=\'"network_mode":"host",\'; fi',
  '          if [ "${STUB_CFG_PRIVILEGED:-0}" = 1 ]; then appx=\'"privileged":true,\'; fi',
  '          if [ "${STUB_CFG_SOCK:-0}" = 1 ]; then appx=\'"volumes":[{"type":"bind","source":"/var/run/docker.sock","target":"/var/run/docker.sock"}],\'; fi',
  '          printf \'{"name":"%s","volumes":{%s},"networks":{%s},"services":{"app":{%s%s,"ports":[{"host_ip":"127.0.0.1","target":3000,"published":"%s"}]},"db":{"ports":[{"host_ip":"127.0.0.1","target":5432,"published":"%s"}]},"migrate":{},"worker":{%s},"backup":{"environment":{"RCLONE_REMOTE":""},"volumes":[{"type":"bind","source":"%s","target":"/backups"},{"type":"bind","source":"%s","target":"/config/rclone"},{"type":"volume","source":"ops_status","target":"/ops-status"}]}%s}}\\n\' "$proj" "$vols" "$nets" "$appx" "$dbenv" "$appport" "$dbport" "$dbenv" "$bdir" "$rdir" "$extra"',
  '          exit 0',
  '        fi',
  '        cat <<CFG',
  'name: ${proj}',
  'services:',
  '  app:',
  '    ports:',
  '      - mode: ingress',
  '        host_ip: 127.0.0.1',
  '        target: 3000',
  '        published: "13000"',
  '  db:',
  '    ports:',
  '      - mode: ingress',
  '        host_ip: 127.0.0.1',
  '        target: 5432',
  '        published: "15432"',
  '  backup:',
  '    environment:',
  '      RCLONE_REMOTE: ""',
  'CFG',
  '        ;;',
  '      up)',
  '        # Só o banco (publicar.sh): nada muda.',
  '        if [[ " $* " == *" --no-recreate "* ]]; then exit 0; fi',
  '        rm -f "$STUB_TMP/falha_up"',
  '        # Só banco e backup (passo 1, antes de restaurar o dump): app e worker ainda não existem.',
  '        if [[ " $* " == *" db backup" ]]; then exit 0; fi',
  '        if [[ " $* " != *" --no-deps "* ]]; then migrou; fi',
  '        # app e worker: contêineres novos quando o acesso, a imagem ou a versão do Compose muda, como no Compose real.',
  '        if [ "${STUB_VOLTA_P2_NAO_TROCA:-0}" = 1 ] && [ "$voltas" = 4 ] && [ "$fase" = compose-old ]; then exit 0; fi',
  '        rm -f "$STUB_TMP/quebrado"',
  '        if [ "$falha" = app ]; then touch "$STUB_TMP/quebrado"; fi',
  '        novo="$usuario $(img "$(grep -E "^FINAH_IMAGE=" "$envf" | cut -d= -f2-)") $fase $falha"',
  '        if [ "$novo" != "$(cat "$STUB_TMP/no-ar" 2>/dev/null || true)" ]; then',
  '          echo "$novo" > "$STUB_TMP/no-ar"',
  '          echo "x$(cat "$STUB_TMP/gen" 2>/dev/null || true)" > "$STUB_TMP/gen"',
  '        fi',
  '        if [ "$fase" = compose-new ]; then',
  '          if grep -q "^FINAH_IMAGE=finah:local$" "$envf"; then touch "$STUB_TMP/p4"; elif [ -f "$STUB_TMP/p4" ]; then touch "$STUB_TMP/p6"; fi',
  '        fi',
  '        echo "phase=$fase" >> "$STUB_STATE"',
  '        ;;',
  '      down)',
  '        echo "down=1" >> "$STUB_STATE"',
  '        ;;',
  '      ps)',
  '        if [[ "$*" == *"-q"* ]]; then',
  '          suffix="$(cat "$STUB_TMP/gen" 2>/dev/null || true)"',
  '          if [ -f "$STUB_TMP/recriado" ]; then suffix="${suffix}-r"; fi',
  '          echo "cid-${proj}-${!#}-${suffix}"',
  '        else',
  "          printf 'app running healthy\\ndb running healthy\\nworker running healthy\\nbackup running \\n'",
  '        fi',
  '        ;;',
  '      port)',
  '        echo "127.0.0.1:${STUB_DB_PORT:-15432}"',
  '        ;;',
  '      logs)',
  '        echo "db-1 | database system is ready to accept connections"',
  '        if [[ "$*" == *migrate* ]] && [ "${STUB_NO_GUARD:-0}" != 1 ] && [ "${STUB_OLD_HAS_ROLES:-0}" != 1 ]; then',
  '          echo "migrate-1 | [migrate] dist/roles.mjs ausente (imagem anterior): pulando papéis."',
  '        fi',
  '        if [ "${STUB_LEAK_PW_P6:-0}" = 1 ] && [ -f "$STUB_TMP/p6" ]; then',
  '          echo "migrate-1 | $(grep -E "^FINAH_PROVISIONER_DB_PASSWORD=" "$STUB_WORK_DIR/.env")"',
  '        fi',
  '        if [ "${STUB_LEAK_ROLE_LOG:-0}" = 1 ]; then',
  '          echo "db-1 | STATEMENT: CREATE ROLE finah_app PASSWORD \'segredo\'"',
  '        fi',
  '        ;;',
  '      run)',
  '        if [ "${!#}" = migrate ]; then',
  '          echo "migrate-1 | [migrate] ensaio"',
  '          if { [ "$falha" = roles ] && [ "${STUB_4B1_MIGRATE_OK:-0}" != 1 ]; } || { [ "$falha" = migrate ] && [ "${STUB_4B3_MIGRATE_OK:-0}" != 1 ]; }; then',
  '            echo "falha=$falha" >> "$STUB_STATE"',
  '            touch "$STUB_TMP/falha_up"',
  '            if [ "${STUB_4B1_RECREATE:-0}" = 1 ]; then touch "$STUB_TMP/recriado"; fi',
  '            if [ "${STUB_LEAK_PW_4B1:-0}" = 1 ]; then',
  '              echo "migrate-1 | $(grep -E "^FINAH_APP_DB_PASSWORD=" "$STUB_WORK_DIR/.env")"',
  '            fi',
  '            if [ "$falha" = migrate ]; then echo 3 > "$STUB_TMP/papeis"; fi',
  '            exit 1',
  '          fi',
  '          migrou',
  '          exit 0',
  '        fi',
  '        if [[ "$*" == *"test -f /app/dist/seed.mjs"* ]]; then',
  '          [ "${STUB_SEED_REMOVED:-0}" = 1 ] && exit 1 || exit 0',
  '        fi',
  '        if [[ "$*" == *"dist/seed.mjs"* ]]; then',
  '          [ "${STUB_SEED_ALLOWS_PROD:-0}" = 1 ] && exit 0 || { echo "seed recusado em producao" >&2; exit 1; }',
  '        fi',
  '        ;;',
  '      exec)',
  '        pguser=""',
  '        while [ $# -gt 0 ]; do',
  '          case "$1" in',
  '            -T) shift ;;',
  '            -e)',
  '              case "$2" in PGUSER=*) pguser="${2#PGUSER=}" ;; esac',
  '              shift 2',
  '              ;;',
  '            *) break ;;',
  '          esac',
  '        done',
  '        svc="${1:-}"; shift || true',
  '        cmd="${1:-}"; shift || true',
  '        if [ "$svc" = db ]; then',
  '          echo "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2"',
  '          exit 0',
  '        fi',
  '        if [ "$svc" = app ] && [ "$cmd" = node ]; then',
  "          printf '%s' '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA'",
  '          exit 0',
  '        fi',
  '        if [ "$svc" = backup ] && [ "$cmd" = sh ]; then',
  '          cat >/dev/null',
  '          exit 0',
  '        fi',
  '        if [ "$svc" = backup ] && [ "$cmd" = backup.sh ]; then',
  '          echo "[backup] ok"',
  '          exit 0',
  '        fi',
  '        if [ "$svc" = backup ] && [ "$cmd" = ensaio.sh ]; then',
  '          echo "[ensaio] saldos: 2 conferidos, passou"',
  '          exit 0',
  '        fi',
  '        if [ "$svc" = backup ] && [ "$cmd" = psql ]; then',
  '          sql=""',
  '          prev=""',
  '          for a in "$@"; do',
  '            if [ "$prev" = "-c" ]; then sql="$a"; fi',
  '            prev="$a"',
  '          done',
  '          if [ -z "$sql" ]; then',
  '            sql="$(cat)"',
  '          fi',
  '          if [ "$pguser" = finah_app ]; then',
  '            if [ "${STUB_PSQL_AUTHFAIL:-0}" = 1 ]; then',
  '              echo "FATAL: password authentication failed" >&2',
  '              exit 2',
  '            fi',
  '            if grep -Eqi \'^(create table|drop table|update public\\.audit_log|delete from public\\.audit_log)\' <<<"$sql"; then',
  '              case "$sql" in',
  '                create*) alvo="permission denied for schema public" ;;',
  '                drop*) alvo="must be owner of table transactions" ;;',
  '                *) alvo="permission denied for table audit_log" ;;',
  '              esac',
  '              if [ "${STUB_PSQL_OUTRA_RECUSA:-0}" = 1 ]; then alvo="permission denied for schema outro"; fi',
  '              echo "ERROR:  $alvo" >&2',
  '              exit 1',
  '            fi',
  '            if grep -qi \'insert into public.users\' <<<"$sql"; then',
  '              echo "00000000-0000-4000-8000-000000000001"',
  '              exit 0',
  '            fi',
  '            if grep -qi \'insert into public.transactions\' <<<"$sql"; then',
  '              echo "ok"',
  '              exit 0',
  '            fi',
  '          fi',
  '          if grep -q aclexplode <<<"$sql"; then',
  '            echo "papel finah_app login=true super=false"',
  '            echo "permissao relacao public.transactions r finah_app SELECT repassa=false"',
  '            if [ ! -f "$STUB_TMP/m0013" ] && [ "${STUB_PARTE_COM_0013:-0}" != 1 ] || [ "${STUB_BOT_TIPO_FICA:-0}" = 1 ]; then',
  '              echo "dono relacao public.bot_messages r finah_provisioner"',
  '              echo "permissao tipo public.bot_message_type PUBLIC USAGE repassa=false"',
  '            fi',
  '            # STUB_ACESSO_MUDA=<voltas da guarda já feitas>: daí em diante o banco tem uma permissão a mais.',
  '            if [ -n "${STUB_ACESSO_MUDA:-}" ] && [ "$voltas" -ge "$STUB_ACESSO_MUDA" ] && { [ "$voltas" -gt 0 ] || [ -f "$STUB_TMP/falha_up" ]; }; then',
  '              echo "permissao relacao public.audit_log r finah_app DELETE repassa=false"',
  '            fi',
  '            if [ "${STUB_P6_ACESSO_MUDA:-0}" = 1 ] && [ -f "$STUB_TMP/p6" ]; then',
  '              echo "permissao relacao public.audit_log r finah_app UPDATE repassa=false"',
  '            fi',
  '            exit 0',
  '          fi',
  '          if grep -qi \'pg_catalog\\.pg_class\' <<<"$sql"; then',
  '            tx=42; audit=7',
  '            if [ "$fase" = compose-new ] && [ "${STUB_COUNT_MISMATCH:-0}" = 1 ]; then tx=999; fi',
  '            if [ "${STUB_P6_COUNT_MISMATCH:-0}" = 1 ] && [ -f "$STUB_TMP/p6" ]; then tx=43; fi',
  '            if [ "${STUB_P6_AUDIT_DROP:-0}" = 1 ] && [ -f "$STUB_TMP/p6" ]; then audit=3; fi',
  '            mig=13; bm="public.bot_messages ${STUB_BOT_LINHAS:-0}\\n"; usr="public.users 2\\n"',
  '            if [ "${STUB_PARTE_COM_0013:-0}" = 1 ]; then mig=14; bm=""; fi',
  '            if [ "$fase" = compose-new ]; then',
  '              if [ "${STUB_FASE0_0013:-0}" = 1 ]; then mig=14; bm=""; fi',
  '              if [ "${STUB_BOT_FICA:-0}" = 1 ]; then bm="public.bot_messages ${STUB_BOT_LINHAS:-0}\\n"; fi',
  '              if [ "${STUB_BOT_SOME:-0}" = 1 ]; then bm=""; fi',
  '              if [ "${STUB_MIG_PULADA:-0}" = 1 ]; then mig=13; fi',
  '              if [ "${STUB_OUTRA_SOME:-0}" = 1 ]; then usr=""; fi',
  '              if [ "${STUB_BOT_MUDA:-0}" = 1 ]; then bm="public.bot_messages 5\\n"; fi',
  '            fi',
  '            printf "drizzle.__drizzle_migrations %s\\n${bm}public.audit_log %s\\npublic.transactions %s\\n${usr}" "$mig" "$audit" "$tx"',
  '            exit 0',
  '          fi',
  '          if grep -qi \'finah\\.data_corte\' <<<"$sql"; then',
  '            if [ "${STUB_P6_HASH_MISMATCH:-0}" = 1 ] && [ -f "$STUB_TMP/p6" ]; then',
  "              printf 'conta 111 987654322 MARCADOR-NOME-REAL\\ncarteira 222 50000\\n'",
  '            else',
  "              printf 'conta 111 987654321 MARCADOR-NOME-REAL\\ncarteira 222 50000\\n'",
  '            fi',
  '            exit 0',
  '          fi',
  '          if grep -qi \'select count(\\*) from pg_roles\' <<<"$sql"; then',
  '            if [ "${STUB_ROLES_APPEAR:-0}" = 1 ] && [ -f "$STUB_TMP/falha_up" ]; then echo 3; exit 0; fi',
  '            if [ -n "${STUB_PAPEIS:-}" ]; then echo "$STUB_PAPEIS"; else cat "$STUB_TMP/papeis" 2>/dev/null || echo 0; fi',
  '            exit 0',
  '          fi',
  '          if grep -qi \'from pg_roles\' <<<"$sql"; then',
  '            if [ "${STUB_APP_SUPER:-0}" = 1 ]; then',
  "              printf 'finah_admin|false|false|false|false|false|false\\nfinah_app|true|true|false|false|false|false\\nfinah_provisioner|true|false|true|false|false|false\\n'",
  '            else',
  "              printf 'finah_admin|false|false|false|false|false|false\\nfinah_app|true|false|false|false|false|false\\nfinah_provisioner|true|false|true|false|false|false\\n'",
  '            fi',
  '            exit 0',
  '          fi',
  '          if grep -qi "has_database_privilege(\'public\'" <<<"$sql" || grep -qi "has_database_privilege(\'finah_admin\'" <<<"$sql"; then',
  '            echo "f"',
  '            exit 0',
  '          fi',
  '          if grep -qi \'from pg_namespace.*pgboss\' <<<"$sql"; then',
  '            echo "finah_app"',
  '            exit 0',
  '          fi',
  '          if grep -qi \'finah_provisioner\' <<<"$sql" && grep -qi \'relowner\' <<<"$sql"; then',
  '            echo "${STUB_DONOS_ERRADOS:-0}"',
  '            exit 0',
  '          fi',
  '          if grep -qi \'role_table_grants\' <<<"$sql" || grep -qi \'relowner\' <<<"$sql"; then',
  '            echo "0"',
  '            exit 0',
  '          fi',
  '          if grep -qi \'from pg_stat_activity\' <<<"$sql" && ! grep -q application_name <<<"$sql"; then',
  '            printf "%s|3\\n" "$ar_user" ${STUB_CONEXAO_EXTRA:+"$STUB_CONEXAO_EXTRA"}',
  '            exit 0',
  '          fi',
  '          if grep -qi \'from pg_stat_activity\' <<<"$sql"; then',
  "            printf 'finah_app|finah-app|2\\nfinah_app|pg-boss|1\\n'",
  '            exit 0',
  '          fi',
  '          if grep -qi \'show password_encryption\' <<<"$sql"; then',
  '            echo "scram-sha-256"',
  '            exit 0',
  '          fi',
  '          if grep -qi \'show log_statement\' <<<"$sql"; then',
  '            echo "none"',
  '            exit 0',
  '          fi',
  '        fi',
  '        ;;',
  '    esac',
  '    ;;',
  'esac',
].join('\n');

const CURL_STUB = [
  'set -euo pipefail',
  'out=""',
  'write_fmt=""',
  'url=""',
  'has_code=0',
  'use_jar=0',
  'for ((i=1; i<=$#; i++)); do',
  '  arg="${!i}"',
  '  case "$arg" in',
  '    -o) i=$((i+1)); out="${!i}" ;;',
  '    -w) i=$((i+1)); write_fmt="${!i}" ;;',
  '    -b) i=$((i+1)); use_jar=1 ;;',
  '    --data-urlencode)',
  '      i=$((i+1))',
  '      if [[ "${!i}" == code=* ]]; then has_code=1; fi',
  '      ;;',
  '    http://*|https://*) url="$arg" ;;',
  '  esac',
  'done',
  '',
  'cookie_state="$STUB_TMP/curl-authed"',
  'body=""',
  'code="200"',
  '',
  'case "$url" in',
  '  */api/health)',
  '    body=\'{"ok":true}\'',
  '    code="200"',
  '    if [ -f "$STUB_TMP/quebrado" ]; then code="503"; fi',
  '    ;;',
  '  */api/health/ops)',
  '    body=\'{"ok":true,"worker":{"ok":true},"jobs":{"ok":true,"status":"ok"},"backup":{"ok":true,"status":"ok"},"restore":{"ok":true,"status":"ok"}}\'',
  '    code="200"',
  '    ;;',
  '  */api/auth/csrf)',
  '    rm -f "$cookie_state"',
  '    body=\'{"csrfToken":"csrf-ensaio-f0"}\'',
  '    code="200"',
  '    ;;',
  '  */api/auth/callback/credentials)',
  '    if [ "$has_code" = 1 ]; then',
  '      echo 1 > "$cookie_state"',
  '    else',
  '      rm -f "$cookie_state"',
  '    fi',
  '    body=""',
  '    code="200"',
  '    ;;',
  '  */api/auth/session)',
  '    if [ "$use_jar" = 1 ] && [ -f "$cookie_state" ]; then',
  '      body=\'{"user":{"name":"Ensaio F0"}}\'',
  '    else',
  "      body='{}'",
  '    fi',
  '    code="200"',
  '    ;;',
  '  */lancamentos|*/)',
  '    if [ "$use_jar" = 1 ] && [ -f "$cookie_state" ]; then code="200"; else code="307"; fi',
  '    body="ok"',
  '    ;;',
  'esac',
  '',
  'if [ -n "$out" ]; then',
  '  printf \'%s\' "$body" > "$out"',
  'else',
  '  printf \'%s\' "$body"',
  'fi',
  'if [ -n "$write_fmt" ]; then',
  '  printf \'%s\' "$write_fmt" | sed "s/%{http_code}/$code/g"',
  'fi',
].join('\n');

const SS_STUB = [
  "printf 'LISTEN 0 4096 0.0.0.0:443 0.0.0.0:*\\n'",
  "printf 'LISTEN 0 4096 10.99.88.77:22 0.0.0.0:*\\n'",
  "printf 'LISTEN 0 4096 127.0.0.1:3000 0.0.0.0:*\\n'",
  "printf 'LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:*\\n'",
].join('\n');

// Diário de migrações da fase 0 (só a contagem de entradas importa para o ensaio).
function escreveDiario(n: number) {
  mkdirSync(join(NEW_DIR, 'drizzle', 'meta'), { recursive: true });
  const entries = Array.from({ length: n }, (_, idx) => ({ idx, tag: `${String(idx).padStart(4, '0')}_x` }));
  writeFileSync(
    join(NEW_DIR, 'drizzle', 'meta', '_journal.json'),
    JSON.stringify({ version: '7', entries }, null, 2),
  );
}

beforeEach(() => {
  T = mkdtempSync(join(tmpdir(), 'finah-ensaio-f0-test-'));
  PROD_DIR = join(T, 'prod');
  NEW_DIR = join(T, 'fase0');
  WORK_DIR = join(T, 'work');
  BIN_DIR = join(T, 'bin');
  LOG_FILE = join(T, 'calls.log');
  NGINX_CONF = join(T, 'nginx-finah.conf');
  mkdirSync(join(PROD_DIR, 'backups', 'daily'), { recursive: true });
  mkdirSync(NEW_DIR, { recursive: true });
  mkdirSync(BIN_DIR, { recursive: true });
  writeFileSync(join(PROD_DIR, 'docker-compose.yml'), COMPOSE_BASE);
  writeFileSync(join(NEW_DIR, 'docker-compose.yml'), COMPOSE_FASE0);
  mkdirSync(join(NEW_DIR, 'scripts'));
  escreveDiario(13);
  for (const f of ['publicar.sh', 'deploy-guard.sh']) {
    copyFileSync(join(ROOT, 'scripts', f), join(NEW_DIR, 'scripts', f));
  }
  writeFileSync(join(PROD_DIR, '.env'), 'APP_PORT=3000\nDB_PORT=5432\n');
  DUMP_FILE = join(PROD_DIR, 'backups', 'daily', 'finah-20261211-030000.dump');
  writeFileSync(DUMP_FILE, 'PGDMP-fake');
  writeFileSync(NGINX_CONF, 'server { listen 443 ssl; }\n');
  writeFileSync(LOG_FILE, '');
  writeStub('docker', DOCKER_STUB);
  writeStub('curl', CURL_STUB);
  writeStub('ss', SS_STUB);
});

afterEach(() => {
  rmSync(T, { recursive: true, force: true });
});

// TEST_SEM_DUMP=1 roda sem --dump.
function runEnsaio(args: string[] = [], env: Record<string, string> = {}) {
  const stubVars: Record<string, string> = {
    STUB_LOG: LOG_FILE,
    STUB_STATE: join(T, 'state.log'),
    STUB_TMP: T,
    STUB_WORK_DIR: WORK_DIR,
    ...Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('STUB_'))),
  };
  writeFileSync(
    join(BIN_DIR, 'stub.env'),
    Object.entries(stubVars)
      .map(([k, v]) => `export ${k}='${v.replace(/'/g, `'\\''`)}'`)
      .join('\n') + '\n',
  );
  const res = spawnSync(
    'bash',
    [
      SCRIPT,
      '--prod-dir',
      PROD_DIR,
      '--new-dir',
      NEW_DIR,
      '--work-dir',
      WORK_DIR,
      '--nginx-conf',
      NGINX_CONF,
      '--old-image',
      'finah:local',
      ...(env.TEST_SEM_DUMP === '1' ? [] : ['--dump', DUMP_FILE]),
      ...(env.TEST_BUILD === '1' ? [] : ['--new-image', 'finah-f0:test', '--skip-build']),
      ...args,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${BIN_DIR}:${process.env.PATH}`,
        COMPOSE_PROJECT_NAME: '',
        ENS_PROJECT: '',
        WAIT_TRIES: '2',
        WAIT_SLEEP: '0',
        STUB_LOG: LOG_FILE,
        STUB_STATE: join(T, 'state.log'),
        STUB_TMP: T,
        STUB_WORK_DIR: WORK_DIR,
        ...env,
      },
    },
  );
  const calls = existsSync(LOG_FILE) ? readFileSync(LOG_FILE, 'utf8') : '';
  return {
    code: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    out: `${res.stdout}${res.stderr}`,
    calls,
  };
}

function expectNoWrites(calls: string) {
  expect(existsSync(WORK_DIR)).toBe(false);
  expect(calls).not.toMatch(/docker (compose|build|tag|image|volume)/);
}

describe('trava contra produção (para antes de qualquer escrita)', () => {
  it.each([
    ['--project finah', ['--project', 'finah'], {}],
    ['--project FINAH (maiúsculas)', ['--project', 'FINAH'], {}],
    ['--project finah-dev', ['--project', 'finah-dev'], {}],
    ['COMPOSE_PROJECT_NAME=finah', [], { COMPOSE_PROJECT_NAME: 'finah' }],
    ['--app-port 3000', ['--app-port', '3000'], {}],
    ['--db-port 5432', ['--db-port', '5432'], {}],
    ['--db-port 5433', ['--db-port', '5433'], {}],
    ['--app-port 3001', ['--app-port', '3001'], {}],
    ['--app-port 443', ['--app-port', '443'], {}],
  ])('recusa %s antes de criar arquivos ou chamar docker compose', (_, args, env) => {
    const r = runEnsaio(args, env);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('TRAVA:');
    expectNoWrites(r.calls);
  });

  it('recusa projeto que coincide com name: customizado do docker-compose.yml de produção', () => {
    writeFileSync(
      join(PROD_DIR, 'docker-compose.yml'),
      COMPOSE_BASE.replace('name: finah', 'name: finah_real'),
    );
    const r = runEnsaio(['--project', 'finah_real']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('name: do docker-compose.yml de produção');
    expectNoWrites(r.calls);
  });

  it('recusa projeto de contêiner ativo cuja pasta de trabalho é a produção', () => {
    const r = runEnsaio(['--project', 'meu-finah-prod'], {
      STUB_PROD_CONTAINER_LINE: `abc123\tmeu-finah-prod\t${PROD_DIR}`,
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('contêiner ativo da produção');
    expectNoWrites(r.calls);
  });

  it('recusa projeto que já possui contêineres existentes no Docker', () => {
    const r = runEnsaio(['--project', 'finah-ensaio-ocupado'], {
      STUB_EXISTING_PROJECT: 'finah-ensaio-ocupado',
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('já possui contêineres existentes');
    expectNoWrites(r.calls);
  });

  it('recusa work-dir apontando para a pasta de produção ou subpasta dela', () => {
    const inside = join(PROD_DIR, 'tmp-ensaio');
    const r = runEnsaio(['--work-dir', inside]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('pasta de produção');
    expect(existsSync(inside)).toBe(false);
    expect(r.calls).not.toMatch(/docker compose/);
  });

  it('recusa pasta de backups apontando para os backups da produção', () => {
    const r = runEnsaio([], { ENS_BACKUP_DIR: join(PROD_DIR, 'backups') });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('backups do ensaio');
    expectNoWrites(r.calls);
  });

  it('recusa work-dir que já existe e não apaga o que há nele', () => {
    const existente = join(T, 'srv');
    mkdirSync(existente);
    writeFileSync(join(existente, 'importante.txt'), 'nao apagar');
    const r = runEnsaio(['--work-dir', existente]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('work-dir já existe');
    expect(readFileSync(join(existente, 'importante.txt'), 'utf8')).toBe('nao apagar');
    expect(r.calls).not.toMatch(/docker (compose|build|tag|image|volume)/);
  });

  it('recusa work-dir cuja pasta pai não existe', () => {
    const r = runEnsaio(['--work-dir', join(T, 'nao-existe', 'work')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('pasta pai do work-dir');
  });

  it('recusa nome reservado mesmo quando o name: da produção é outro', () => {
    writeFileSync(
      join(PROD_DIR, 'docker-compose.yml'),
      COMPOSE_BASE.replace('name: finah', 'name: finah_real'),
    );
    const r = runEnsaio(['--project', 'finah']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('projeto reservado/produção');
    expectNoWrites(r.calls);
  });

  it.each([
    ['--new-image finah:local', ['--new-image', 'finah:local'], {}],
    ['--new-image finah:previous', ['--new-image', 'finah:previous'], {}],
    ['ENS_NEW_BACKUP_IMAGE=finah-backup:local', [], { ENS_NEW_BACKUP_IMAGE: 'finah-backup:local' }],
    ['ENS_OLD_BACKUP_IMAGE sem o prefixo do projeto', [], { ENS_OLD_BACKUP_IMAGE: 'outra-imagem:old' }],
  ])('recusa etiqueta de imagem da produção: %s', (_, args, env) => {
    const r = runEnsaio(args, env);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/etiqueta de imagem reservada|imagem de backup do ensaio deve começar/);
    expectNoWrites(r.calls);
  });

  it('recusa --new-image igual à FINAH_IMAGE do .env da produção', () => {
    writeFileSync(
      join(PROD_DIR, '.env'),
      'APP_PORT=3000\nDB_PORT=5432\nFINAH_IMAGE=meu-registro/finah:2026\n',
    );
    const r = runEnsaio(['--new-image', 'meu-registro/finah:2026']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('etiqueta de imagem reservada');
    expectNoWrites(r.calls);
  });

  it('falha se a imagem padrão do ensaio já existe (sobra de execução anterior)', () => {
    const r = runEnsaio([], { STUB_IMAGE_EXISTS: '1', TEST_BUILD: '1' });
    expect(r.code).not.toBe(0);
    expect(r.stdout + r.stderr).toContain('imagem do ensaio já existe');
  });

  it('recusa --db-port 5433 mesmo sem DB_PORT no .env da produção', () => {
    writeFileSync(join(PROD_DIR, '.env'), 'FOO=bar\n');
    const r = runEnsaio(['--db-port', '5433']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('TRAVA:');
  });

  it.each([
    ['--app-port', '5432'],
    ['--app-port', '5433'],
    ['--db-port', '5432'],
    ['--db-port', '5433'],
  ])('recusa %s %s como porta reservada, sem portas no .env da produção', (opcao, porta) => {
    writeFileSync(join(PROD_DIR, '.env'), 'FOO=bar\n');
    const r = runEnsaio([opcao, porta]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('reservada/produção');
    expectNoWrites(r.calls);
  });

  // `join` resolveria o `..`: o caminho é montado como texto, como o operador digitaria.
  it.each([
    ['ENS_BACKUP_DIR', (p: string) => [[], { ENS_BACKUP_DIR: p }] as const],
    ['--work-dir', (p: string) => [['--work-dir', p], {}] as const],
  ])('recusa %s com .. que aponta para pasta existente, e não a apaga', (_nome, monta) => {
    const existente = join(T, 'importante');
    mkdirSync(existente);
    writeFileSync(join(existente, 'arquivo'), 'x');
    const [args, env] = monta(`${T}/naoexiste/../importante`);
    const r = runEnsaio([...args], env);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("não pode ter '..'");
    expect(existsSync(join(existente, 'arquivo'))).toBe(true);
    expectNoWrites(r.calls);
  });

  it('recusa pasta de backups sem pasta pai', () => {
    const r = runEnsaio([], { ENS_BACKUP_DIR: join(T, 'sem-pai', 'bk') });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('pasta pai');
    expectNoWrites(r.calls);
  });

  it('não apaga a pasta de backups que não conseguiu criar', () => {
    const alvo = join(T, 'bk-de-outro');
    const real = spawnSync('bash', ['-c', 'command -v mkdir'], { encoding: 'utf8' }).stdout.trim();
    // Outro processo cria a pasta entre a trava e o mkdir do script.
    writeStub(
      'mkdir',
      `if [ "$*" = '${alvo}' ]; then ${real} '${alvo}'; echo x > '${alvo}/arquivo'; exit 1; fi\nexec ${real} "$@"`,
    );
    const r = runEnsaio([], { ENS_BACKUP_DIR: alvo });
    expect(r.code).toBe(1);
    expect(r.out).toContain('não foi possível criar a pasta de backups');
    expect(existsSync(join(alvo, 'arquivo'))).toBe(true);
  });

  it('recusa pasta de backups que já existe', () => {
    const existente = join(T, 'bk-existente');
    mkdirSync(existente);
    const r = runEnsaio([], { ENS_BACKUP_DIR: existente });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('já existe');
    expectNoWrites(r.calls);
  });

  it('recusa pasta de backups dentro do BACKUP_DIR real do .env da produção', () => {
    const real = join(T, 'bk-real');
    mkdirSync(real);
    writeFileSync(join(PROD_DIR, '.env'), `APP_PORT=3000\nDB_PORT=5432\nBACKUP_DIR=${real}\n`);
    const r = runEnsaio([], { ENS_BACKUP_DIR: join(real, 'ensaio') });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('BACKUP_DIR da produção');
    expectNoWrites(r.calls);
  });

  it('recusa porta que colide com APP_PORT/DB_PORT definidos no .env da produção', () => {
    writeFileSync(join(PROD_DIR, '.env'), 'APP_PORT=13050\nDB_PORT=15450\n');
    const r = runEnsaio(['--app-port', '13050']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('APP_PORT da produção');
    expectNoWrites(r.calls);
  });

  it('recusa projeto sem "ensaio" no nome', () => {
    const r = runEnsaio(['--project', 'finah-copia']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("precisa conter 'ensaio'");
    expectNoWrites(r.calls);
  });

  it('recusa --new-dir sem os scripts da publicação', () => {
    rmSync(join(NEW_DIR, 'scripts', 'publicar.sh'));
    const r = runEnsaio();
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('sem scripts/publicar.sh');
    expectNoWrites(r.calls);
  });

  it.each(['publicar.sh', 'deploy-guard.sh'])('recusa --new-dir com %s sem o modo ensaio', (f) => {
    writeFileSync(join(NEW_DIR, 'scripts', f), '#!/usr/bin/env bash\n');
    const r = runEnsaio();
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('sem scripts/publicar.sh');
    expectNoWrites(r.calls);
  });

  it('recusa se o dump de origem não existir', () => {
    rmSync(DUMP_FILE);
    const r = runEnsaio();
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('dump de origem');
    expectNoWrites(r.calls);
  });

  it('recusa sem --dump, mesmo com cópia em backups/daily, e diz o que informar (EDU-181)', () => {
    const r = runEnsaio([], { TEST_SEM_DUMP: '1' });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('TRAVA: informe --dump <arquivo>');
    expect(r.stderr).toContain('não escolhe sozinho');
    expectNoWrites(r.calls);
  });

  it('recusa sem --dump, mesmo com DUMP_FILE na sessão apontando para uma cópia que existe (EDU-181)', () => {
    expect(existsSync(DUMP_FILE)).toBe(true);
    const r = runEnsaio([], { TEST_SEM_DUMP: '1', DUMP_FILE });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('TRAVA: informe --dump <arquivo>');
    expectNoWrites(r.calls);
  });
});

describe('fluxo completo do ensaio, provas da Cibersecurity e higiene da saída', () => {
  it('usa a cópia indicada em --dump, não a mais nova de backups/daily (EDU-181)', () => {
    const indicada = join(T, 'copia-indicada.dump');
    writeFileSync(indicada, 'PGDMP-indicada');
    // A cópia de trabalho some na limpeza; este cp guarda o que o script copiou.
    const real = spawnSync('bash', ['-c', 'command -v cp'], { encoding: 'utf8' }).stdout.trim();
    writeStub(
      'cp',
      `${real} "$@" || exit 1\ncase "\${!#}" in */origem.dump) ${real} "\${!#}" '${join(T, 'usada')}' ;; esac`,
    );
    const r = runEnsaio(['--dump', indicada]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(T, 'usada'), 'utf8')).toBe('PGDMP-indicada');
    expect(readFileSync(indicada, 'utf8')).toBe('PGDMP-indicada');
  });

  it('executa passos 1 a 7, coleta as provas, mede voltas, limpa tudo e não vaza valores/nomes/IPs', () => {
    const r = runEnsaio();
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('trava_producao: pass');
    expect(r.stdout).toContain('passo 1 (versao atual): pass');
    expect(r.stdout).toContain('contagens_tabelas: igual');
    expect(r.stdout).toContain('hash_totais: igual');
    expect(r.stdout).toContain('prova_2_pg_roles: pass');
    expect(r.stdout).toContain('prova_3_donos_permissoes: pass');
    expect(r.stdout).toContain('prova_4_pg_stat_activity: pass');
    expect(r.stdout).toContain('prova_4_env_containers: pass');
    expect(r.stdout).toContain('prova_7_senhas_logs: pass');
    expect(r.stdout).toContain('prova_8_exposicao: pass');
    expect(r.stdout).toContain('prova_9_db_seed_producao: pass (recusado)');
    expect(r.stdout).toContain('passo 2 (fase 0 + provas): pass');
    expect(r.stdout).toContain('passo 3 (login, DML, geracao, backup): pass');
    expect(r.stdout).toContain('passo4_migrate_exit: pass (exit=0)');
    expect(r.stdout).toContain('guarda_roles_ausente: sim');
    expect(r.stdout).toContain('passo4_env_app_worker: pass');
    expect(r.stdout).toContain('imagem_antiga_com_esquema_migrado: pass');
    expect(r.stdout).toContain('imagem_antiga_com_esquema_migrado_compose_antigo: pass');
    expect(r.stdout).toContain('4b.1_falha_roles_falha_fechada: pass');
    expect(r.stdout).toContain('4b.2_volta_real_pela_guarda: pass (saida_guarda=3 app_worker=intactos)');
    expect(r.stdout).toContain('4b.3_falha_migrate_e_volta: pass (migrate_exit=1');
    expect(r.stdout).toMatch(/4b\.4_falha_depois_da_troca_e_volta: pass .*tempo_volta_apos_troca_s=\d+/);
    expect(r.stdout).toContain('passo 4b (publicacao que falha e volta): pass');
    expect(r.stdout).toContain('volta_ao_superusuario_recusada: pass');
    expect(r.stdout).toContain('donos_inesperados: 0');
    expect(r.stdout).toContain('contagens_tabelas: igual (4 tabelas, sem audit_log)');
    expect(r.stdout).toContain('audit_log: pass (nao diminuiu)');
    expect(r.stdout).toMatch(/passo 4 \(volta so imagem\): pass tempo_volta_imagem_s=\d+/);
    expect(r.stdout).toMatch(/passo 5 \(volta imagem e compose\): pass tempo_volta_completa_s=\d+/);
    expect(r.stdout).toContain('passo 6 (reaplicacao fase 0): pass');
    // O passo 4b roda antes do passo 2 (banco ainda sem papéis).
    expect(r.stdout.indexOf('passo 4b:')).toBeGreaterThan(r.stdout.indexOf('passo 1 (versao atual)'));
    expect(r.stdout.indexOf('passo 4b:')).toBeLessThan(r.stdout.indexOf('passo 2:'));
    // A falha forçada de roles.mjs usa um Compose extra só no teste, nunca o .env nem os arquivos do repositório.
    expect(readFileSync(join(T, 'state.log'), 'utf8')).toContain('falha=roles\nfalha=migrate');
    // Publicação e volta do ensaio: sempre com -p do ensaio, sem nunca mexer nas etiquetas da produção.
    expect(r.calls).toContain('compose -p finah-ensaio-f0 run --rm --no-deps -T migrate');
    expect(r.calls).not.toMatch(/docker compose (up|run|down|build)/);
    expect(r.calls).not.toMatch(/docker (tag \S+|image rm -f) finah:(local|previous)$/m);
    expect(r.stdout).toContain('passo 7 (limpeza projeto separado): pass (containers=0 volumes=0)');
    expect(r.stdout).toContain('RESULTADO: PASS');

    // Pasta temporária e projeto separado apagados ao final.
    expect(existsSync(WORK_DIR)).toBe(false);
    expect(r.calls).toContain('down -v --remove-orphans');

    // Higiene da saída: nenhum valor financeiro, nome real ou IP privado do stub pode aparecer.
    expect(r.out).not.toContain('987654321');
    expect(r.out).not.toContain('MARCADOR-NOME-REAL');
    expect(r.out).not.toContain('10.99.88.77');
  });

  it('ignora BACKUP_DIR, RCLONE_CONFIG_DIR e COMPOSE_PROFILES exportados no shell (compose roda com ambiente limpo)', () => {
    const r = runEnsaio([], {
      BACKUP_DIR: '/opt/finah/backups',
      RCLONE_CONFIG_DIR: '/opt/finah/docker/backup/rclone',
      COMPOSE_PROFILES: 'vps',
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('RESULTADO: PASS');
    expect(r.calls).toContain('docker compose');
  });

  it('apaga no fim a pasta de backups informada que ele mesmo criou', () => {
    const bk = join(T, 'bk-novo');
    const r = runEnsaio([], { ENS_BACKUP_DIR: bk });
    expect(r.code).toBe(0);
    expect(existsSync(bk)).toBe(false);
  });

  it('o Compose do ensaio usa o mesmo DOCKER_HOST e DOCKER_CONTEXT do operador', () => {
    const r = runEnsaio([], { DOCKER_HOST: 'unix:///run/outro.sock', DOCKER_CONTEXT: 'outro' });
    expect(r.code).toBe(0);
    const linhas = new Set(readFileSync(join(BIN_DIR, 'compose-env.log'), 'utf8').trim().split('\n'));
    expect([...linhas]).toEqual(['host=unix:///run/outro.sock context=outro']);
  });

  it('não passa senha do ensaio como argumento do grep (apareceria no ps)', () => {
    const real = spawnSync('bash', ['-c', 'command -v grep'], { encoding: 'utf8' }).stdout.trim();
    writeStub(
      'grep',
      [
        `printf '%s\\n' "$*" >> "$STUB_TMP/grep-argv.log"`,
        `[ ! -f "$STUB_WORK_DIR/.env" ] || cp "$STUB_WORK_DIR/.env" "$STUB_TMP/env-copia"`,
        `exec ${real} "$@"`,
      ].join('\n'),
    );
    const r = runEnsaio();
    expect(r.code).toBe(0);
    const senhas = readFileSync(join(T, 'env-copia'), 'utf8').match(/(?<=PASSWORD=)\S+/g) ?? [];
    expect(senhas).toHaveLength(3);
    const argv = readFileSync(join(T, 'grep-argv.log'), 'utf8');
    for (const senha of senhas) expect(argv.includes(senha)).toBe(false);
  });

  it('o script não contém DO de DML que termina em silêncio sem conta ou categoria', () => {
    const texto = readFileSync(SCRIPT, 'utf8');
    expect(texto).toContain("raise exception 'ensaio: sem conta ou categoria");
    expect(texto).not.toMatch(/v_cat is null then\s+return;/);
  });

  it('marca guarda como n/a quando a imagem anterior já tem dist/roles.mjs', () => {
    const r = runEnsaio([], { STUB_OLD_HAS_ROLES: '1' });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('guarda_roles_ausente: n/a');
  });

  it('aceita prova 9 quando dist/seed.mjs foi removido da imagem de produção', () => {
    const r = runEnsaio([], { STUB_SEED_REMOVED: '1' });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('prova_9_db_seed_producao: pass (ausente_na_imagem)');
  });

  it('aceita as duas mudanças da migração 0013: bot_messages some e o controle de migrações cresce', () => {
    escreveDiario(14);
    const r = runEnsaio([], { STUB_FASE0_0013: '1', STUB_BOT_LINHAS: '37' });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('bot_messages: linhas_antes=37 linhas_depois=ausente');
    expect(r.stdout).toContain(
      'mudancas_esperadas: pass (migracoes=14/14, bot_messages linhas_antes=37 depois=ausente)',
    );
    expect(r.stdout).toContain('contagens_tabelas: igual (3 tabelas)');
    expect(r.stdout).toContain('hash_totais: igual');
  });

  it('continua passando com código sem a 0013 (bot_messages igual, mesma contagem de migrações)', () => {
    const r = runEnsaio([], { STUB_BOT_LINHAS: '37' });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(
      'mudancas_esperadas: pass (migracoes=13/13, bot_messages linhas_antes=37 depois=37)',
    );
    expect(r.stdout).toContain('contagens_tabelas: igual (3 tabelas)');
  });

  it('sem a 0013 no diário, bot_messages que some reprova', () => {
    const r = runEnsaio([], { STUB_BOT_SOME: '1', STUB_BOT_LINHAS: '37' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('bot_messages: linhas_antes=37 linhas_depois=ausente');
    expect(r.stderr).toContain('public.bot_messages sumiu sem a migração 0013 no diário (linhas_antes=37)');
  });

  it('com a 0013 no diário, bot_messages ainda presente reprova', () => {
    escreveDiario(14);
    const r = runEnsaio([], { STUB_FASE0_0013: '1', STUB_BOT_FICA: '1', STUB_BOT_LINHAS: '37' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('bot_messages: linhas_antes=37 linhas_depois=37');
    expect(r.stderr).toContain('public.bot_messages deveria ter sido apagada pela migração 0013');
  });

  it('reprova outra tabela que some junto com a 0013', () => {
    escreveDiario(14);
    const r = runEnsaio([], { STUB_FASE0_0013: '1', STUB_OUTRA_SOME: '1' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('contagens_tabelas: diferente');
    expect(r.stdout).toContain('dif public.users antes=2 depois=ausente');
    expect(r.stderr).toContain('contagens diferiram após aplicar fase 0');
  });

  it('reprova migração que o migrator pulou (linhas menos que as entradas do diário)', () => {
    escreveDiario(14);
    const r = runEnsaio([], { STUB_MIG_PULADA: '1', STUB_BOT_LINHAS: '37' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('bot_messages: linhas_antes=37 linhas_depois=37');
    expect(r.stderr).toContain('migrações aplicadas (13) diferem das entradas do diário da fase 0 (14)');
  });

  it('reprova controle de migrações com linha a mais do que o diário', () => {
    const r = runEnsaio([], { STUB_FASE0_0013: '1' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('migrações aplicadas (14) diferem das entradas do diário da fase 0 (13)');
  });

  it('reprova bot_messages que muda de contagem sem ser apagada (código sem a 0013)', () => {
    const r = runEnsaio([], { STUB_BOT_MUDA: '1' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('public.bot_messages mudou de 0 para 5 sem ser apagada');
  });

  describe('partindo da fase 0 (papéis já no banco, app e worker com finah_app)', () => {
    const PARTIDA = { STUB_OLD_HAS_ROLES: '1', STUB_FASE0_0013: '1' };
    beforeEach(() => {
      writeFileSync(join(PROD_DIR, 'docker-compose.yml'), COMPOSE_ATUAL_FASE0);
      escreveDiario(14);
    });

    it('descobre a partida, faz a volta de verdade, publica de novo e passa com a 0013', () => {
      const r = runEnsaio([], { ...PARTIDA, STUB_BOT_LINHAS: '37' });
      expect(r.out).toContain('RESULTADO: PASS');
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(
        'partida: fase-0 (papeis=3 app=finah_app worker=finah_app conexoes=finah_app)',
      );
      // Passo 4b: cada falha e cada volta comparada com o retrato do passo 1.
      for (const passo of ['4b.1', '4b.2', '4b.3']) {
        expect(r.stdout).toContain(`papeis_e_permissoes (passo ${passo}): igual (4 itens)`);
      }
      expect(r.stdout).toContain('papeis_e_permissoes (passo 4b.4): igual (2 itens)');
      expect(r.stdout).toContain(
        '4b.1_falha_roles_falha_fechada: pass (migrate_exit=1 papeis=iguais app_worker=intactos)',
      );
      expect(r.stdout).toContain('4b.2_volta_real_pela_guarda: pass (saida_guarda=0 app_worker=intactos)');
      // Passo 2: em vez da recusa, a volta acontece; depois a publicação é refeita e os passos seguintes continuam.
      expect(r.stdout).toMatch(
        /volta_para_a_versao_atual: pass \(saida_guarda=0\) tempo_volta_versao_atual_s=\d+/,
      );
      expect(r.stdout).toContain('publicacao_refeita: pass (migrate_exit=0)');
      expect(r.stdout).not.toContain('volta_ao_superusuario_recusada');
      expect(r.stdout).toContain('papeis_e_permissoes (passo 5): igual');
      expect(r.stdout).toContain('papeis_e_permissoes (passo 6): igual (2 itens)');
      expect(r.stdout).toContain('mudancas_esperadas: pass (migracoes=14/14, bot_messages linhas_antes=37');
      expect(r.stdout).toContain('passo 6 (reaplicacao fase 0): pass');
      // 4 voltas da guarda: 4b.2, 4b.3, 4b.4 e passo 2.
      expect(readFileSync(join(T, 'voltas'), 'utf8').trim()).toBe('4');
    });

    it('passa quando a versão atual já tem a 0013', () => {
      const r = runEnsaio([], { ...PARTIDA, STUB_PARTE_COM_0013: '1' });
      expect(r.out).toContain('RESULTADO: PASS');
      expect(r.stdout).toContain('partida: fase-0');
      expect(r.stdout).toContain('papeis_e_permissoes (passo 4b.4): igual (2 itens)');
    });

    it.each([
      [
        'papéis no banco mudados por uma publicação que falhou',
        { STUB_ACESSO_MUDA: '0' },
        'passo 4b.1: papéis',
      ],
      ['papéis no banco mudados pela volta', { STUB_ACESSO_MUDA: '1' }, 'passo 4b.2: papéis'],
      ['papéis no banco mudados na volta depois da troca', { STUB_ACESSO_MUDA: '3' }, 'passo 4b.4: papéis'],
      ['papéis no banco mudados na volta do passo 2', { STUB_ACESSO_MUDA: '4' }, 'passo 2: papéis'],
      ['papéis no banco mudados na reaplicação', { STUB_P6_ACESSO_MUDA: '1' }, 'passo 6: papéis'],
      ['tipo do bot que fica depois da 0013', { STUB_BOT_TIPO_FICA: '1' }, 'passo 4b.4: papéis'],
      [
        'volta com saída 3 (Compose sem finah_app)',
        { STUB_GUARD_SAIDA_3: '1' },
        'passo 4b.2: a volta do deploy-guard falhou (saida=3)',
      ],
      [
        'volta recusada pela guarda',
        { STUB_GUARD_RECUSA_P2: '1' },
        'passo 2: a volta do deploy-guard falhou (saida=2)',
      ],
      [
        'volta que não troca app e worker',
        { STUB_VOLTA_P2_NAO_TROCA: '1' },
        'passo 2: a volta não recriou app',
      ],
      [
        'volta que deixa a imagem nova no ar',
        { STUB_VOLTA_P2_IMAGEM_NOVA: '1' },
        'passo 2: app/worker não voltaram à imagem da versão atual',
      ],
    ])('reprova %s', (_, env, expected) => {
      const r = runEnsaio([], { ...PARTIDA, ...env });
      expect(r.code).toBe(1);
      expect(r.stdout).toContain('partida: fase-0');
      expect(r.out).toContain(expected);
      expect(r.stdout).toContain('RESULTADO: FAIL');
      expect(existsSync(WORK_DIR)).toBe(false);
    });
  });

  it.each([
    [
      'papéis no banco com app no superusuário',
      COMPOSE_BASE,
      { STUB_PAPEIS: '3' },
      'papeis=3 app=superusuario',
    ],
    ['só parte dos papéis', COMPOSE_ATUAL_FASE0, { STUB_PAPEIS: '2' }, 'papeis=2 app=finah_app'],
    ['finah_app sem papéis no banco', COMPOSE_ATUAL_FASE0, { STUB_PAPEIS: '0' }, 'papeis=0 app=finah_app'],
    ['worker no superusuário', COMPOSE_ATUAL_FASE0, { STUB_WORKER_USER: 'finah' }, 'worker=superusuario'],
    ['worker com usuário desconhecido', COMPOSE_BASE, { STUB_WORKER_USER: 'fulano' }, 'worker=outro'],
    ['credencial privilegiada no app', COMPOSE_ATUAL_FASE0, { STUB_LEAK_SUPER_ENV: '1' }, 'app=outro'],
    ['conexão do superusuário', COMPOSE_ATUAL_FASE0, { STUB_CONEXAO_EXTRA: 'finah' }, 'conexoes=misto'],
    [
      'conexão de finah_app antes da fase 0',
      COMPOSE_BASE,
      { STUB_CONEXAO_EXTRA: 'finah_app' },
      'conexoes=misto',
    ],
  ])('reprova partida mista antes de publicar: %s', (_, compose, env, expected) => {
    writeFileSync(join(PROD_DIR, 'docker-compose.yml'), compose);
    const r = runEnsaio([], env);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('partida: estado misto ou desconhecido');
    expect(r.stderr).toContain(expected);
    expect(r.out).not.toContain('fulano');
    expect(r.stdout).not.toContain('passo 4b');
    expect(r.calls).not.toContain('run --rm --no-deps -T migrate');
    expect(r.stdout).toContain('RESULTADO: FAIL');
    expect(existsSync(WORK_DIR)).toBe(false);
  });

  it('não aceita escolher a partida por opção nem por variável', () => {
    const opcao = runEnsaio(['--partida', 'fase-0']);
    expect(opcao.code).toBe(2);
    expectNoWrites(opcao.calls);
    const r = runEnsaio([], { PARTIDA: 'fase-0' });
    expect(r.stdout).toContain(
      'partida: antes-da-fase-0 (papeis=0 app=superusuario worker=superusuario conexoes=superusuario)',
    );
    expect(r.stdout).toContain('volta_ao_superusuario_recusada: pass');
    expect(r.code).toBe(0);
  });

  it('tem a marca de texto que o roteiro da publicação procura', () => {
    const texto = readFileSync(SCRIPT, 'utf8');
    expect(texto).toContain(
      "MARCA_PARTIDAS='ensaio-fase-0: partidas aceitas = antes-da-fase-0, fase-0; conhece a migracao 0013'",
    );
    expect(texto).toContain('public.bot_messages');
  });

  it.each([
    ['divergência nas contagens após fase 0', { STUB_COUNT_MISMATCH: '1' }, 'contagens_tabelas: diferente'],
    ['finah_app com rolsuper=t', { STUB_APP_SUPER: '1' }, 'prova 2 (pg_roles/CONNECT) falhou'],
    [
      'senha de superusuário no env do app',
      { STUB_LEAK_SUPER_ENV: '1' },
      'prova 4 (ambiente app/worker) falhou',
    ],
    ['CREATE ROLE ... PASSWORD no log', { STUB_LEAK_ROLE_LOG: '1' }, 'prova 7 (senhas e logs) falhou'],
    [
      'migrate com exit diferente de 0 na volta só de imagem',
      { STUB_MIGRATE_EXIT: '1' },
      'migrate não terminou com exit=0',
    ],
    [
      'publicação que passa apesar de roles.mjs quebrado',
      { STUB_4B1_MIGRATE_OK: '1' },
      'a publicação deveria falhar com roles.mjs quebrado',
    ],
    [
      'publicação que passa apesar do acesso do finah_provisioner quebrado',
      { STUB_4B3_MIGRATE_OK: '1' },
      'a publicação deveria falhar com o acesso do finah_provisioner quebrado',
    ],
    [
      'papéis criados apesar da falha do roles.mjs',
      { STUB_ROLES_APPEAR: '1' },
      'papéis apareceram apesar da falha',
    ],
    ['app/worker recriados na falha (não falhou fechado)', { STUB_4B1_RECREATE: '1' }, 'não falhou fechado'],
    [
      'app/worker parados após a falha do migrate',
      { STUB_NOT_RUNNING: '1' },
      'não está rodando depois da falha do migrate',
    ],
    [
      'volta que recria app/worker sem eles terem sido trocados',
      { STUB_VOLTA_RECRIA: '1' },
      'passo 4b.2: app/worker foram recriados',
    ],
    [
      'guarda que aceita voltar ao superusuário depois da fase 0',
      { STUB_GUARD_ACEITA: '1' },
      'a guarda deveria recusar a volta ao superusuário',
    ],
    ['dono inesperado no banco', { STUB_DONOS_ERRADOS: '1' }, 'prova 3 (donos/permissões/recusas) falhou'],
    [
      'Compose renderizado montando pasta fora da pasta do ensaio',
      { STUB_CFG_BAD_MOUNT: '1' },
      'pasta montada fora da pasta do ensaio',
    ],
    [
      'Compose renderizado com serviço fora do ensaio (caddy)',
      { STUB_CFG_CADDY: '1' },
      'servicos fora do ensaio: caddy',
    ],
    [
      'Compose renderizado publicando porta fora das portas do ensaio',
      { STUB_CFG_BAD_PORT: '1' },
      'porta publicada fora das portas do ensaio',
    ],
    [
      'Compose renderizado com volume externo',
      { STUB_CFG_RECURSO: 'volume_externo' },
      'volume de fora do projeto do ensaio: pgdata',
    ],
    [
      'Compose renderizado com volume de nome fixo',
      { STUB_CFG_RECURSO: 'volume_nome_fixo' },
      'volume de fora do projeto do ensaio: pgdata',
    ],
    [
      'Compose renderizado com rede externa',
      { STUB_CFG_RECURSO: 'rede_externa' },
      'rede de fora do projeto do ensaio: default',
    ],
    [
      'Compose renderizado com rede de nome fixo',
      { STUB_CFG_RECURSO: 'rede_nome_fixo' },
      'rede de fora do projeto do ensaio: default',
    ],
    ['serviço na rede do host', { STUB_CFG_HOST_NET: '1' }, 'network_mode não é permitido'],
    ['serviço privileged', { STUB_CFG_PRIVILEGED: '1' }, 'privileged não é permitido'],
    ['socket do Docker montado', { STUB_CFG_SOCK: '1' }, 'pasta montada fora da pasta do ensaio'],
    [
      'portas de app e db trocadas',
      { STUB_CFG_SWAP_PORTS: '1' },
      'porta publicada fora das portas do ensaio',
    ],
    ['recusa de permissão em outro objeto', { STUB_PSQL_OUTRA_RECUSA: '1' }, 'falhou por outro motivo'],
    [
      'recusa que falha por senha errada, não por permissão',
      { STUB_PSQL_AUTHFAIL: '1' },
      'falhou por outro motivo',
    ],
    [
      'credencial privilegiada em app/worker na volta só de imagem (passo 4)',
      { STUB_P4_LEAK: '1' },
      'passo 4: app recebeu credencial privilegiada',
    ],
    [
      'senha do ensaio nos logs do migrate que falhou no 4b.1',
      { STUB_LEAK_PW_4B1: '1' },
      'senha do ensaio apareceu nos logs do migrate que falhou',
    ],
    [
      'senha do ensaio nos logs depois da reaplicação do passo 6',
      { STUB_LEAK_PW_P6: '1' },
      'senha do ensaio apareceu nos logs depois da reaplicação',
    ],
    ['guarda ausente na imagem anterior', { STUB_NO_GUARD: '1' }, 'o migrate não registrou a guarda'],
    [
      'contagens do passo 6 diferentes das do passo 3',
      { STUB_P6_COUNT_MISMATCH: '1' },
      'contagens diferiram do passo 3',
    ],
    [
      'hash do passo 6 diferente do passo 3',
      { STUB_P6_HASH_MISMATCH: '1' },
      'hash de saldos/totais diferiu do passo 3',
    ],
    ['audit_log diminuindo no passo 6', { STUB_P6_AUDIT_DROP: '1' }, 'audit_log diminuiu'],
    [
      'db:seed aceitando rodar em produção',
      { STUB_SEED_ALLOWS_PROD: '1' },
      'prova 9 (db:seed em produção) falhou',
    ],
  ])('falha ao detectar %s e ainda limpa o projeto separado', (_, env, expected) => {
    const r = runEnsaio([], env);
    expect(r.code).toBe(1);
    expect(r.out).toContain(expected);
    expect(r.stdout).toContain('passo 7 (limpeza projeto separado): pass');
    expect(r.stdout).toContain('RESULTADO: FAIL');
    expect(existsSync(WORK_DIR)).toBe(false);
  });
});

describe('retrato de papéis e permissões contra um banco de verdade (PGlite, papéis do roles.ts)', () => {
  const script = readFileSync(SCRIPT, 'utf8');
  const consulta = /retrato_acesso\(\) \{[\s\S]*?<<'SQL'[^\n]*\n([\s\S]*?)\nSQL\n/.exec(script)![1]!;
  let pg: PGlite;
  const retrato = async () =>
    [
      ...new Set(
        (await pg.query<string[]>(consulta, [], { rowMode: 'array' })).rows.map((linha) => linha[0]),
      ),
    ].sort();
  const papeis = async () => {
    const unsafe = async (q: string, params?: unknown[]) =>
      params?.length ? (await pg.query(q, params)).rows : ((await pg.exec(q)).at(-1)?.rows ?? []);
    const sql = { unsafe, begin: (fn: (tx: unknown) => unknown) => fn({ unsafe }) };
    await applyRoles(sql as unknown as postgres.Sql, { appPassword: 'app-x', provisionerPassword: 'prov-x' });
  };

  beforeAll(async () => {
    pg = new PGlite();
    const pasta = join(ROOT, 'drizzle');
    for (const { tag } of JSON.parse(readFileSync(join(pasta, 'meta', '_journal.json'), 'utf8')).entries) {
      if (!tag.startsWith('0013_')) await pg.exec(readFileSync(join(pasta, `${tag}.sql`), 'utf8'));
    }
    await papeis();
  });
  afterAll(() => pg.close());

  it('fica igual quando os papéis rodam de novo', async () => {
    const antes = await retrato();
    expect(antes.length).toBeGreaterThan(50);
    expect(antes.filter((l) => l?.startsWith('papel finah_'))).toHaveLength(3);
    await papeis();
    expect(await retrato()).toEqual(antes);
  });

  it.each([
    'grant delete on public.audit_log to finah_app',
    'revoke select on public.transactions from finah_app',
    'grant select (email) on public.users to public',
    'alter role finah_app createdb',
    'alter role finah_app set statement_timeout = 1000',
    'grant finah_provisioner to finah_app',
    'create role intruso',
    'alter table public.users owner to finah_app',
    'alter type public.transaction_kind owner to finah_app',
    'grant create on schema public to finah_app',
    'alter default privileges for role finah_provisioner in schema public grant truncate on tables to finah_app',
  ])('percebe: %s', async (mudanca) => {
    const antes = await retrato();
    await pg.exec(`begin; ${mudanca};`);
    const depois = await retrato();
    await pg.exec('rollback');
    expect(depois).not.toEqual(antes);
    expect(await retrato()).toEqual(antes);
  });

  it('a 0013 só tira do retrato os itens da lista fechada do script', async () => {
    const lista = /grep -v -E '([^']+)' "\$ACESSO_ANTES"/.exec(script)![1]!;
    const antes = await retrato();
    const tag = readdirSync(join(ROOT, 'drizzle')).find((f) => f.startsWith('0013_'))!;
    await pg.exec(readFileSync(join(ROOT, 'drizzle', tag), 'utf8'));
    const depois = await retrato();
    expect(depois.length).toBeLessThan(antes.length);
    expect(depois).toEqual(antes.filter((l) => !new RegExp(lista).test(l!)));
  });
});
