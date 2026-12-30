# shellcheck shell=bash
# Cópia, ensaio e restauração da segunda Família fictícia (EDU-254). Incluído por `scripts/compose-smoke.sh` com `.`,
# depois de `duas-familias.sh`: usa as funções e variáveis de lá (step, fail, fechado, DUAS_B; banco hh_smoke_b).

step "Segunda Família: cópia, ensaio e restauração com o conteúdo dela"
docker compose stop worker >/dev/null 2>&1 || fail "worker não parou" # sem escrita entre a cópia e a comparação
docker compose exec -T backup backup.sh || fail "o backup com as duas Famílias de teste falhou"
saida="$(docker compose exec -T backup ensaio.sh 2>&1)" || fail "o ensaio com as duas Famílias deveria passar: $saida"
grep -Eq '^\[ensaio\] hh_smoke_b saldos: [1-9][0-9]* conferidos, passou' <<<"$saida" \
  || fail "o ensaio não conferiu os saldos da segunda Família: $saida"
docker compose exec -T backup restore.sh "latest:$DUAS_B" finah_segunda_restore_check \
  || fail "a segunda Família não restaurou com as mesmas contagens"
fechado finah_segunda_restore_check
# Só as linhas de dados, em ordem fixa: o resto do pg_dump muda a cada execução.
linhas() { docker compose exec -T backup pg_dump --data-only --inserts -d "$1" | grep '^INSERT INTO' | LC_ALL=C sort; }
da_familia="$(linhas hh_smoke_b)" || fail "não li o banco da segunda Família"
restaurado="$(linhas finah_segunda_restore_check)" || fail "não li a segunda Família restaurada"
[ "$restaurado" = "$da_familia" ] || fail "o restaurado difere do banco da segunda Família"
grep -q 'ZZB-' <<<"$restaurado" || fail "o restaurado não tem o conteúdo da segunda Família"
grep -q 'ZZA-' <<<"$restaurado" && fail "o restaurado tem conteúdo da primeira Família"
docker compose exec -T backup psql -d postgres -qc 'drop database finah_segunda_restore_check'
echo "✓ segunda Família: copiada, ensaiada e restaurada só com o conteúdo dela"
