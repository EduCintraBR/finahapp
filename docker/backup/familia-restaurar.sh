#!/bin/sh
# Restaura o banco de UMA Família sem tocar nas outras. O banco em uso nunca é sobrescrito: a cópia vai para um banco
# novo e, na troca, o central passa a apontar para ele. O antigo fica guardado e fechado. Roteiro no docs/GUIA.md.
#
#   familia-restaurar.sh preparar [--dump <nome>] [--sha256 <soma>] [--sem-retrato] <household_id> <latest|arquivo|->
#       restaura num banco novo (hh_<base>_r), confere tudo e mostra o relatório. A Família nem percebe.
#   familia-restaurar.sh trocar <household_id> <banco novo>
#       bloqueia a Família, faz backup, troca o banco e desbloqueia.
#   familia-restaurar.sh voltar <household_id>
#       volta ao banco de antes da troca, ou desfaz uma troca que parou no meio.
#   familia-restaurar.sh descartar <household_id> <banco>
#       apaga um banco restaurado que nunca entrou em uso, ou o que saiu de uso há mais de 7 dias.
#
# As opções do "preparar" são as do restore.sh. Com "-", o dump já decifrado chega pela entrada padrão.
# A Família principal (PGDATABASE) não passa por aqui: ela segue "Restaurar" no docs/GUIA.md.
set -eu
umask 077
# A entrada padrão traz o dump, a chave ou a confirmação: nenhum outro comando a consome.
exec 3<&0 </dev/null

BIN_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$BIN_DIR/banco-novo.sh"
. "$BIN_DIR/restauracao.sh"
. "$BIN_DIR/familia.sh"
. "$BIN_DIR/exclusoes.sh"
. "$BIN_DIR/catalogo.sh"

ESPERA_CONEXOES=60   # o app e o worker fecham sozinhos as conexões paradas
LIMITE_CONEXOES=300  # depois disso, a troca é desfeita
ESPERA_CACHE=30      # tempo que o app guarda na memória o nome do banco da Família
PRAZO_ANTIGO=604800  # 7 dias
PEDIDO_ABERTO="from public.deletion_requests d where d.household_id = h.id and d.kind = 'household' and d.status in ('pending', 'approved', 'waiting_exports')"

# Terminal fechado não pode parar a troca nem a limpeza no meio.
say() { echo "[familia] $*" || true; }
fail() { say "$*"; exit 1; }
recusar() { _r="$1"; shift; fail "recusado ($_r): $*"; }
uso() { fail "uso: familia-restaurar.sh preparar [--dump <nome>] [--sha256 <soma>] [--sem-retrato] <household_id> <latest|arquivo|-> | trocar <household_id> <banco novo> | voltar <household_id> | descartar <household_id> <banco>"; }

# ── Conferências ────────────────────────────────────────────────────────────

abrir_familia() { # define fam_*, base e registro
  _af=0
  carregar_familia "$id" || _af=$?
  case "$_af" in
    0) ;;
    2) recusar familia_inexistente "esta Família não está no banco central" ;;
    3) recusar dado_invalido "o nome do banco ou a versão desta Família no central é inválido" ;;
    *) fail "não consegui ler o banco central" ;;
  esac
  [ "$fam_banco" != "${PGDATABASE:-finah}" ] ||
    recusar familia_principal "a Família principal segue \"Restaurar\" no docs/GUIA.md"
  base="$(base_de "$fam_banco")"
  [ -n "$base" ] || recusar dado_invalido "o banco desta Família não segue o padrão hh_<base>"
  registro="$REGISTROS/$id"
}

base_de() { # base_de <banco>: hh_x, hh_x_r e hh_x_r2 são da mesma Família (base hh_x). Vazio se fugir do padrão
  nome_de_banco_valido "$1" || return 0
  printf '%s\n' "$1" | sed -n 's/_r[0-9]*$//; /^hh_./p'
}

recusar_sem_banco_atual() { # "Restaurar" serve só à Família principal
  recusar banco_atual_ausente "o banco atual desta Família não existe, e ainda não há roteiro para isso: pare e chame o responsável técnico. Não use os comandos de \"Restaurar\" do guia, que trocam o banco principal"
}

existe_banco() { # existe_banco <banco>
  _eb="$(psql_admin postgres -c "select count(*) from pg_database where datname = '$1'" 2>/dev/null)" ||
    fail "não consegui ler a lista de bancos"
  [ "$_eb" = 1 ]
}

