# Conferência da estrutura de um banco restaurado, exigida antes de ele entrar em uso pelo "familia-restaurar.sh trocar".
# Ainda não existe: recusa sempre, e nenhuma opção nem variável de ambiente muda isso.
# Quando existir, esta função devolve 0 só para o banco aprovado e define catalogo_versao (a versão do esquema dele).
catalogo_versao=""

conferir_catalogo() { # conferir_catalogo <banco>
  return 1
}
