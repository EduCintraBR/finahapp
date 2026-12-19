#!/usr/bin/env bash
# Só para a CI (EDU-176): decide se uma execução do scripts/ensaio-fase-1.sh passou.
# Uso: ci-confere-ensaio-fase-1.sh <código de saída> <arquivo com a saída>
# Exige tudo junto: código 3; uma única linha RESULTADO, citando só o passo 4g; o 4g conferido pelo ensaio; as linhas
# `pass` da lista fechada abaixo, cada uma uma vez e nesta ordem; e nenhuma linha de falha, trava ou pendência.
set -euo pipefail
export LC_ALL=C.UTF-8

[ $# = 2 ] && [ -r "$2" ] || { echo "confere-ensaio: uso: <código> <arquivo>"; exit 2; }
CODE="$1"
LOG="$2"
bad=0
erro() { echo "confere-ensaio: $*"; bad=1; }

RESULTADO='[ensaio-f1] RESULTADO: PARCIAL (falta: passo 4g/EDU-87)'
SEM_4G='[ensaio-f1]   4g_provisioner: não se aplica (o código ensaiado não cria Família; EDU-87)'
# Uma expressão por linha `pass`, sem o prefixo. No 5 e no 6, zero conferido não serve.
PASSOS=(
  'passo 0 \(travas\): pass \(projeto=[a-z0-9_-]+ app_port=[0-9]+ db_port=[0-9]+\)'
  'passo 1 \(retrato na fase 0\): pass \(usuarios=2 tabelas=[1-9][0-9]*\)'
  'passo 2 \(migracao recusada antes da copia\): pass \(app e worker nao trocados; volta sem tocar neles\)'
  '  3_empate_sem_titular_recusado: pass'
  'passo 3 \(copia das contas\): pass \(conferir=IGUAL contas=2 schema_version=da_imagem\)'
  '  4a_copia_fechada: pass'
  '  4b_login_pelo_central_e_totais: pass'
  '  4b_bot_messages_apagada_pela_0013: pass \(linhas_antes=[0-9]+\)'
  '  4d_env_app_worker: pass'
  '  4e_central_fora: pass'
  '  4f_bloqueios: pass'
  '  4h_volta_automatica_para_edu81: pass'
  'passo 4 \(corte para o central\): pass tempo_publicacao_fase1_s=[0-9]+'
  'passo 5 \(backup e restauracao\): pass \(tabelas_central=[1-9][0-9]* saldos_familia=[1-9][0-9]* tempo_s=[0-9]+\)'
  '  6a_backup_novo_no_compose_fase0: pass'
  '  6b_imagem_de_backup_da_fase0: pass'
  'passo 6 \(volta para a fase 0\): pass tempo_volta_s=[0-9]+'
  'passo 7 \(reaplica a fase 1\): pass \(login, DML, geracao diaria, totais iguais, nginx=ausente\)'
  'passo 8 \(limpeza\): pass \(containers=0 volumes=0 redes=0\)'
)

[ "$CODE" = 3 ] || erro "código de saída $CODE (esperado 3)"

mapfile -t resultado < <(grep 'RESULTADO' "$LOG" || true)
[ "${#resultado[@]}" = 1 ] && [ "${resultado[0]}" = "$RESULTADO" ] \
  || erro "a linha RESULTADO não é a esperada, ou não é única"
mapfile -t sem4g < <(grep '4g' "$LOG" | grep -vxF -- "$RESULTADO" || true)
[ "${#sem4g[@]}" = 1 ] && [ "${sem4g[0]}" = "$SEM_4G" ] || erro "o passo 4g não foi conferido como esperado"

! grep -qE 'FALHA|TRAVA|PENDENTE|erro inesperado|(^|[^[:alnum:]_])(fail|FAIL)([^[:alnum:]_]|$)' "$LOG" \
  || erro "há linha de falha, trava ou pendência"

mapfile -t pass < <(grep -E '(^|[^[:alnum:]_])pass([^[:alnum:]_]|$)' "$LOG" || true)
[ "${#pass[@]}" = "${#PASSOS[@]}" ] || erro "${#pass[@]} linhas pass (esperado ${#PASSOS[@]})"
for i in "${!PASSOS[@]}"; do
  [[ "${pass[$i]:-}" =~ ^\[ensaio-f1\]\ ${PASSOS[$i]}$ ]] && continue
  erro "a linha pass nº $((i + 1)) não é a esperada: ${PASSOS[$i]//\\/}"
  break # fora de ordem, as seguintes só repetem o mesmo erro
done

[ "$bad" = 0 ] || exit 1
echo "confere-ensaio: pass (${#PASSOS[@]} linhas conferidas; fora do ensaio: só o passo 4g)"