em_uso_no_central() { # em_uso_no_central <banco>: alguma Família, com qualquer status, aponta para ele
  _eu="$(central -c "select count(*) from public.households where db_name = '$1'")" || fail "não consegui ler o banco central"
  [ "$_eu" != 0 ]
}

recusas_da_familia() { # status, pedido de exclusão e lista de exclusões
  case "$fam_status" in
    active | blocked) ;;
    *) recusar status "a Família está \"$fam_status\"" ;;
  esac
  _rf="$(central -c "select count(*) from public.households h where h.id = '$id' and exists (select 1 $PEDIDO_ABERTO)")" ||
    fail "não consegui ler os pedidos de exclusão"
  [ "$_rf" = 0 ] || recusar pedido_de_exclusao "há um pedido de exclusão aberto para esta Família"
  ler_lista || recusar "$exclusoes_erro" "a lista de exclusões não está confiável: nada pode ser restaurado"
  ! familia_excluida "$id" || recusar familia_excluida "esta Família está na lista de exclusões"
}

recusas_do_fim() { # o que ainda impede terminar ou repetir uma troca que já valeu: a Família apagada ou sendo apagada
  case "$fam_status" in
    active | blocked) ;;
    deleted) recusar familia_excluida "o banco central diz que esta Família foi excluída" ;;
    *) recusar status "a Família está \"$fam_status\"" ;;
  esac
}

ler_lista() {
  _rl="$(central -c "select id from public.households where status = 'deleted'")" || fail "não consegui ler o banco central"
  ler_exclusoes "$_rl"
}

# ── preparar ────────────────────────────────────────────────────────────────

preparar() { # preparar <latest|arquivo|->
  origem="$1"
  recusas_da_familia

  [ "$origem" != latest ] ||
    origem="$(ls -1t "/backups/households/$id/daily/"*.dump 2>/dev/null | head -n 1)"
  [ -n "$origem" ] || fail "nenhum backup local desta Família"
  if [ "$origem" = - ]; then nome="${op_dump%.age}"; else nome="$(basename "${origem%.age}")"; fi
  _p_banco="$(printf '%s\n' "$nome" | sed -n 's/-[0-9]\{8\}-[0-9]\{6\}\.dump$//p')"
  [ -n "$_p_banco" ] && [ "$(base_de "$_p_banco")" = "$base" ] ||
    recusar dump_de_outro_banco "o nome do dump não é de um banco desta Família (com -, informe --dump <nome>)"

  existe_banco "$fam_banco" || recusar_sem_banco_atual
  _p_bytes="$(psql_admin postgres -c "select pg_database_size('$fam_banco')" 2>/dev/null)" || fail "não consegui medir o banco atual"
  _p_livre="$(df -Pk /backups | awk 'NR == 2 { print $4 }')"
  [ "$_p_livre" -ge $((_p_bytes / 512 + 1)) ] ||
    recusar sem_espaco "livre $((_p_livre / 1024)) MB, preciso de $((_p_bytes / 524288 + 1)) MB (2x o banco atual)"

  # Primeiro nome livre: _r, _r2, _r3... Nome que já foi usado numa troca não volta.
  ler_registro
  novo="${base}_r"
  _p_n=1
  while existe_banco "$novo" || em_uso_no_central "$novo" || no_registro "$novo"; do
    _p_n=$((_p_n + 1))
    novo="${base}_r$_p_n"
  done
  nome_de_banco_valido "$novo" || recusar nome_longo "não há nome livre para o banco novo"

  # O restore.sh confere a soma, as pessoas e o retrato antes de entregar o banco e, se algo falhar, apaga só o que criou.
  set -- --conferir-familia --alvo "$id"
  [ -z "$op_dump" ] || set -- "$@" --dump "$op_dump"
  [ -z "$op_soma" ] || set -- "$@" --sha256 "$op_soma"
  [ "$op_sem_retrato" = 0 ] || set -- "$@" --sem-retrato
  exec "$BIN_DIR/restore.sh" "$@" "$origem" "$novo" <&3 3<&-
}

# ── Registro das trocas ─────────────────────────────────────────────────────
# Um arquivo por Família em /backups/restauracoes, uma linha por troca: hora, fase, ação, status anterior, banco de saída,
# banco de entrada e as versões dos dois. A última linha "iniciada" permite terminar ou desfazer uma troca que parou no meio.
REGISTROS=/backups/restauracoes

