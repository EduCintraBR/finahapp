# Partes comuns do restore.sh e do ensaio.sh: abrir o dump num banco novo e comparar com o retrato do backup (.retrato).
# Carregado com ".", depois do banco-novo.sh e com BIN_DIR e say() definidos.

# O dump é aberto e lido por um papel temporário, sem superusuário, criado só para esta execução (EDU-153):
#   abrir_papel → criar_banco_fechado <banco> "$papel" → como_papel <comando>… → entregar_banco <banco> ou descartar_papel
# O superusuário só cria, entrega e apaga o banco e o papel. Sem o papel, a restauração para.
PAPEL_MODELO='^finah_restauracao_[0-9a-f]{16}$'
papel="" # preenchido enquanto o papel desta execução existe
vigia_pid=""
vigia_aberta=0 # 1 depois que os dois lados da vigia abriram
_ap_dir=""
_ap_antes=""

aleatorio() { # aleatorio <bytes>: hexadecimal, falha se vier curto
  _a="$(od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n')" && [ "${#_a}" -eq $(($1 * 2)) ] && printf '%s' "$_a"
}

# Superusuário: SQL por -c ou pela entrada padrão (a senha do papel só passa por ela, nunca pelos argumentos).
# O servidor não registra o comando, o search_path não depende do banco restaurado e a vigia, que fica parada, não expira.
psql_admin() { # psql_admin <banco> [-c <sql>]...
  _pa_db="$1"
  shift
  PGOPTIONS='-c search_path=pg_catalog -c client_min_messages=warning -c log_statement=none -c log_duration=off -c log_min_duration_statement=-1 -c log_min_error_statement=panic -c track_activities=off -c idle_session_timeout=0' \
    psql -X -q -tA -v ON_ERROR_STOP=1 -d "$_pa_db" "$@"
}

# Cria o papel, ainda sem login. A conexão que o cria é a "vigia": fica aberta, com o nome do papel no application_name,
# enquanto este processo (ou um pg_restore dele) tiver o descritor 8. Se a execução morrer de qualquer jeito, a vigia cai
# e a execução seguinte sabe que o papel sobrou.
abrir_papel() {
  _ap_antes="${!-}"
  _ap="$(aleatorio 8)" && _ap_dir="$(mktemp -d)" || return 1
  papel="finah_restauracao_$_ap"
  mkfifo "$_ap_dir/ida" "$_ap_dir/volta" || {
    rm -rf "$_ap_dir"
    papel=""
    return 1
  }
  # A saída e os descritores 3 e 9 fecham antes dos fifos: até o outro lado abrir, a vigia fica parada e não pode segurar a
  # saída, a entrada nem a trava de quem chamou.
  (
    export PGAPPNAME="$papel"
    psql_admin postgres
  ) >/dev/null 2>&1 3<&- 9>&- < "$_ap_dir/ida" > "$_ap_dir/volta" &
  vigia_pid=$!
  exec 8> "$_ap_dir/ida" 7< "$_ap_dir/volta"
  vigia_aberta=1
  rm -rf "$_ap_dir"
  # log_min_*: só o superusuário muda. O erro de um dump pode citar um valor da linha, e não vai para o log do servidor.
  (
    cat >&8 <<SQL
create role "$papel" nologin nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 2;
alter role "$papel" set log_min_messages = panic;
alter role "$papel" set log_min_error_statement = panic;
\\echo pronto
SQL
  ) 2>/dev/null || true
  _ap=""
  IFS= read -r _ap <&7 || true
  exec 7<&-
  [ "$_ap" = pronto ]
}

bloquear_papel() { # bloquear_papel <papel>: tira o login e a senha e encerra o que ainda estiver conectado com ele
  psql_admin postgres -c "alter role \"$1\" nologin password null" \
    -c "select pg_terminate_backend(pid, 5000) from pg_stat_activity where usename = '$1'" >/dev/null 2>&1
}

