#!/usr/bin/env bash
# Ciclos rápidos para a corrida do volume ops_status (EDU-17): cria app e worker juntos com um volume NOVO e derruba,
# N vezes. Sem a correção, os dois copiam /ops-status da imagem para o volume vazio ao mesmo tempo e um falha
# com "file exists". Não sobe nada; só cria os contêineres. Precisa de um .env e da imagem finah:local já construída.
#
# Uso: scripts/compose-ops-status-race.sh [ciclos]   (padrão: 20)
set -euo pipefail
ciclos="${1:-20}"
for i in $(seq 1 "$ciclos"); do
  p="finah-race-$i"
  if ! out="$(docker compose -p "$p" create --no-build app worker 2>&1)"; then
    echo "✗ ciclo $i/$ciclos falhou:" >&2
    echo "$out" >&2
    docker compose -p "$p" down -v --remove-orphans >/dev/null 2>&1 || true
    exit 1
  fi
  docker compose -p "$p" down -v --remove-orphans >/dev/null 2>&1
  echo "✓ ciclo $i/$ciclos"
done
echo "✓ $ciclos ciclos sem falha"
