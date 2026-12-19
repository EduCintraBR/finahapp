#!/usr/bin/env bash
# Parte do ensaio da volta do dado que NÃO precisa de Docker: copia os blocos para uma pasta de trabalho,
# troca SÓ as linhas permitidas e PROVA, por diff, que mais nada mudou. Sem isso o ensaio não vale.
# Uso: prepara-blocos.sh <pasta-dos-blocos> <pasta-destino> <app-do-ensaio> <estado-do-ensaio> <porta-do-app>
# Saída: uma linha por bloco ("bloco-N: só substituições permitidas") ou erro e saída 1.
set -euo pipefail
src="${1:?pasta dos blocos}"
dst="${2:?pasta destino}"
app="${3:?app do ensaio}"
estado="${4:?estado do ensaio}"
porta="${5:?porta do app}"

# Trava: nunca apontar para produção ou dev.
for d in "$app" "$estado"; do
  c="$(realpath -m -- "$d")"
  case "$c/" in /opt/finah/* | /opt/finah-dev/* | /var/lib/finah-deploy/* | /var/lib/finah-deploy-dev/*) echo "TRAVA: caminho de produção ou dev: recusado" >&2; exit 2 ;; esac
done
case "$app$estado" in *[\|\&\\\ ]*) echo "TRAVA: caminho com caractere que quebra a substituição" >&2; exit 2 ;; esac
case "$porta" in '' | *[!0-9]*) echo "TRAVA: porta inválida" >&2; exit 2 ;; esac

mkdir -p "$dst"
n=0
for f in "$src"/bloco-*.sh; do
  nome="$(basename "$f")"
  # 1) só estas substituições: APP=, E=, linha da hora (janela), porta do app. Nada mais.
  sed -E \
    -e "s#^APP=/opt/finah\$#APP=$app#" \
    -e "s#^E=/var/lib/finah-deploy\$#E=$estado#" \
    -e "s#^([[:space:]]*)h=\"\\\$\(TZ=America/Sao_Paulo date \+%H%M\)\"\$#\\1h=1200#" \
    -e "s#127\\.0\\.0\\.1:3000#127.0.0.1:$porta#g" \
    "$f" >"$dst/$nome"
  # 2) prova: desfazendo as quatro trocas no destino tem de sair EXATAMENTE o original (cmp), com o mesmo número de linhas.
  sed -E \
    -e "s#^APP=$app\$#APP=/opt/finah#" \
    -e "s#^E=$estado\$#E=/var/lib/finah-deploy#" \
    -e "s#^([[:space:]]*)h=1200\$#\\1h=\"\\\$(TZ=America/Sao_Paulo date +%H%M)\"#" \
    -e "s#127\\.0\\.0\\.1:$porta#127.0.0.1:3000#g" \
    "$dst/$nome" >"$dst/.volta-$nome"
  cmp -s "$f" "$dst/.volta-$nome" || { echo "ERRO: $nome mudou além das trocas permitidas" >&2; rm -f "$dst/.volta-$nome"; exit 1; }
  rm -f "$dst/.volta-$nome"
  [ "$(wc -l <"$f")" = "$(wc -l <"$dst/$nome")" ] || { echo "ERRO: $nome mudou o número de linhas" >&2; exit 1; }
  # 3) os caminhos reais não podem sobrar fora de comentário e de texto de mensagem.
  if grep -nE '^[^#]*(APP|E)=/(opt/finah|var/lib/finah-deploy)' "$dst/$nome" >/dev/null; then echo "ERRO: $nome ainda aponta para o caminho real" >&2; exit 1; fi
  chmod 600 "$dst/$nome"
  echo "$nome: só substituições permitidas"
  n=$((n + 1))
done
[ "$n" -gt 0 ] || { echo "ERRO: nenhum bloco em $src" >&2; exit 1; }
