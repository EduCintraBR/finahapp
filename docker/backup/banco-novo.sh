# Auxiliares dos scripts de backup, restauração e ensaio (EDU-116 e EDU-88):
# - todo banco novo nasce do template0 e fechado, sem CONNECT nem TEMPORARY para PUBLIC (C3);
# - listar_bancos devolve o central (se existir), o banco principal ($PGDATABASE) e cada Família ativa/bloqueada.
# Carregado com "." por backup.sh, restore.sh e ensaio.sh. Quem libera o app é o script de papéis, no migrate.

CENTRAL_DB="${CENTRAL_DB:-finah_central}"

nome_de_banco_valido() { # letras minúsculas, números e "_", até 63, sem começar por número
  case "$1" in '' | [0-9]* | *[!abcdefghijklmnopqrstuvwxyz0123456789_]*) return 1 ;; esac
  [ "${#1}" -le 63 ]
}

banco_reservado() {
  case "$1" in postgres | template0 | template1) return 0 ;; esac
  return 1
}

criar_banco_fechado() { # criar_banco_fechado <nome>
  nome_de_banco_valido "$1" || return 1
  banco_reservado "$1" && return 1
  psql -X -q -v ON_ERROR_STOP=1 -d postgres \
    -c "create database \"$1\" template template0" \
    -c "revoke all on database \"$1\" from public"
}

banco_fechado() { # falso se PUBLIC ainda entra ou cria temporária (ou se não der para conferir)
  nome_de_banco_valido "$1" || return 1
  [ "$(psql -X -tAq -v ON_ERROR_STOP=1 -d postgres -c "select has_database_privilege('public', '$1', 'CONNECT') or has_database_privilege('public', '$1', 'TEMPORARY')")" = f ]
}

# Lista os bancos a proteger, um por linha: central (se existir), principal ($PGDATABASE) e cada Família
# registrada em finah_central.households (active ou blocked; com "todos", qualquer status <> 'deleted'),
# sem duplicar. Falha fechada se o Postgres ou o catálogo de Famílias falhar, ou se algum nome for inválido/reservado.
listar_bancos() {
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

  _lista=""
  _add_banco() {
    nome_de_banco_valido "$1" && ! banco_reservado "$1" || {
      echo "nome de banco inválido na lista: $1" >&2
      return 1
    }
    case " $_lista " in
      *" $1 "*) return 0 ;;
    esac
    _lista="${_lista:+$_lista }$1"
  }

  _central_existe="$(psql -X -tAq -v ON_ERROR_STOP=1 -d postgres -c "select count(*) from pg_database where datname = '$CENTRAL_DB'")" || return 1
  case "$_central_existe" in
    0 | 1) ;;
    *) echo "resposta inesperada ao conferir o banco central" >&2; return 1 ;;
  esac
  if [ "$_central_existe" = 1 ]; then
    _add_banco "$CENTRAL_DB" || return 1
  fi

  _add_banco "$_principal" || return 1

  if [ "$_central_existe" = 1 ]; then
    _tem_households="$(psql -X -tAq -v ON_ERROR_STOP=1 -d "$CENTRAL_DB" -c "select case when to_regclass('public.households') is null then 0 else 1 end")" || return 1
    case "$_tem_households" in
      0 | 1) ;;
      *) echo "resposta inesperada ao conferir public.households" >&2; return 1 ;;
    esac
    if [ "$_tem_households" = 1 ]; then
      _familias="$(psql -X -tAq -v ON_ERROR_STOP=1 -d "$CENTRAL_DB" -c "select db_name from public.households where $_filtro order by db_name")" || return 1
      _old_ifs="$IFS"
      IFS='
'
      set -f
      for _f in $_familias; do
        set +f
        IFS="$_old_ifs"
        [ -n "$_f" ] || {
          IFS='
'
          set -f
          continue
        }
        _add_banco "$_f" || return 1
        IFS='
'
        set -f
      done
      set +f
      IFS="$_old_ifs"
    fi
  fi

  for _b in $_lista; do
    printf '%s\n' "$_b"
  done
}