# Apaga um banco temporário. O papel dono para antes, para não mudar mais nada, e o banco deixa de ser modelo: o Postgres
# não apaga banco modelo. O alter falha se o banco não existe, e tudo bem: quem decide é o drop.
apagar_banco() { # apagar_banco <banco> [papel dono]
  [ -z "${2:-}" ] || bloquear_papel "$2" || true
  psql_admin postgres -c "alter database \"$1\" is_template false" >/dev/null 2>&1 || true
  psql_admin postgres -c "drop database if exists \"$1\" with (force)" >/dev/null 2>&1
}

banco_do_papel() { # banco_do_papel <banco> <papel>: verdadeiro se o dono do banco é o papel
  [ -n "$2" ] && [ "$(psql_admin postgres -c "select 1 from pg_database where datname = '$1' and pg_get_userbyid(datdba) = '$2'" 2>/dev/null)" = 1 ]
}

# Roda um comando com login próprio do papel: senha nova a cada uso, que só este comando recebe e que deixa de valer
# quando ele termina (ou em 15 minutos, para novos logins).
como_papel() { # como_papel <comando> [argumentos]
  _cp_senha="$(aleatorio 32)" || return 1
  printf "select format('alter role %%I login password %%L valid until %%L', '%s', '%s', now() + interval '15 minutes') \\gexec\n" \
    "$papel" "$_cp_senha" | psql_admin postgres >/dev/null 2>&1 || return 1
  _cp_code=0
  (
    export PGUSER="$papel" PGPASSWORD="$_cp_senha"
    unset _cp_senha
    "$@"
  ) || _cp_code=$?
  _cp_senha=""
  bloquear_papel "$papel" || return 1
  return "$_cp_code"
}

soltar_vigia() {
  papel=""
  # Interrompida antes de anotar o processo: se a abertura deixou a pasta e há um processo novo, ele é a vigia.
  if [ -z "$vigia_pid" ] && [ -d "$_ap_dir" ]; then
    if [ "${!-}" != "$_ap_antes" ]; then vigia_pid=$!; else rm -rf "$_ap_dir"; fi
  fi
  [ -n "$vigia_pid" ] || return 0
  (printf '\\q\n' >&8) 2>/dev/null || true
  exec 8>&-
  # Interrompida antes de abrir, a vigia espera o outro lado para sempre: sem o kill, o wait não volta.
  if [ "$vigia_aberta" = 0 ]; then
    kill "$vigia_pid" 2>/dev/null || true
    rm -rf "$_ap_dir"
  fi
  wait "$vigia_pid" 2>/dev/null || true
  vigia_pid=""
  vigia_aberta=0
}

