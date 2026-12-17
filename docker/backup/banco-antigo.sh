#!/bin/sh
# Todo dia, confere se algum banco que saiu de uso na restauração de uma Família está guardado há mais de 7 dias.
# Só lê e avisa pela monitoria: quem apaga é o operador, com "familia-restaurar.sh descartar".
# No volume de status vão só o resultado, o horário e a quantidade. Os nomes dos bancos ficam no log deste contêiner.
# O que não deu para ler é falha, nunca "nenhum".
set -eu
umask 077
BIN_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$BIN_DIR/banco-novo.sh"
. "$BIN_DIR/restauracao.sh"
. "$BIN_DIR/familia.sh"

STATUS_FILE="${OLD_DATABASES_STATUS_FILE:-/ops-status/backup/old-databases.json}"

say() { echo "[banco-antigo] $*" || true; }
fail() { say "ERRO: $*"; exit 1; }

write_status() { # write_status <resto do JSON>: troca o arquivo inteiro de uma vez
  status_dir="$(dirname "$STATUS_FILE")"
  mkdir -p "$status_dir" && tmp="$(mktemp "$status_dir/.old-databases.XXXXXX")" || return 1
  printf '{"timestamp":%s,%s}\n' "$(date +%s)" "$1" > "$tmp" && chmod 644 "$tmp" && mv -f "$tmp" "$STATUS_FILE"
}

finish() {
  code=$?
  trap '' INT TERM HUP PIPE
  if [ "$code" -eq 0 ]; then resultado="\"status\":\"ok\",\"count\":$quantidade"; else resultado='"status":"error"'; fi
  write_status "$resultado" || { say "ERRO: não consegui gravar o status"; code=1; }
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP PIPE

[ -d /backups ] || fail "a pasta de backups não existe"
arquivos=""
if [ -e "$REGISTROS" ]; then arquivos="$(ls "$REGISTROS")" || fail "não consegui ler a pasta dos registros de trocas"; fi

agora="$(date +%s)"
vencidos="" # bancos separados por vírgula
for nome in $arquivos; do
  # Sobra de uma gravação interrompida: o registro que vale é o outro.
  ! uuid_valido "${nome%.tmp}" || [ "$nome" = "${nome%.tmp}" ] || continue
  registro="$REGISTROS/$nome"
  uuid_valido "$nome" && [ -f "$registro" ] && registro_valido "$registro" || fail "registro de trocas inválido: $registro"
  # Vale a última vez que cada banco saiu de uso. Hora no futuro (1 hora de folga) adiaria o aviso: é registro inválido.
  saiu="$(awk -v agora="$agora" -v prazo="$PRAZO_ANTIGO" '
    $1 > agora + 3600 { futuro = 1 }
    $2 == "concluida" { saida[$5] = $1 }
    END {
      if (futuro) exit 1
      for (b in saida) if (agora - saida[b] > prazo) print b
    }' "$registro")" || fail "registro de trocas inválido: $registro"
  for banco in $saiu; do vencidos="${vencidos:+$vencidos,}$banco"; done
done

# Conta só o que ainda existe e que o central não usa. Primeiro os bancos, depois o central: um "voltar" no meio não vira aviso.
guardados=""
if [ -n "$vencidos" ]; then
  existem="$(psql_admin postgres -c "select string_agg(datname::text, ',') from pg_database where datname = any('{$vencidos}'::text[])" 2>/dev/null)" ||
    fail "não consegui ler a lista de bancos"
  guardados="$(central -c "select b from unnest('{$existem}'::text[]) b where not exists (select 1 from public.households h where h.db_name = b) order by b")" ||
    fail "não consegui ler o banco central"
fi
# shellcheck disable=SC2086
set -- $guardados
quantidade=$#
if [ "$quantidade" = 0 ]; then
  say "ok: nenhum banco antigo guardado há mais de 7 dias"
else
  say "AVISO: $quantidade banco(s) antigo(s) guardado(s) há mais de 7 dias: $*. Para apagar, veja o docs/MONITORAMENTO.md"
fi
