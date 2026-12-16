/**
 * Trecho do psql de mentira (dentro do `case "$*"`, por último) para o papel temporário da restauração (EDU-153): responde
 * que o finah_provisioner existe e, sem -c nem -f, lê o SQL da entrada padrão, guarda em `arquivoSql` e atende ao \\echo.
 * O efeito de verdade é conferido em tests/postgres/restauracao.test.ts.
 */
export const psqlDoPapel = (arquivoSql: string) => `
  *"rolname = 'finah_provisioner'"*) echo "\${TEM_PROVISIONER:-t}" ;;
  *" -c "* | *" -f "*) ;;
  *)
    [ -z "\${SEM_PAPEL:-}" ] || exit 2
    while IFS= read -r linha; do
      printf '%s\\n' "$linha" >> "${arquivoSql}"
      case "$linha" in
        '\\echo '*) echo "\${linha#* }" ;;
        '\\q') exit 0 ;;
      esac
    done
    ;;`;