# Fim com sucesso: banco e objetos passam para o finah_provisioner e o papel some, tudo ou nada. O banco sai com as opções
# de um banco recém-criado e com permissão só para o dono: quem libera o app é o migrate.
# O reset vem antes, em outra conexão: os ajustes do banco valem para quem conecta nele.
# Na mesma transação, confere as funções criadas no banco (oid >= 16384; as que nascem com o Postgres têm número menor), sem
# opção para pular. Cada tipo de banco tem a sua regra:
#   sem_funcoes  Família: nenhuma.
#   so_fila      banco principal: só as da fila do worker (pgboss), e nada no banco pode depender delas, nem gatilho.
#   so_gatilhos  central ou tipo desconhecido: as da fila e as de gatilho, e só gatilhos podem depender delas.
# Função que roda com os direitos do dono (SECURITY DEFINER) não passa em nenhuma.
# View, visão materializada, regra (as três ficam em pg_rewrite) e estatística estendida são recusadas em todo tipo de
# banco, mesmo sem função no dump: nem o app nem a fila têm alguma. Por isso ficam fora de $_eb_recusa.
entregar_banco() { # entregar_banco <banco> <sem_funcoes|so_fila|so_gatilhos>
  _eb_fora="p.pronamespace not in (select n.oid from pg_catalog.pg_namespace n where n.nspname = 'pgboss')"
  _eb_uso="select 1 from pg_catalog.pg_depend d where d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass and d.refobjid = p.oid"
  case "$2" in
    sem_funcoes) _eb_recusa="true" ;;
    so_fila) _eb_recusa="p.prosecdef or $_eb_fora or exists ($_eb_uso)" ;;
    so_gatilhos) _eb_recusa="p.prosecdef or ($_eb_fora and p.prorettype <> 'pg_catalog.trigger'::pg_catalog.regtype) or exists ($_eb_uso and d.classid <> 'pg_catalog.pg_trigger'::pg_catalog.regclass)" ;;
    *) return 1 ;;
  esac
  bloquear_papel "$papel" || return 1
  psql_admin postgres -c "alter database \"$1\" reset all" >/dev/null 2>&1 || return 1
  # VERBOSITY=sqlstate: do erro só sai o código, nunca um nome que veio do dump.
  _eb_erro="$(psql_admin "$1" -v VERBOSITY=sqlstate \
    -c "begin" -c "reassign owned by \"$papel\" to finah_provisioner" -c "drop owned by \"$papel\"" \
    -c "do \$\$ begin if exists (select 1 from pg_catalog.pg_proc p where p.oid >= 16384 and ($_eb_recusa)) or exists (select 1 from pg_catalog.pg_rewrite r where r.oid >= 16384) or exists (select 1 from pg_catalog.pg_statistic_ext e where e.oid >= 16384) then raise exception using errcode = 'FN156'; end if; end \$\$" \
    -c "alter database \"$1\" with is_template false allow_connections true connection limit -1" \
    -c "do \$\$ declare quem text; begin for quem in select distinct case a.grantee when 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end from pg_database d, aclexplode(d.datacl) a where d.datname = '$1' and a.grantee <> d.datdba loop execute 'revoke all on database \"$1\" from ' || quem || ' cascade'; end loop; end \$\$" \
    -c "grant all on database \"$1\" to finah_provisioner" -c "drop role \"$papel\"" -c "commit" 2>&1 >/dev/null)" || {
    case "$_eb_erro" in *FN156*) say "recusado (funcao_no_dump): o backup traz função, view, regra ou estatística que o banco deste tipo não tem" ;; esac
    return 1
  }
  soltar_vigia
}

# Fim com falha, ou ensaio: depois que o banco foi apagado, apaga o papel.
descartar_papel() {
  [ -n "$papel" ] || { soltar_vigia; return 0; }
  _dp_code=0
  psql_admin postgres -c "select pg_terminate_backend(pid, 5000) from pg_stat_activity where usename = '$papel'" \
    -c "drop role if exists \"$papel\"" >/dev/null 2>&1 || _dp_code=1
  soltar_vigia
  return "$_dp_code"
}

# Apaga o papel desta execução. Se ele não sai, o servidor ainda terminava de criar o banco: agora o banco existe, e o dono
# prova que é desta execução.
descartar_papel_e_banco() { # descartar_papel_e_banco <banco>
  _dpb_papel="$papel" # descartar_papel esvazia a variável
  descartar_papel && return 0
  papel="$_dpb_papel"
  if banco_do_papel "$1" "$papel" && apagar_banco "$1" "$papel"; then
    say "o banco \"$1\", criado nesta execução, foi apagado"
  fi
  descartar_papel
}

# Papéis de execuções que morreram: apaga o banco que ficou com o papel (nunca terminou de ser conferido) e o papel.
# Quem ainda tem a vigia (aberta pelo superusuário, e não pelo próprio papel) está em andamento e fica como está.
limpar_sobras_de_papel() { # limpar_sobras_de_papel <bancos em uso, que nunca são apagados>
  _ls_papeis="$(psql_admin postgres -c "select r.rolname from pg_roles r where r.rolname ~ '$PAPEL_MODELO' and not exists (select 1 from pg_stat_activity a where a.application_name = r.rolname and a.usename = current_user)" 2>/dev/null)" || return 1
  _ls_code=0
  for _ls_papel in $_ls_papeis; do
    _ls_bancos="$(psql_admin postgres -c "select d.datname from pg_database d join pg_roles r on r.oid = d.datdba where r.rolname = '$_ls_papel'" 2>/dev/null)" || { _ls_code=1; continue; }
    _ls_ok=1
    for _ls_db in $_ls_bancos; do
      case " $(printf '%s' "$1" | tr '\n' ' ') " in *" $_ls_db "*) _ls_ok=0; continue ;; esac
      nome_de_banco_valido "$_ls_db" && ! banco_reservado "$_ls_db" &&
        apagar_banco "$_ls_db" "$_ls_papel" &&
        say "o banco \"$_ls_db\", de uma execução interrompida, foi apagado" || _ls_ok=0
    done
    [ "$_ls_ok" = 1 ] && psql_admin postgres -c "drop role if exists \"$_ls_papel\"" >/dev/null 2>&1 || _ls_code=1
  done
  return "$_ls_code"
}

