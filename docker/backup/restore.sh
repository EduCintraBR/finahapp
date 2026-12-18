#!/bin/sh
# Restaura um dump num banco NOVO e confere com o retrato gravado no momento do backup (.retrato).
# Nunca apaga nem sobrescreve um banco que já existia: destino existente é recusado. Se algo falhar, só o banco criado
# nesta execução é apagado. Nem a chave privada nem o dump decifrado passam pelo disco.
#
#   restore.sh [opções] <latest|latest:banco|latest:household_id|latest:legado|arquivo.dump|arquivo.dump.age|-> [destino]
#
#   docker compose exec backup restore.sh latest                                     # último diário da Família principal → finah_restore
#   docker compose exec backup restore.sh latest:finah_central finah_central_restore # último diário do central
#   docker compose exec backup restore.sh latest:<household_id> hh_restore           # último diário de uma Família por UUID
#   docker compose exec backup restore.sh latest:legado finah_legado_restore         # último diário legado em /backups/daily (explícito)
#   docker compose exec backup restore.sh /backups/households/<id>/daily/X.dump meu_teste
#
# Com "-", o dump já decifrado chega pela entrada padrão (preferido para as cópias do Drive). Exige --alvo, --dump e a
# prova do que chegou (o .retrato do alvo ou a soma SHA-256).
# Com AGE_IDENTITY=/dev/stdin, a chave chega pela entrada padrão e o .dump.age é decifrado aqui. Ver docs/GUIA.md.
#
#   --alvo <household_id|central|legado>  de quem é o dump (escolhe o .retrato e a soma guardados)
#   --dump <nome>                         nome do dump que chega por "-" (ex.: finah-20261213-030000.dump)
#   --sha256 <soma>                       soma SHA-256 do dump aberto
#   --sem-retrato                         segue sem comparar com o .retrato, com aviso (dump antigo)
#   --conferir-familia                    recusa o dump se as pessoas dele não forem da Família de --alvo (familia-restaurar.sh)
#
# Para promover o restore a banco principal, veja "Restaurar" no docs/GUIA.md.
set -eu
# Sem pipefail, uma chave errada ou um arquivo cortado passaria despercebido no meio da ligação age → pg_restore.
(set -o pipefail) 2>/dev/null || { echo "[restore] este sh não aceita pipefail"; exit 1; }
umask 077
# A entrada padrão traz a chave ou o dump: fica guardada no descritor 3 e nenhum outro comando a consome.
exec 3<&0 </dev/null

BIN_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$BIN_DIR/banco-novo.sh"
. "$BIN_DIR/restauracao.sh"

# Terminal fechado não pode parar a limpeza no meio.
say() { echo "[restore] $*" || true; }
fail() { say "$*"; exit 1; }
uso() { fail "uso: restore.sh [--alvo <household_id|central|legado>] [--dump <nome>] [--sha256 <soma>] [--sem-retrato] <latest|latest:banco|latest:household_id|latest:legado|arquivo|-> [banco_destino]"; }

src=""
target=""
alvo=""
dump_nome=""
soma_dump=""
sem_retrato=0
conferir_familia=0
posicao=0
while [ $# -gt 0 ]; do
  case "$1" in
    --sem-retrato) sem_retrato=1 ;;
    --conferir-familia) conferir_familia=1 ;;
    --alvo | --dump | --sha256)
      [ $# -ge 2 ] && [ -n "$2" ] || uso
      case "$1" in
        --alvo) alvo="$2" ;;
        --dump) dump_nome="$2" ;;
        --sha256) soma_dump="$2" ;;
      esac
      shift
      ;;
    -?*) uso ;;
    *)
      posicao=$((posicao + 1))
      case "$posicao" in
        1) src="$1" ;;
        2) target="$1" ;;
        *) uso ;;
      esac
      ;;
  esac
  shift
done
[ -n "$src" ] || uso
target="${target:-finah_restore}"

nome_de_banco_valido "$target" || fail "nome de banco inválido: use letras minúsculas, números e _ (até 63)"
banco_reservado "$target" && fail "o destino não pode ser um banco do próprio Postgres"
[ "$target" != "${PGDATABASE:-finah}" ] || fail "o destino não pode ser o banco em uso (${PGDATABASE:-finah})"
[ "$target" != "$CENTRAL_DB" ] || fail "o destino não pode ser o banco central ($CENTRAL_DB)"

