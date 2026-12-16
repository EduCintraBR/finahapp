# Partes comuns do restore.sh e do ensaio.sh: abrir o dump num banco novo e comparar com o retrato do backup (.retrato).
# Carregado com ".", depois do banco-novo.sh e com BIN_DIR definido.

# Único ponto dos scripts que restaura um dump. Sem arquivo, lê o dump da entrada padrão.
# A saída é descartada e o servidor não registra o erro (panic): a mensagem do pg_restore pode citar um valor da linha.
restaurar_dump() { # restaurar_dump <banco> [arquivo.dump]
  PGOPTIONS='-c log_min_messages=panic -c log_min_error_statement=panic' \
    pg_restore --no-owner --no-privileges --exit-on-error --dbname="$1" ${2:+"$2"} >/dev/null 2>&1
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
# Os saldos lidos ficam só na memória do script, sem arquivo temporário.
comparar_com_retrato() { # comparar_com_retrato <prefixo> <rotulo> <banco> <arquivo.retrato>
  _restaurado="$(psql -X -q -tA -v ON_ERROR_STOP=1 -v data="$retrato_data" -d "$3" -f "$retrato_sql" 2>/dev/null)" || return 2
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