# Único ponto dos scripts que restaura um dump, sempre com o papel temporário. Sem arquivo, lê o dump da entrada padrão.
# A saída é descartada: a mensagem do pg_restore pode citar um valor da linha.
restaurar_dump() { # restaurar_dump <banco> [arquivo.dump]
  como_papel pg_restore --no-owner --no-privileges --exit-on-error --dbname="$1" ${2:+"$2"} >/dev/null 2>&1
}

ler_retrato() { # ler_retrato <arquivo.retrato>: define retrato_data, retrato_tipo e retrato_sql (1 = incompleto, 2 = tipo inválido)
  retrato_data="$(sed -n 's/^data //p' "$1" | head -n 1)"
  [ -n "$retrato_data" ] && grep -q '^tabela ' "$1" || return 1
  retrato_tipo="$(sed -n 's/^tipo //p' "$1" | head -n 1)"
  [ -n "$retrato_tipo" ] || retrato_tipo=familia
  case "$retrato_tipo" in
    central) retrato_sql="$BIN_DIR/retrato-tabelas.sql" ;;
    familia) retrato_sql="$BIN_DIR/retrato.sql" ;;
    *) return 2 ;;
  esac
}

# Compara o banco restaurado com o retrato já lido por ler_retrato. Devolve 1 se algo difere e 2 se não deu para ler o banco.
# Tabelas: nome e contagem. Saldos (só nas Famílias): só quantos conferem (nenhum valor nem identificador vai para o log).
# Os saldos lidos ficam só na memória do script, sem arquivo temporário. Quem lê também é o papel temporário.
comparar_com_retrato() { # comparar_com_retrato <prefixo> <rotulo> <banco> <arquivo.retrato>
  _restaurado="$(como_papel psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$retrato_data" -d "$3" -f "$retrato_sql" 2>/dev/null)" || return 2
  printf '%s\n' "$_restaurado" | awk -v prefixo="[$1] $2" -v tipo="$retrato_tipo" '
    NF == 0 || $1 == "data" || $1 == "tipo" { next }
    { k = $1 " " $2; if (!(k in seen)) { seen[k] = 1; keys[++n] = k } }
    NR == FNR { a[k] = $3; next }
    { b[k] = $3 }
    END {
      for (i = 1; i <= n; i++) {
        k = keys[i]; split(k, p, " ")
        ok = (k in a) && (k in b) && a[k] == b[k]
        if (!ok) bad = 1
        if (p[1] == "tabela") {
          tabelas++
          if (!ok) tabelas_dif++
          if (!(k in b)) print prefixo " " p[2] ": retrato " a[k] " linhas, tabela ausente, falhou"
          else if (!(k in a)) print prefixo " " p[2] ": " b[k] " linhas, fora do retrato, falhou"
          else if (ok) print prefixo " " p[2] ": " b[k] " linhas, passou"
          else print prefixo " " p[2] ": retrato " a[k] " linhas, restaurado " b[k] ", falhou"
        } else { saldos++; if (!ok) diferentes++ }
      }
      if (tipo == "familia") {
        print prefixo " saldos: " saldos + 0 " conferidos, " (diferentes ? diferentes " diferentes, falhou" : "passou")
      } else {
        print prefixo " tabelas: " tabelas + 0 " conferidas, " (tabelas_dif ? tabelas_dif " diferentes, falhou" : "passou")
      }
      exit bad
    }
  ' "$4" -
}