ler_registro() { # define reg_* com a última linha (vazios se não há registro)
  reg_fase="" reg_acao="" reg_status="" reg_de="" reg_para="" reg_versao_de="" reg_versao_para=""
  [ -e "$registro" ] || return 0
  [ "$(LC_ALL=C grep -Evc '^[0-9]+ (iniciada|concluida) (trocar|voltar) (active|blocked) [a-z0-9_]+ [a-z0-9_]+ [A-Za-z0-9_.-]+ [A-Za-z0-9_.-]+$' "$registro")" = 0 ] ||
    fail "o registro de trocas desta Família é inválido: $registro"
  IFS=' ' read -r _ reg_fase reg_acao reg_status reg_de reg_para reg_versao_de reg_versao_para <<FIM
$(tail -n 1 "$registro")
FIM
}

no_registro() { # no_registro <banco>: já participou de alguma troca
  [ -f "$registro" ] && awk -v b="$1" '$5 == b || $6 == b { achou = 1 } END { exit !achou }' "$registro"
}

anotar() { # anotar <iniciada|concluida|desfeita>: troca o arquivo inteiro de uma vez
  mkdir -p "$REGISTROS" && : > "$registro.tmp" || return 1
  if [ -f "$registro" ]; then
    # "iniciada" só acrescenta; as outras fecham a última linha, se ela ainda está "iniciada": é a desta troca.
    if [ "$1" = iniciada ]; then _an=p; else _an='${/^[0-9]* iniciada /d;};p'; fi
    sed -n "$_an" "$registro" > "$registro.tmp" || return 1
  fi
  [ "$1" = desfeita ] ||
    echo "$(date +%s) $1 $acao $anterior $de $para $versao_de $versao_para" >> "$registro.tmp" || return 1
  sync
  mv -f "$registro.tmp" "$registro" && sync
}

# ── Troca ───────────────────────────────────────────────────────────────────

permitir_conexoes() { # permitir_conexoes <banco> <true|false>
  psql_admin postgres -c "alter database \"$1\" allow_connections $2" >/dev/null 2>&1
}

esperar() { # em passos curtos, para uma interrupção ser atendida logo
  _es="$1"
  while [ "$_es" -gt 0 ]; do
    sleep 1
    _es=$((_es - 1))
  done
}

esperar_sem_conexoes() { # esperar_sem_conexoes <banco>
  _ec_fim=$(($(date +%s) + LIMITE_CONEXOES))
  while :; do
    _ec="$(psql_admin postgres -c "select count(*) from pg_stat_activity where datname = '$1'" 2>/dev/null)" || return 1
    [ "$_ec" != 0 ] || return 0
    [ "$(date +%s)" -lt "$_ec_fim" ] || return 1
    sleep 1
  done
}

fazer_backup() { # o backup.sh inteiro. 75 = só o envio para fora falhou: segue com aviso
  _fb=0
  _fb_saida="$("$BIN_DIR/backup.sh" 2>&1)" || _fb=$?
  say "$_fb_saida"
  [ "$_fb" != 75 ] || say "AVISO: o backup local está certo, mas a cópia para fora do servidor falhou"
  [ "$_fb" = 0 ] || [ "$_fb" = 75 ]
}

devolver_status() { # só devolve o que esta troca bloqueou, e nunca com um pedido de exclusão aberto
  if [ "$anterior" != blocked ]; then
    central -c "update public.households h set status = '$anterior', updated_at = now() where h.id = '$id' and h.status = 'blocked' and not exists (select 1 $PEDIDO_ABERTO)" || return 1
  fi
  _ds="$(central -c "select status from public.households where id = '$id'")" || return 1
  [ "$_ds" = "$anterior" ] || say "AVISO: o status da Família não voltou para \"$anterior\", está \"$_ds\": ele mudou durante a troca ou há um pedido de exclusão. Confira no painel"
}

desfazer() { # o central ainda aponta para o banco de saída: reabre, devolve o status e fecha a anotação
  permitir_conexoes "$de" true || return 1
  # O banco que entraria numa volta estava fechado antes dela.
  [ "$acao" != voltar ] || permitir_conexoes "$para" false || return 1
  [ "$bloqueada" = 0 ] || devolver_status || return 1
  anotar desfeita
}

