# Lista das Famílias excluídas. Leitura única, para todo script que restaura ou apaga dados de uma Família.
# Fica em /backups/exclusoes.txt e em <RCLONE_REMOTE>/exclusoes.txt, uma Família por linha: "<household_id> <AAAA-MM-DD>".
# A 1ª linha pode ser o cabeçalho "# finah-exclusoes v1": um arquivo só com ele quer dizer que nunca houve exclusão.
# Carregado com ".", depois do banco-novo.sh e com say() definido.
EXCLUSOES_LOCAL=/backups/exclusoes.txt
EXCLUSOES_LINHA='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} [0-9]{4}-[0-9]{2}-[0-9]{2}$'
exclusoes_ids=""  # união das duas listas, separada por espaços
exclusoes_erro="" # motivo da recusa
exclusoes_lidas="" # texto das cópias que responderam, mesmo quando a leitura falha

# O timeout do busybox deixa um vigia vivo por até 1 s depois do fim: sem fechar o 9, ele seguraria a trava de quem chamou.
# Em segundo plano, com wait, para um sinal ser atendido na hora.
exclusoes_rclone() {
  timeout 120 rclone --config /config/rclone/rclone.conf "$@" 2>/dev/null 9>&- &
  _le_pid=$!
  _le_rclone=0
  wait "$_le_pid" || _le_rclone=$?
  _le_pid=""
  return "$_le_rclone"
}

exclusoes_limpar() {
  [ -z "$_le_pid" ] || kill "$_le_pid" 2>/dev/null || true
  [ -z "$_le_dir" ] || rm -rf "$_le_dir"
}

exclusoes_linhas() { # exclusoes_linhas <arquivo>: só as linhas de Família; falha se alguma linha for inválida
  [ -s "$1" ] || return 1 # nem o cabeçalho: arquivo cortado
  _el="$(sed '1{/^# finah-exclusoes v1$/d;}' "$1")" || return 1
  [ -n "$_el" ] || return 0
  [ "$(printf '%s\n' "$_el" | LC_ALL=C grep -Evc "$EXCLUSOES_LINHA")" = 0 ] || return 1
  printf '%s\n' "$_el"
}

# Lê as duas listas e define exclusoes_ids com a união. Falha (e define exclusoes_erro) se não der para confiar nela:
# sem_lista, lista_local_indisponivel, drive_indisponivel, lista_invalida ou lista_incompleta.
# Uma cópia ausente é refeita a partir da outra, com aviso. Erro de acesso nunca conta como ausência.
# Um sinal durante a leitura apaga a pasta temporária e sai. No fim os sinais voltam ao padrão: chame antes dos seus traps.
ler_exclusoes() { # ler_exclusoes <ids que o central já dá como excluídos e que têm de estar na lista>
  exclusoes_ids=""
  exclusoes_erro=lista_local_indisponivel
  exclusoes_lidas=""
  _le_dir=""
  _le_pid=""
  _le_code=0
  trap 'exclusoes_limpar; exit 130' INT TERM HUP PIPE
  { _le_dir="$(mktemp -d)" && ler_exclusoes_em "$_le_dir" "$1"; } || _le_code=1
  for _le_f in local drive; do
    [ ! -e "${_le_dir:-/dev/null}/$_le_f" ] || exclusoes_lidas="$exclusoes_lidas $(cat "$_le_dir/$_le_f")" || _le_code=1
  done
  exclusoes_limpar
  trap - INT TERM HUP PIPE
  [ "$_le_code" = 1 ] || exclusoes_erro=""
  return "$_le_code"
}

ler_exclusoes_em() { # ler_exclusoes_em <pasta temporária> <ids excluídos no central>
  _ll_local=0
  _ll_drive=0
  if [ -e "$EXCLUSOES_LOCAL" ] || [ -L "$EXCLUSOES_LOCAL" ]; then
    [ -f "$EXCLUSOES_LOCAL" ] && cat "$EXCLUSOES_LOCAL" > "$1/local" && _ll_local=1 || _ll_local=erro
  fi

  exclusoes_erro=drive_indisponivel
  remoto_valido "${RCLONE_REMOTE:-}" || return 1
  _ll_remoto="$(normalizar_remoto "$RCLONE_REMOTE")"
  exclusoes_rclone lsf "$_ll_remoto" --files-only --include /exclusoes.txt > "$1/nomes" || return 1
  _ll_nomes="$(cat "$1/nomes")" || return 1
  case "$_ll_nomes" in
    '') ;;
    exclusoes.txt)
      exclusoes_rclone cat "$_ll_remoto/exclusoes.txt" > "$1/drive" || return 1
      _ll_drive=1
      ;;
    *) exclusoes_erro=lista_invalida; return 1 ;; # o Drive aceita dois arquivos com o mesmo nome
  esac

  exclusoes_erro=lista_local_indisponivel
  [ "$_ll_local" != erro ] || return 1
  exclusoes_erro=sem_lista
  [ "$_ll_local$_ll_drive" != 00 ] || return 1

  exclusoes_erro=lista_invalida
  : > "$1/uniao"
  for _ll_f in local drive; do
    [ ! -e "$1/$_ll_f" ] || exclusoes_linhas "$1/$_ll_f" >> "$1/uniao" || return 1
  done
  exclusoes_ids="$(set -o pipefail; cut -d' ' -f1 "$1/uniao" | sort -u | tr '\n' ' ')" || return 1

  exclusoes_erro=lista_incompleta
  for _ll_id in $2; do
    familia_excluida "$_ll_id" || return 1
  done

  if [ "$_ll_local" = 0 ]; then
    exclusoes_erro=lista_local_indisponivel
    say "AVISO: a lista de exclusões local não existe: refeita a partir da cópia do Drive"
    cat "$1/drive" > "$EXCLUSOES_LOCAL.tmp" && mv -f "$EXCLUSOES_LOCAL.tmp" "$EXCLUSOES_LOCAL" || return 1
  elif [ "$_ll_drive" = 0 ]; then
    exclusoes_erro=drive_indisponivel
    say "AVISO: a lista de exclusões do Drive não existe: refeita a partir da cópia local"
    exclusoes_rclone copyto --immutable "$1/local" "$_ll_remoto/exclusoes.txt" || return 1
  fi
}

familia_excluida() { # familia_excluida <household_id>: verdadeiro se está na lista já lida
  case " $exclusoes_ids " in *" $1 "*) return 0 ;; esac
  return 1
}

# Aqui a lista pode ser inválida, então maiúsculas e minúsculas valem o mesmo. Se a busca falhar, conta como vista.
familia_vista() { # familia_vista <household_id>: verdadeiro se aparece em alguma cópia que respondeu, mesmo que a leitura tenha falhado
  _fv=0
  printf '%s\n' "$exclusoes_lidas" | grep -qiF -e "$1" || _fv=$?
  [ "$_fv" != 1 ]
}
