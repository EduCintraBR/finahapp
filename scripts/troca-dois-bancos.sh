#!/usr/bin/env bash
# Troca de um banco único para um banco central e um banco por Família: blocos 0 a 11.
# ESQUELETO: os corpos dos blocos ainda não estão aqui. Todo bloco sai com erro e não toca em nada.
#
# Uso: APP_DIR=... DEPLOY_STATE_DIR=... [DIAG_DIR=...] bash scripts/troca-dois-bancos.sh <0 a 11>
#   APP_DIR           pasta do app (onde está o docker-compose.yml)
#   DEPLOY_STATE_DIR  pasta do estado do deploy
#   DIAG_DIR          pasta restrita do diagnóstico (blocos 5, 8 e 11)
# Os três são caminhos absolutos, sem valor padrão. Um processo por bloco.
#
# Funções comuns a trazer (idênticas em todos os blocos que as usam, entram uma vez só):
#   dc sobe janela_ruim inv_ps parados todos_no_ar eos imagem_ok ler_journals ler_pgdata_df
set -u
export LC_ALL=C
umask 077

para() { echo "PAROU: $*" >&2; exit 1; }
exige() {
  local v
  for v in "$@"; do [ -n "${!v:-}" ] || para "defina $v"; done
}
exige_caminho() {
  local v
  exige "$@"
  for v in "$@"; do [[ "${!v}" == /* ]] || para "$v precisa ser um caminho absoluto"; done
}
# Faixas em que os blocos que mexem em dado não rodam (horário de Brasília).
janela_ruim() {
  local h
  h="$(TZ=America/Sao_Paulo date +%H%M)"
  [ "$((10#$h))" -ge 2230 ] || [ "$((10#$h))" -le 30 ] || { [ "$((10#$h))" -ge 115 ] && [ "$((10#$h))" -le 330 ]; }
}
fora_da_janela() { if janela_ruim; then para "fora de hora: não rode entre 22h30 e 00h30 nem entre 01h15 e 03h30"; fi; }
ordem() { exige CASO CARIMBO LINHAS IMG_ID MIG_CENTRAL MIG_FAMILIA PROCEDENCIA_LOCAL; }
pendente() { para "bloco $1 ainda não foi trazido para este script; nada foi feito"; }

# app no ar, só leitura
bloco0() { pendente 0; }
# app no ar, só leitura: amarra a ordem aos bancos e às cópias locais
bloco1() { ordem; exige FIM1B; pendente 1; }
# app no ar: restaura em bancos novos e fechados
bloco2() { fora_da_janela; ordem; pendente 2; }
# app no ar, só leitura: conferências
bloco3() { ordem; pendente 3; }
# app no ar, só leitura: conferência cruzada e contas
bloco4() { ordem; pendente 4; }
# app no ar: cópias protegidas, manifesto e backup novo
bloco5() { fora_da_janela; ordem; exige RODADA; exige_caminho DIAG_DIR; pendente 5; }
# APP PARA AQUI: a troca, numa transação só
bloco6() { fora_da_janela; ordem; pendente 6; }
# app parado, só leitura: conferência depois da troca
bloco7() { ordem; exige RODADA; pendente 7; }
# app parado: migrate
bloco8() { ordem; exige_caminho DIAG_DIR; pendente 8; }
# app parado: sessões e linha de base (casos B e C)
bloco9() { ordem; pendente 9; }
# app volta: sobe os serviços
bloco10() { ordem; pendente 10; }
# app no ar: rodada completa de backup
bloco11() { fora_da_janela; ordem; exige_caminho DIAG_DIR; pendente 11; }

[ "$#" = 1 ] && [[ "$1" =~ ^([0-9]|1[01])$ ]] || para "uso: troca-dois-bancos.sh <0 a 11>"
exige_caminho APP_DIR DEPLOY_STATE_DIR
[ -d "$APP_DIR" ] || para "APP_DIR não existe"
[ -d "$DEPLOY_STATE_DIR" ] || para "DEPLOY_STATE_DIR não existe"
cd "$APP_DIR" || para "não entrei em APP_DIR"
"bloco$1"