nome_de_dump_valido() { # <banco>-AAAAMMDD-HHMMSS.dump, sem caminho
  [ "$(printf '%s\n' "$1" | sed -n '/^[a-z_][a-z0-9_]*-[0-9]\{8\}-[0-9]\{6\}\.dump$/p')" = "$1" ]
}

soma_valida() { # 64 dígitos hexadecimais minúsculos
  case "$1" in *[!0123456789abcdef]*) return 1 ;; esac
  [ "${#1}" -eq 64 ]
}

if [ -n "$soma_dump" ]; then
  soma_dump="$(printf '%s' "$soma_dump" | tr 'ABCDEF' 'abcdef')"
  soma_valida "$soma_dump" || fail "--sha256 inválido: são 64 dígitos hexadecimais"
fi

# Subpasta do alvo dentro de /backups ("." no legado), a mesma que o backup.sh usa.
sub=""
case "$alvo" in
  '') ;;
  central) sub=central ;;
  legado) sub=. ;;
  *)
    uuid_valido "$alvo" || fail "alvo inválido em --alvo: use o household_id, central ou legado"
    sub="households/$alvo"
    ;;
esac
if [ "$conferir_familia" = 1 ]; then
  uuid_valido "$alvo" || fail "--conferir-familia precisa de --alvo <household_id>"
  . "$BIN_DIR/familia.sh"
fi

if [ -n "${AGE_IDENTITY:-}" ] && [ "$AGE_IDENTITY" != /dev/stdin ]; then
  fail "a chave privada não pode vir de um arquivo: use AGE_IDENTITY=/dev/stdin e mande a chave pela entrada padrão"
fi
if [ "$src" = - ]; then
  [ -z "${AGE_IDENTITY:-}" ] || fail "com -, a entrada padrão é o dump já decifrado: não use AGE_IDENTITY"
  [ -n "$sub" ] || fail "com -, informe de quem é o dump: --alvo <household_id|central|legado>"
  [ -n "$dump_nome" ] || fail "com -, informe o nome do dump: --dump <banco>-AAAAMMDD-HHMMSS.dump"
  dump_nome="${dump_nome%.age}"
  nome_de_dump_valido "$dump_nome" || fail "nome de dump inválido em --dump: use <banco>-AAAAMMDD-HHMMSS.dump"
  [ ! -t 3 ] || fail "com -, o dump precisa chegar por uma ligação (|), não pelo teclado"
elif [ -n "$dump_nome" ]; then
  fail "--dump só vale com -"
fi

latest_kind=""
latest_arg=""
case "$src" in
  latest)
    latest_kind=db
    latest_arg="${PGDATABASE:-finah}"
    ;;
  latest:legado)
    latest_kind=legado
    latest_arg="${PGDATABASE:-finah}"
    ;;
  latest:*)
    latest_arg="${src#latest:}"
    if uuid_valido "$latest_arg"; then
      latest_kind=uuid
    elif nome_de_banco_valido "$latest_arg" && ! banco_reservado "$latest_arg"; then
      latest_kind=db
    else
      echo "[restore] alvo inválido em latest:<banco|household_id|legado>: $latest_arg"
      exit 1
    fi
    ;;
esac

if [ -z "$latest_kind" ] && [ "$src" != - ] && [ ! -f "$src" ]; then
  echo "[restore] arquivo não encontrado: $src"
  exit 1
fi

alvos_ativos="$(listar_alvos todos)" || { echo "[restore] não consegui listar os bancos em uso"; exit 1; }
bancos_ativos="$(printf '%s\n' "$alvos_ativos" | awk '{print $2}')"
case " $(printf '%s' "$bancos_ativos" | tr '\n' ' ') " in
  *" $target "*) echo "[restore] o destino não pode ser um banco em uso ($target)"; exit 1 ;;
esac

limpar_sobras_de_papel "$bancos_ativos" ||
  say "AVISO: não consegui limpar a sobra de uma restauração interrompida (esta continua)"

# O create database também recusaria, mas aqui a mensagem diz o que fazer.
existe="$(psql -X -tAq -v ON_ERROR_STOP=1 -d postgres -c "select exists (select 1 from pg_catalog.pg_database d where d.datname = '$target')")" ||
  fail "não consegui conferir se o banco \"$target\" já existe"
