# Banco novo (restauração e ensaio): nasce do template0 e fechado, sem CONNECT nem TEMPORARY para PUBLIC (C3).
# Carregado com "." pelo restore.sh e pelo ensaio.sh. Quem libera o app é o script de papéis, no migrate.

nome_de_banco_valido() { # letras minúsculas, números e "_", até 63, sem começar por número
  case "$1" in '' | [0-9]* | *[!abcdefghijklmnopqrstuvwxyz0123456789_]*) return 1 ;; esac
  [ "${#1}" -le 63 ]
}

criar_banco_fechado() { # criar_banco_fechado <nome>
  nome_de_banco_valido "$1" || return 1
  case "$1" in postgres | template0 | template1) return 1 ;; esac
  psql -X -q -v ON_ERROR_STOP=1 -d postgres \
    -c "create database \"$1\" template template0" \
    -c "revoke all on database \"$1\" from public"
}

banco_fechado() { # falso se PUBLIC ainda entra ou cria temporária (ou se não der para conferir)
  nome_de_banco_valido "$1" || return 1
  [ "$(psql -X -tAq -v ON_ERROR_STOP=1 -d postgres -c "select has_database_privilege('public', '$1', 'CONNECT') or has_database_privilege('public', '$1', 'TEMPORARY')")" = f ]
}
