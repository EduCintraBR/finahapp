# Auxiliares dos scripts de backup, restauração e ensaio (EDU-116, EDU-88, EDU-92 e EDU-93):
# - todo banco novo nasce do template0 e fechado, sem CONNECT/TEMPORARY/CREATE para PUBLIC nem finah_admin (C3);
# - listar_alvos devolve central (se existir) e cada Família em pastas separadas (/backups/central e /backups/households/<id>);
# - listar_bancos devolve só os nomes de banco (mantido para conferências de proteção e colisão);
# - validadores estritos de caminho remoto e subpasta para a retenção no Drive (C13).
# Carregado com "." por backup.sh, restore.sh e ensaio.sh. Quem libera o app é o script de papéis, no migrate.

CENTRAL_DB="${CENTRAL_DB:-finah_central}"

nome_de_banco_valido() { # letras minúsculas, números e "_", até 63, sem começar por número
  case "$1" in '' | [0-9]* | *[!abcdefghijklmnopqrstuvwxyz0123456789_]*) return 1 ;; esac
  [ "${#1}" -le 63 ]
}

uuid_valido() { # UUID estrito minúsculo (8-4-4-4-12 hex), independente de locale, sem "/" nem ".."
  case "$1" in
    ????????-????-????-????-????????????) ;;
    *) return 1 ;;
  esac
  _u_ifs="$IFS"
  IFS='-'
  set -f
  # shellcheck disable=SC2086
  set -- $1
  set +f
  IFS="$_u_ifs"
  [ "$#" -eq 5 ] || return 1
  [ "${#1}" -eq 8 ] && [ "${#2}" -eq 4 ] && [ "${#3}" -eq 4 ] && [ "${#4}" -eq 4 ] && [ "${#5}" -eq 12 ] || return 1
  case "$1$2$3$4$5" in
    *[!0123456789abcdef]*) return 1 ;;
  esac
  return 0
}

banco_reservado() {
  case "$1" in postgres | template0 | template1) return 0 ;; esac
  return 1
}

alvo_caminho() { # alvo_caminho <base> <subpasta>
  if [ "$2" = "." ]; then
    printf '%s\n' "$1"
  else
    printf '%s/%s\n' "$1" "$2"
  fi
}

# Valida RCLONE_REMOTE antes de qualquer envio ou retenção remota (C13):
# recusa vazio, raiz ("/", "remoto:", "remoto:/"), ".", "..", traversal, flags ("-") e caracteres de controle/glob.
remoto_valido() {
  _rv="$1"
  [ -n "$_rv" ] || return 1
  case "$_rv" in
    -* | *' '* | *'	'* | *'
'* | *'*'* | *'?'* | *'['* | *']'* | *'{'* | *'}'* | *'\'* | *';'* | *'|'*)
      return 1
      ;;
  esac
  case "$_rv" in
    *:*)
      _rv_name="${_rv%%:*}"
      _rv_path="${_rv#*:}"
      [ -n "$_rv_name" ] || return 1
      case "$_rv_name" in
        -* | */*) return 1 ;;
      esac
      ;;
    *)
      _rv_path="$_rv"
      ;;
  esac
  while :; do
    case "$_rv_path" in
      */) _rv_path="${_rv_path%/}" ;;
      *) break ;;
    esac
  done
  [ -n "$_rv_path" ] || return 1
  _rv_has_seg=0
  _rv_ifs="$IFS"
  IFS='/'
  set -f
  # shellcheck disable=SC2086
  set -- $_rv_path
  set +f
  IFS="$_rv_ifs"
  for _rv_seg in "$@"; do
    case "$_rv_seg" in
      '') ;;
      '.' | '..') return 1 ;;
      *) _rv_has_seg=1 ;;
    esac
  done
  [ "$_rv_has_seg" = 1 ]
}

normalizar_remoto() { # remove barras finais redundantes de um remoto já validado
  _nr="$1"
  while :; do
    case "$_nr" in
      */) _nr="${_nr%/}" ;;
      *) break ;;
    esac
  done
  printf '%s\n' "$_nr"
}