em_troca=0
finish() {
  code=$?
  trap - EXIT
  trap '' INT TERM HUP PIPE
  # Quem diz se a troca valeu é o central. Nada aqui apaga banco.
  if [ "$em_troca" = 1 ]; then
    if ! carregar_familia "$id"; then
      say "ERRO: a troca parou e não consegui ler o banco central. Rode \"$acao\" de novo, ou \"voltar\""
    elif [ "$fam_banco" = "$para" ]; then
      say "ERRO: a Família já usa \"$para\", mas faltou terminar. Rode \"$acao\" de novo, ou \"voltar\""
    elif [ "$fam_banco" != "$de" ]; then
      say "ERRO: a troca parou porque o central passou a apontar para outro banco. Confira no painel antes de continuar"
    elif desfazer; then
      say "nada foi trocado: a Família continua no banco \"$de\""
    else
      say "ERRO: a troca parou e não consegui desfazer. Rode \"voltar\""
    fi
    [ "$code" -ne 0 ] || code=1
  fi
  exit "$code"
}

# Troca o banco da Família de $de para $para. Uma queda em qualquer ponto é resolvida rodando a mesma ação de novo, ou "voltar".
mover() { # usa id, acao, de, para, versao_de, versao_para, anterior, retomando
  bloqueada="$retomando"
  trap finish EXIT
  trap 'exit 130' INT TERM
  trap '' HUP PIPE # com o terminal fechado, a troca segue até o fim

  if [ "$fam_banco" = "$de" ]; then
    # passo 1: anota o status anterior
    em_troca=1
    [ "$retomando" = 1 ] || anotar iniciada || { em_troca=0; fail "não consegui gravar o registro da troca: nada mudou"; }
    permitir_conexoes "$de" true || fail "não consegui abrir o banco \"$de\""

    # passo 2: bloqueia a Família
    _m_de="'$anterior'"
    [ "$retomando" = 0 ] || _m_de="'$anterior', 'blocked'"
    bloqueada=1 # antes do update: uma interrupção logo depois dele também devolve o status
    _m="$(central -c "update public.households set status = 'blocked', updated_at = now() where id = '$id' and db_name = '$de' and status in ($_m_de) returning 1")" ||
      fail "não consegui bloquear a Família"
    [ "$_m" = 1 ] || { bloqueada="$retomando"; fail "a Família mudou no central enquanto a troca começava"; }
    say "Família bloqueada. Esperando o app fechar as conexões"
    esperar "$ESPERA_CONEXOES"

    # passo 3: ninguém mais usa o banco
    esperar_sem_conexoes "$de" || fail "o banco \"$de\" continua em uso"

    # passo 4: backup da situação atual e banco de saída fechado
    if ! fazer_backup; then
      # Na volta, o banco que sai pode estar com defeito: ele fica guardado, então nada se perde.
      [ "$acao" = voltar ] || fail "o backup falhou"
      say "AVISO: o backup falhou, mas a volta segue: o banco \"$de\" fica guardado por 7 dias"
    fi
    permitir_conexoes "$de" false && esperar_sem_conexoes "$de" || fail "não consegui fechar o banco \"$de\""
    permitir_conexoes "$para" true || fail "não consegui abrir o banco \"$para\""

    # passo 5: a troca, tudo ou nada. Daqui em diante, uma interrupção não para mais no meio
    trap '' INT TERM
    _m="$(central -c "with f as (
        update public.households h set db_name = '$para', schema_version = nullif('$versao_para', '-'), updated_at = now()
        where h.id = '$id' and h.db_name = '$de' and h.status = 'blocked' and not exists (select 1 $PEDIDO_ABERTO)
        returning h.id)
      insert into public.admin_audit (action, household_id, detail)
      select 'household_database_switched', id, jsonb_build_object('action', '$acao', 'from', '$de', 'to', '$para') from f
      returning 1")" || fail "a troca no banco central falhou"
    [ "$_m" = 1 ] || fail "a Família mudou no central durante a troca"
  fi

  # passo 6: a Família já usa o banco novo. Só "voltar" desfaz
  trap '' INT TERM # de novo: quem retoma não passa pelo passo 5
  em_troca=1
  esperar "$ESPERA_CACHE"

  # passo 7: devolve o status anterior
  devolver_status || fail "não consegui devolver o status da Família"
  anotar concluida || fail "não consegui gravar o registro da troca"
  em_troca=0

  # passo 8: backup do banco que entrou em uso
  backup_final
}

backup_final() {
  fazer_backup || fail "a Família já usa o banco \"$para\", mas o backup dele falhou: corrija e rode backup.sh"
  say "ok: a Família usa o banco \"$para\". O banco \"$de\" fica guardado e fechado por 7 dias: depois, \"descartar\""
}

