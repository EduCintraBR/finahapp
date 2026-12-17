# Partes comuns do familia-restaurar.sh, do familia-conferir.sh, do banco-antigo.sh e do "restore.sh --conferir-familia": a
# Família no banco central, o registro das trocas e as pessoas do banco dela. Só leitura. Mostra ids e contagens, nunca
# nome, e-mail ou valor.
# Carregado com ".", depois do banco-novo.sh e do restauracao.sh e com BIN_DIR e say() definidos.
fam_status=""
fam_banco=""
fam_versao=""

central() { psql_admin "$CENTRAL_DB" "$@" 2>/dev/null; }

carregar_familia() { # carregar_familia <household_id>: define fam_*; 1 = não deu para ler, 2 = não existe, 3 = dado inválido
  _cf="$(central -c "select status || ' ' || db_name || ' ' || coalesce(schema_version, '-') from public.households where id = '$1'")" || return 1
  [ -n "$_cf" ] || return 2
  fam_status="${_cf%% *}"
  _cf="${_cf#* }"
  fam_banco="${_cf%% *}"
  fam_versao="${_cf#* }"
  case "$fam_versao" in '' | *[!abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-]*) return 3 ;; esac
  nome_de_banco_valido "$fam_banco" && ! banco_reservado "$fam_banco" && [ "$fam_banco" != "$CENTRAL_DB" ] || return 3
}

# Registro das trocas: um arquivo por Família, uma linha por troca, com hora, fase, ação, status anterior, banco de saída,
# banco de entrada e as versões dos dois.
REGISTROS=/backups/restauracoes
PRAZO_ANTIGO=604800 # 7 dias: depois disso o banco que saiu de uso pode ser apagado

registro_valido() { # registro_valido <arquivo>
  [ "$(LC_ALL=C grep -Evc '^[0-9]+ (iniciada|concluida) (trocar|voltar) (active|blocked) [a-z0-9_]+ [a-z0-9_]+ [A-Za-z0-9_.-]+ [A-Za-z0-9_.-]+$' "$1")" = 0 ]
}

# Lê os ids de public.users. Antes da entrega do banco, quem lê é o papel temporário: "ler_pessoas como_papel psql … -d <banco>".
pessoas="" # ids separados por vírgula
ler_pessoas() { # ler_pessoas <comando que roda o psql no banco>...
  pessoas=""
  _lp="$("$@" -f "$BIN_DIR/familia-usuarios.sql" 2>/dev/null)" || return 1
  [ "$_lp" != estrutura ] || return 2
  [ -n "$_lp" ] || return 0
  [ "$(printf '%s\n' "$_lp" | LC_ALL=C grep -Evc '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')" = 0 ] || return 1
  pessoas="$(printf '%s\n' "$_lp" | tr '\n' ',')"
  pessoas="${pessoas%,}"
}

# Cruza as pessoas lidas com os vínculos do central. users.id é o mesmo id da conta no central.
situacao="" # linhas "<situação> <id>"
cruzar_pessoas() { # cruzar_pessoas <household_id>
  situacao="$(printf '%s\n' "
    with p as (select unnest('{$pessoas}'::uuid[]) as id),
         v as (select account_id as id, household_id = '$1' as desta, left_at is null as ativo from public.memberships)
    select 'desta ' || id from p join v using (id) where desta
    union all select 'outra ' || id from p join v using (id) where not desta
    union all select 'saiu ' || id from p join v using (id) where desta and not ativo
    union all select 'sem_registro ' || id from p where id not in (select v.id from v)
    union all select 'ativo ' || id from v where desta and ativo
    union all select 'falta ' || id from v where desta and ativo and id not in (select p.id from p)
    order by 1;" | central)"
}
ids_em() { printf '%s\n' "$situacao" | sed -n "s/^$1 //p"; }   # ids_em <situação>
quantos() { printf '%s\n' "$situacao" | grep -c "^$1 " || true; } # quantos <situação>

# De quem são os dados: ao menos uma pessoa desta Família (mesmo que já tenha saído) e nenhuma de outra.
# Pessoa sem registro no central não impede: vai para o relatório.
conferir_dono_dos_dados() { # conferir_dono_dos_dados: depois de cruzar_pessoas
  if [ "$(quantos outra)" != 0 ]; then
    say "recusado (dump_de_outra_familia): o banco tem pessoas de outra Família"
    return 1
  fi
  if [ "$(quantos desta)" = 0 ]; then
    say "recusado (dump_sem_membro): nenhuma pessoa do banco é desta Família"
    return 1
  fi
}

relatar_pessoas() { # devolve 1 se as pessoas do banco e os vínculos ativos no central não são os mesmos
  # Sem conta do shell: um sinal no meio dela seria erro de sintaxe no busybox, que sai sem fazer a limpeza.
  say "pessoas no banco: $(printf '%s\n' "$situacao" | grep -cE '^(desta|outra|sem_registro) '); vínculos ativos no central: $(quantos ativo)"
  _rp=0
  relatar_diferenca falta "com vínculo ativo no central, mas fora do banco" || _rp=1
  relatar_diferenca saiu "no banco, mas sem vínculo ativo no central" || _rp=1
  relatar_diferenca sem_registro "no banco, mas sem registro no central" || _rp=1
  relatar_diferenca outra "no banco, mas de outra Família" || _rp=1
  return "$_rp"
}
relatar_diferenca() { # relatar_diferenca <situação> <texto>
  _rd_n="$(quantos "$1")"
  [ "$_rd_n" != 0 ] || return 0
  say "$_rd_n pessoa(s) $2: $(ids_em "$1" | tr '\n' ' ')"
  return 1
}

# Roda no restore.sh, com o papel temporário ainda dono do banco, antes da entrega: depois dela ninguém mais lê o banco.
conferir_dump_da_familia() { # conferir_dump_da_familia <banco> <household_id> <nome do dump>
  _cd=0
  ler_pessoas como_papel psql -X -q -tA -v ON_ERROR_STOP=1 -d "$1" || _cd=$?
  case "$_cd" in
    0) ;;
    2) say "recusado (dump_estrutura): public.users do dump não é uma tabela comum"; return 1 ;;
    *) say "não consegui ler as pessoas do banco restaurado"; return 1 ;;
  esac
  cruzar_pessoas "$2" || { say "não consegui ler o banco central"; return 1; }
  conferir_dono_dos_dados || return 1
  if [ "$(quantos ativo)" = 0 ]; then
    say "recusado (sem_membro_ativo): a Família não tem nenhum vínculo ativo no central"
    return 1
  fi
  relatar_pessoas || say "AVISO: as pessoas do backup e do central são diferentes: acerte antes da troca"
  say "tudo o que foi lançado depois de $(data_do_dump "$3") não estará no banco restaurado"
}

data_do_dump() { # data_do_dump <banco>-AAAAMMDD-HHMMSS.dump
  printf '%s\n' "$1" | sed -n 's/^.*-\(....\)\(..\)\(..\)-\(..\)\(..\)..\.dump$/\3\/\2\/\1 às \4:\5/p'
}