subpasta_remota_valida() { # aceita exclusivamente central ou households/<uuid> (nunca raiz nem ".")
  case "$1" in
    central) return 0 ;;
    households/*)
      _sr_hh="${1#households/}"
      uuid_valido "$_sr_hh"
      return $?
      ;;
    *) return 1 ;;
  esac
}

rel_dump_age_valido() { # caminho relativo dentro da pasta do alvo terminando em .dump.age, sem traversal nem glob
  _rd="$1"
  case "$_rd" in
    *.dump.age) ;;
    *) return 1 ;;
  esac
  case "$_rd" in
    '' | /* | -* | *//* | *' '* | *'	'* | *'
'* | *[!abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_./-]*)
      return 1
      ;;
  esac
  _rd_ifs="$IFS"
  IFS='/'
  set -f
  # shellcheck disable=SC2086
  set -- $_rd
  set +f
  IFS="$_rd_ifs"
  for _rd_seg in "$@"; do
    case "$_rd_seg" in
      '' | '.' | '..') return 1 ;;
    esac
  done
  return 0
}

json_lista_alvos() { # serializa lista de alvos sanitizados (central/legado/<uuid>) em array JSON
  _jl_out="["
  _jl_sep=""
  for _jl_item in $1; do
    _jl_out="${_jl_out}${_jl_sep}\"${_jl_item}\""
    _jl_sep=","
  done
  printf '%s]\n' "$_jl_out"
}

criar_banco_fechado() { # criar_banco_fechado <nome> [papel dono]
  nome_de_banco_valido "$1" || return 1
  banco_reservado "$1" && return 1
  psql -X -q -v ON_ERROR_STOP=1 -d postgres \
    -c "create database \"$1\" template template0${2:+ owner \"$2\"}" || return 1
  if ! psql -X -q -v ON_ERROR_STOP=1 -d postgres \
    -c "revoke all on database \"$1\" from public" \
    -c "do \$\$ begin if exists (select 1 from pg_catalog.pg_roles where rolname = 'finah_admin') then execute 'revoke all on database \"$1\" from finah_admin'; end if; end \$\$"; then
    psql -X -q -d postgres -c "drop database if exists \"$1\" with (force)" >/dev/null 2>&1 || true
    return 1
  fi
}

banco_fechado() { # falso se PUBLIC ou finah_admin ainda entram/criam no banco (ou se não der para conferir)
  nome_de_banco_valido "$1" || return 1
  [ "$(psql -X -tAq -v ON_ERROR_STOP=1 -d postgres -c "select has_database_privilege('public', '$1', 'CONNECT') or has_database_privilege('public', '$1', 'TEMPORARY') or has_database_privilege('public', '$1', 'CREATE') or coalesce((select has_database_privilege(rolname, '$1', 'CONNECT') or has_database_privilege(rolname, '$1', 'TEMPORARY') or has_database_privilege(rolname, '$1', 'CREATE') from pg_catalog.pg_roles where rolname = 'finah_admin'), false)")" = f ]
}

# Lista os alvos a proteger, um por linha no formato "<tipo> <banco> <subpasta>":
# - central <CENTRAL_DB> central (se existir)
# - familia <db_name> households/<uuid> para cada linha de finah_central.households (active/blocked; com "todos", status <> 'deleted')
# - legado <PGDATABASE> . quando o banco principal ainda não está em households (pré-fase 1)
# Falha fechada se o Postgres ou o catálogo falhar, ou se algum household_id/db_name for inválido, reservado ou duplicado.
listar_alvos() {
  if [ "${1:-}" = "todos" ]; then
    _filtro="status <> 'deleted'"
  else
    _filtro="status in ('active', 'blocked')"
  fi
  _principal="${PGDATABASE:-finah}"
  nome_de_banco_valido "$_principal" && ! banco_reservado "$_principal" || {
    echo "nome de banco principal inválido: $_principal" >&2
    return 1
  }
  nome_de_banco_valido "$CENTRAL_DB" && ! banco_reservado "$CENTRAL_DB" || {
    echo "nome de banco central inválido: $CENTRAL_DB" >&2
    return 1
  }

  _alvos=""
  _bancos_vistos=""
  _ids_vistos=""
  _principal_visto=0
  _nl='
'

  _add_alvo() { # _add_alvo <tipo> <banco> <subpasta> [id]
    _t="$1"
    _b="$2"
    _s="$3"
    _id="${4:-}"
    nome_de_banco_valido "$_b" && ! banco_reservado "$_b" || {
      echo "nome de banco inválido na lista: $_b" >&2
      return 1
    }
    if [ "$_t" = "familia" ]; then
      if [ "$_b" = "$CENTRAL_DB" ]; then
        echo "banco de Família não pode ser o central: $_b" >&2
        return 1
      fi
      uuid_valido "$_id" || {
        echo "household_id inválido na lista: $_id" >&2
        return 1
      }
      case " $_ids_vistos " in
        *" $_id "*)
          echo "household_id duplicado na lista: $_id" >&2
          return 1
          ;;
      esac
      _ids_vistos="${_ids_vistos:+$_ids_vistos }$_id"
    fi
    case " $_bancos_vistos " in
      *" $_b "*)
        echo "nome de banco duplicado na lista: $_b" >&2
        return 1
        ;;
    esac
    _bancos_vistos="${_bancos_vistos:+$_bancos_vistos }$_b"
    [ "$_b" = "$_principal" ] && _principal_visto=1
    _alvos="${_alvos:+$_alvos$_nl}$_t $_b $_s"
  }

  _central_existe="$(psql -X -tAq -v ON_ERROR_STOP=1 -d postgres -c "select count(*) from pg_database where datname = '$CENTRAL_DB'")" || return 1
  case "$_central_existe" in
    0 | 1) ;;
    *) echo "resposta inesperada ao conferir o banco central" >&2; return 1 ;;
  esac
  if [ "$_central_existe" = 1 ]; then
    _add_alvo central "$CENTRAL_DB" central || return 1
    _tem_households="$(psql -X -tAq -v ON_ERROR_STOP=1 -d "$CENTRAL_DB" -c "select case when to_regclass('public.households') is null then 0 else 1 end")" || return 1
    case "$_tem_households" in
      0 | 1) ;;
      *) echo "resposta inesperada ao conferir public.households" >&2; return 1 ;;
    esac
    if [ "$_tem_households" = 1 ]; then
      _familias="$(psql -X -tAq -v ON_ERROR_STOP=1 -d "$CENTRAL_DB" -c "select id::text || '|' || db_name from public.households where $_filtro order by db_name, id")" || return 1
      _old_ifs="$IFS"
      IFS='
'
      set -f
      for _linha in $_familias; do
        set +f
        IFS="$_old_ifs"
        [ -n "$_linha" ] || {
          IFS='
'
          set -f
          continue
        }
        case "$_linha" in
          *'|'*) ;;
          *) echo "linha inválida em public.households: $_linha" >&2; return 1 ;;
        esac
        _hid="${_linha%%|*}"
        _hdb="${_linha#*|}"
        case "$_hdb" in
          *'|'*) echo "linha inválida em public.households: $_linha" >&2; return 1 ;;
        esac
        _add_alvo familia "$_hdb" "households/$_hid" "$_hid" || return 1
        IFS='
'
        set -f
      done
      set +f
      IFS="$_old_ifs"
    fi
  fi

  if [ "$_principal_visto" = 0 ]; then
    _add_alvo legado "$_principal" . || return 1
  fi

  printf '%s\n' "$_alvos"
}

listar_bancos() {
  _alvos_b="$(listar_alvos "${1:-}")" || return 1
  printf '%s\n' "$_alvos_b" | while IFS=' ' read -r _tipo _db _sub; do
    [ -n "$_db" ] && printf '%s\n' "$_db"
  done
}