terminar() { # a troca do registro já valeu: só falta o fim. Sem a lista, segue com aviso, para o Drive fora do ar não prender a Família
  recusas_do_fim
  ler_lista || say "AVISO: a lista de exclusões não está confiável ($exclusoes_erro): confira depois se esta Família não está nela"
  ! familia_vista "$id" || recusar familia_excluida "esta Família está na lista de exclusões: a troca não será terminada"
  de="$reg_de"
  para="$reg_para"
  versao_de="$reg_versao_de"
  versao_para="$reg_versao_para"
  anterior="$reg_status"
  retomando=1
  say "a Família já usa o banco \"$para\": terminando o que faltou"
  mover
}

confirmar() { # confirmar <banco>
  say "para confirmar, digite o nome do banco: $1"
  _c=""
  IFS= read -r _c <&3 || true
  [ "$_c" = "$1" ] || fail "não confirmado: nada mudou"
}

trocar() { # trocar <banco novo>
  # Antes de tudo: sem a estrutura do banco novo aprovada, nada é lido dele e nada muda.
  conferir_catalogo "$1" || recusar catalogo "a conferência da estrutura do banco restaurado ainda não está disponível: a troca não é possível"

  abrir_familia
  ler_registro
  para="$1"
  acao=trocar
  retomando=0
  if [ "$reg_fase" = iniciada ]; then
    [ "$reg_acao" = trocar ] && [ "$reg_para" = "$para" ] ||
      recusar troca_pendente "há outra troca pela metade: termine com \"$reg_acao\" ou \"voltar\""
    if [ "$fam_banco" = "$para" ]; then
      terminar
      return 0
    fi
    retomando=1
  elif [ "$reg_acao $reg_para $fam_banco" = "trocar $para $para" ]; then
    recusas_do_fim
    de="$reg_de"
    backup_final
    return 0
  fi

  recusas_da_familia
  [ "$(base_de "$para")" = "$base" ] && [ "$para" != "$base" ] || recusar banco_de_outra_familia "\"$para\" não é um banco restaurado desta Família"
  existe_banco "$para" || recusar banco_inexistente "o banco \"$para\" não existe: rode antes o \"preparar\""
  if [ "$retomando" = 1 ]; then
    de="$reg_de"
    versao_de="$reg_versao_de"
    anterior="$reg_status"
    [ "$fam_banco" = "$de" ] || recusar dado_invalido "o central aponta para outro banco"
  else
    de="$fam_banco"
    versao_de="$fam_versao"
    anterior="$fam_status"
    ! em_uso_no_central "$para" && ! no_registro "$para" || recusar banco_ja_usado "\"$para\" já esteve em uso: prepare outro"
  fi
  existe_banco "$de" || recusar_sem_banco_atual
  versao_para="$catalogo_versao"
  banco_fechado "$para" || recusar banco_aberto "\"$para\" está aberto para PUBLIC ou finah_admin"

  ler_pessoas psql_admin "$para" || recusar dump_estrutura "não consegui ler as pessoas do banco novo"
  cruzar_pessoas "$id" || fail "não consegui ler o banco central"
  conferir_dono_dos_dados || exit 1
  relatar_pessoas || recusar pessoas_diferentes "as pessoas do banco novo e do central precisam ser as mesmas"
  [ "$(quantos ativo)" != 0 ] || recusar sem_membro_ativo "a Família não tem nenhum vínculo ativo"

  say "ATENÇÃO: avise antes, fora do app, as duas pessoas da Família (texto e passos no docs/GUIA.md)."
  say "O que foi lançado depois da data do backup restaurado some da tela, e o Finah fica alguns minutos sem acesso para elas."
  confirmar "$para"
  mover
}