[ "$existe" = f ] ||
  fail "o banco \"$target\" já existe e não foi alterado: escolha outro nome (ex.: restore.sh latest finah_restore_2) ou apague o antigo antes, como no docs/GUIA.md"

subpasta_do_banco() { # subpasta_do_banco <db>
  printf '%s\n' "$alvos_ativos" | awk -v d="$1" '$2 == d { print $3; exit }'
}

case "$latest_kind" in
  db)
    sub_latest="$(subpasta_do_banco "$latest_arg")"
    if [ -z "$sub_latest" ] && [ "$latest_arg" = "$CENTRAL_DB" ]; then
      sub_latest=central
    fi
    src=""
    if [ -n "$sub_latest" ] && [ "$sub_latest" != "." ]; then
      pasta_nova="$(alvo_caminho /backups "$sub_latest")/daily"
      src="$(ls -1t "$pasta_nova/$latest_arg"-*.dump 2>/dev/null | head -n 1)"
      [ -n "$src" ] || {
        echo "[restore] nenhum backup em $pasta_nova para $latest_arg (para backup legado, use latest:legado ou informe o arquivo)"
        exit 1
      }
    elif [ "$sub_latest" = "." ]; then
      # Com backup já nas pastas novas, o de /backups/daily pode estar velho: exigir o alvo explícito.
      for novo in /backups/central/*/*.dump /backups/households/*/*/*.dump; do
        [ ! -e "$novo" ] || {
          echo "[restore] há backup em central/ ou households/: use latest:<household_id> ou latest:legado"
          exit 1
        }
      done
      src="$(ls -1t /backups/daily/"$latest_arg"-*.dump 2>/dev/null | head -n 1)"
      [ -n "$src" ] || { echo "[restore] nenhum backup local encontrado em /backups/daily para $latest_arg"; exit 1; }
    else
      echo "[restore] nenhum backup mapeado para $latest_arg (informe o caminho do arquivo ou use latest:legado)"
      exit 1
    fi
    ;;
  legado)
    src="$(ls -1t /backups/daily/"$latest_arg"-*.dump 2>/dev/null | head -n 1)"
    [ -n "$src" ] || { echo "[restore] nenhum backup legado em /backups/daily para $latest_arg"; exit 1; }
    ;;
  uuid)
    src="$(ls -1t "/backups/households/$latest_arg/daily/"*.dump 2>/dev/null | head -n 1)"
    [ -n "$src" ] || { echo "[restore] nenhum backup em /backups/households/$latest_arg/daily"; exit 1; }
    ;;
esac

# Nome do dump e subpasta dele: pela opção --alvo ou pela pasta do arquivo (.../central/daily, .../households/<id>/daily).
vizinho=""
if [ "$src" = - ]; then
  nome="$dump_nome"
else
  [ -f "$src" ] || fail "arquivo não encontrado: $src"
  nome="$(basename "${src%.age}")"
  vizinho="${src%.age}"
  vizinho="${vizinho%.dump}.retrato"
  pasta="$(cd "$(dirname "$src")" && pwd)"
  sub_arquivo=""
  case "$pasta" in
    /backups/daily | /backups/weekly) sub_arquivo=. ;;
    */central/daily | */central/weekly) sub_arquivo=central ;;
    */households/*/daily | */households/*/weekly)
      _id="${pasta%/*}"
      _id="${_id##*/}"
      ! uuid_valido "$_id" || sub_arquivo="households/$_id"
      ;;
  esac
  if [ -n "$sub" ] && [ -n "$sub_arquivo" ] && [ "$sub" != "$sub_arquivo" ]; then
    fail "o arquivo está na pasta de outro alvo ($sub_arquivo), não de --alvo $alvo"
  fi
  sub="${sub:-$sub_arquivo}"
fi

retrato=""
arquivo_somas=""
if [ -n "$sub" ] && nome_de_dump_valido "$nome"; then
  base="$(alvo_caminho /backups "$sub")"
  retrato="$base/daily/${nome%.dump}.retrato"
  arquivo_somas="$base/somas/${nome%.dump}.sha256"
fi
# Arquivo avulso: vale o retrato que está ao lado dele.
if [ -n "$vizinho" ] && [ ! -f "$retrato" ]; then retrato="$vizinho"; fi