voltar() {
  abrir_familia
  ler_registro
  retomando=0
  case "$reg_fase $reg_acao" in
    "iniciada trocar" | "iniciada voltar")
      retomando=1
      anterior="$reg_status"
      if [ "$reg_acao" = trocar ] && [ "$fam_banco" = "$reg_de" ]; then
        # A troca parou antes de valer: só arruma o que ela deixou.
        acao=trocar
        de="$reg_de"
        para="$reg_para"
        bloqueada=1
        desfazer || fail "não consegui desfazer a troca: rode \"voltar\" de novo"
        say "ok: a troca que tinha parado foi desfeita. A Família continua no banco \"$de\""
        return 0
      elif [ "$reg_acao" = voltar ] && [ "$fam_banco" = "$reg_para" ]; then
        acao=voltar
        terminar
        return 0
      fi
      ;;
    "concluida trocar")
      [ "$fam_banco" = "$reg_para" ] || recusar dado_invalido "o central aponta para outro banco"
      anterior="$fam_status"
      ;;
    "concluida voltar")
      [ "$fam_banco" = "$reg_para" ] || recusar dado_invalido "o central aponta para outro banco"
      recusas_do_fim
      de="$reg_de"
      para="$reg_para"
      backup_final
      return 0
      ;;
    *) recusar sem_troca "não há troca registrada para esta Família" ;;
  esac
  acao=voltar
  if [ "$reg_acao" = trocar ]; then
    de="$reg_para"
    para="$reg_de"
    versao_de="$reg_versao_para"
    versao_para="$reg_versao_de"
  else
    de="$reg_de"
    para="$reg_para"
    versao_de="$reg_versao_de"
    versao_para="$reg_versao_para"
  fi
  [ "$fam_banco" = "$de" ] || recusar dado_invalido "o central aponta para outro banco"
  recusas_da_familia
  existe_banco "$para" || recusar banco_inexistente "o banco de antes, \"$para\", já foi apagado"
  say "ATENÇÃO: o que foi lançado depois da troca some da tela. Avise antes, fora do app, as duas pessoas da Família."
  confirmar "$para"
  # Uma troca que valeu mas não terminou vira uma volta nova, com o status que havia antes dela.
  if [ "$retomando$reg_acao" = 1trocar ]; then
    anotar iniciada || fail "não consegui gravar o registro da troca: nada mudou"
  fi
  mover
}

# ── descartar ───────────────────────────────────────────────────────────────

descartar() { # descartar <banco>
  [ "$(base_de "$1")" = "$base" ] || recusar banco_de_outra_familia "\"$1\" não é um banco desta Família"
  ! em_uso_no_central "$1" || recusar banco_em_uso "\"$1\" está em uso"
  existe_banco "$1" || recusar banco_inexistente "o banco \"$1\" não existe"
  ler_registro
  if [ "$reg_fase" = iniciada ]; then
    recusar troca_pendente "há uma troca pela metade: termine com \"$reg_acao\" ou \"voltar\""
  fi
  if no_registro "$1"; then
    _d_saida="$(awk -v b="$1" '$2 == "concluida" && $5 == b { h = $1 } END { print h }' "$registro")"
    [ -n "$_d_saida" ] && [ $(($(date +%s) - _d_saida)) -ge "$PRAZO_ANTIGO" ] ||
      recusar prazo "\"$1\" saiu de uso há menos de 7 dias"
  elif [ "$1" = "$base" ]; then
    recusar sem_registro "não há registro de quando \"$1\" saiu de uso"
  fi
  confirmar "$1"
  apagar_banco "$1" || fail "não consegui apagar o banco \"$1\""
  say "ok: o banco \"$1\" foi apagado"
}

# ── Início ──────────────────────────────────────────────────────────────────

[ $# -ge 1 ] || uso
comando="$1"
shift
op_dump=""
op_soma=""
op_sem_retrato=0
if [ "$comando" = preparar ]; then
  while [ $# -gt 0 ]; do
    case "$1" in
      --sem-retrato) op_sem_retrato=1 ;;
      --dump | --sha256)
        [ $# -ge 2 ] && [ -n "$2" ] || uso
        if [ "$1" = --dump ]; then op_dump="$2"; else op_soma="$2"; fi
        shift
        ;;
      -?*) uso ;;
      *) break ;;
    esac
    shift
  done
fi
case "$comando $#" in
  "preparar 2" | "trocar 2" | "voltar 1" | "descartar 2") ;;
  *) uso ;;
esac
id="$1"
uuid_valido "$id" || recusar id_invalido "o household_id não é válido"
[ $# -eq 1 ] || [ -n "$2" ] || uso

# Uma execução por vez. O descritor fica aberto até o fim, também no restore.sh e no backup.sh chamados daqui.
exec 9>/tmp/familia-restaurar.lock
flock -n 9 || fail "já existe uma restauração de Família em andamento"

case "$comando" in
  preparar)
    abrir_familia
    preparar "$2"
    ;;
  trocar)
    nome_de_banco_valido "$2" || recusar banco_de_outra_familia "nome de banco inválido"
    trocar "$2"
    ;;
  voltar) voltar ;;
  descartar)
    abrir_familia
    descartar "$2"
    ;;
esac