soma_guardada() { # soma_guardada <nome do arquivo>: a soma dele no arquivo de somas (formato do sha256sum)
  awk -v nome="$1" '{ n = $2; sub(/^\*/, "", n); sub(/^.*\//, "", n); if (n == nome) { print $1; exit } }' "$arquivo_somas"
}

soma_age=""
if [ -n "$arquivo_somas" ] && [ -f "$arquivo_somas" ]; then
  guardada="$(soma_guardada "$nome")"
  soma_valida "$guardada" || fail "o arquivo de somas não traz uma soma válida de $nome: $arquivo_somas"
  [ -z "$soma_dump" ] || [ "$soma_dump" = "$guardada" ] || fail "--sha256 é diferente da soma guardada de $nome"
  soma_dump="$guardada"
  soma_age="$(soma_guardada "$nome.age")"
  [ -z "$soma_age" ] || soma_valida "$soma_age" || fail "o arquivo de somas não traz uma soma válida de $nome.age: $arquivo_somas"
fi

if [ "$sem_retrato" = 0 ]; then
  [ -f "$retrato" ] ||
    fail "não achei o .retrato deste dump: informe --alvo <household_id|central|legado> ou, se ele não existir mais, use --sem-retrato (com -, junto com --sha256)"
  ler_retrato "$retrato" || fail "retrato incompleto ou inválido: $retrato"
elif [ "$src" = - ] && [ -z "$soma_dump" ]; then
  fail "com - e --sem-retrato, informe --sha256 <soma do dump aberto>: sem um dos dois, nada prova o que chegou"
else
  say "AVISO: --sem-retrato: linhas e saldos NÃO serão conferidos"
fi
[ -n "$soma_dump" ] || say "AVISO: sem soma SHA-256 guardada: não dá para provar que este é o arquivo que o backup gerou"

conferir_soma() { # conferir_soma <soma esperada> <arquivo>
  _soma="$(sha256sum < "$2" | cut -d' ' -f1)" || fail "não consegui ler $2"
  [ "$_soma" = "$1" ] || fail "a soma SHA-256 não confere: o arquivo foi alterado ou está incompleto. Nada foi restaurado"
}

origem="$src"
case "$src" in
  -) origem="$nome (entrada padrão)" ;;
  *.age)
    [ -n "${AGE_IDENTITY:-}" ] ||
      fail "backup cifrado: decifre fora do servidor e mande por -, ou use AGE_IDENTITY=/dev/stdin com a chave na entrada padrão"
    [ ! -t 3 ] || fail "a chave precisa chegar por uma ligação (| ou <), não pelo teclado"
    if [ -n "$soma_age" ]; then
      conferir_soma "$soma_age" "$src"
    else
      say "AVISO: sem soma guardada do arquivo cifrado: ele não foi conferido antes de abrir"
    fi
    ;;
  *) [ -z "$soma_dump" ] || conferir_soma "$soma_dump" "$src" ;;
esac

# Os objetos restaurados ficam com o finah_provisioner, nunca com o superusuário.
tem_provisioner="$(psql -X -tAq -v ON_ERROR_STOP=1 -d postgres -c "select exists (select 1 from pg_catalog.pg_roles where rolname = 'finah_provisioner')")" ||
  fail "não consegui conferir os papéis do banco"
[ "$tem_provisioner" = t ] ||
  fail "o papel finah_provisioner não existe neste servidor: rode antes o serviço migrate (docker compose run --rm migrate). Nada foi restaurado"

WORK=""
soma_pid=""
criado=0 # só vira 1 depois que este script criou o banco: nenhum outro é apagado
finish() {
  code=$?
  trap - EXIT
  trap '' INT TERM HUP PIPE
  # Interrompida antes de anotar o processo da soma: o último processo criado que não é a vigia é ele.
  if [ -z "$soma_pid" ] && [ -n "$WORK" ] && [ "${!-}" != "$vigia_pid" ]; then soma_pid="${!-}"; fi
  # -9: logo depois de criado, o processo ainda perde um TERM e ficaria parado no fluxo já apagado.
  if [ -n "$soma_pid" ]; then
    kill -9 "$soma_pid" 2>/dev/null || true
    wait "$soma_pid" 2>/dev/null || true
  fi
  [ -z "$WORK" ] || rm -rf "$WORK"
  # Um sinal durante a criação chega antes do criado=1: aí quem prova que o banco é desta execução é o dono dele.
  if [ "$code" -ne 0 ] && { [ "$criado" = 1 ] || banco_do_papel "$target" "$papel"; }; then
    if apagar_banco "$target" "$papel"; then
      say "o banco \"$target\", criado nesta execução, foi apagado"
    else
      say "ERRO: não consegui apagar o banco \"$target\", criado nesta execução: apague à mão"
    fi
  fi
  descartar_papel_e_banco "$target" ||
    say "ERRO: não consegui apagar o papel temporário: a próxima restauração apaga"
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP PIPE

# Restaura o que chega pela entrada e calcula a soma no caminho. O fluxo (fifo) não guarda nada em disco.
restaurar_fluxo() {
  tee "$WORK/fluxo" | { restaurar_dump "$target" && cat >/dev/null; }
}

say "$origem → banco novo \"$target\""
abrir_papel || fail "não consegui criar o papel temporário da restauração"
criar_banco_fechado "$target" "$papel" || fail "não consegui criar o banco \"$target\""
criado=1

restaurou=0
case "$src" in
  - | *.age)
    WORK="$(mktemp -d)" && mkfifo "$WORK/fluxo" || fail "não consegui criar a pasta temporária"
    # Até o fluxo abrir, a soma fica parada: não pode segurar a saída, a entrada, a vigia nem a trava de quem chamou.
    (
      exec > "$WORK/soma" 2>/dev/null 3<&- 8>&- 9>&-
      exec sha256sum < "$WORK/fluxo"
    ) &
    soma_pid=$!
    set -o pipefail
    if [ "$src" = - ]; then
      restaurar_fluxo <&3 || restaurou=1
    else
      age --decrypt --identity - "$src" <&3 | restaurar_fluxo || restaurou=1
    fi
    set +o pipefail
    if [ "$restaurou" = 0 ]; then
      wait "$soma_pid" || fail "não consegui calcular a soma SHA-256 do dump"
      soma_pid=""
      soma_lida="$(cut -d' ' -f1 "$WORK/soma")"
      [ -z "$soma_dump" ] || [ "$soma_lida" = "$soma_dump" ] || fail "falhou: a soma SHA-256 do dump aberto não confere"
      rm -rf "$WORK"
      WORK=""
    fi
    ;;
  *) restaurar_dump "$target" "$src" || restaurou=1 ;;
esac
[ "$restaurou" = 0 ] || fail "falhou: o dump não restaurou (arquivo cortado ou corrompido, ou chave errada)"

if [ "$conferir_familia" = 1 ]; then
  conferir_dump_da_familia "$target" "$alvo" "$nome" || fail "falhou: este dump não serve para esta Família"
fi

if [ "$sem_retrato" = 0 ]; then
  code_retrato=0
  comparar_com_retrato restore "$target" "$target" "$retrato" || code_retrato=$?
  case "$code_retrato" in
    0) ;;
    1) fail "falhou: o banco restaurado é diferente do retrato do backup" ;;
    *) fail "falhou: não consegui ler o banco restaurado" ;;
  esac
fi

# O banco principal tem a fila do worker, que traz funções, mesmo quando já é o de uma Família: a regra dele é própria. O
# familia-restaurar.sh não atende a Família principal: ali a regra é sempre a da Família.
funcoes=so_gatilhos
case "$conferir_familia $sub" in
  1*) funcoes=sem_funcoes ;;
  *" .") funcoes=so_fila ;;
  *" households/"*)
    funcoes=sem_funcoes
    [ "${nome%-????????-??????.dump}" != "${PGDATABASE:-finah}" ] || funcoes=so_fila
    ;;
  # Arquivo avulso, sem --alvo: só o nome diz que é o banco principal.
  *" ") [ "${nome%-????????-??????.dump}" != "${PGDATABASE:-finah}" ] || funcoes=so_fila ;;
esac
entregar_banco "$target" "$funcoes" || fail "falhou: não consegui passar o banco \"$target\" para o finah_provisioner"
banco_fechado "$target" || fail "falhou: o banco \"$target\" ficou aberto para PUBLIC ou finah_admin"
criado=0 # entregue e conferido: se só a mensagem final falhar, o banco fica

if [ "$sem_retrato" = 0 ]; then
  say "ok: banco \"$target\" criado a partir de $nome e igual ao retrato do backup"
else
  say "ok: banco \"$target\" criado a partir de $nome, SEM comparar com o retrato"
fi
