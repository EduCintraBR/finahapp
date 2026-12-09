const formatDateBR = (d: Date) =>
  new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(d);

/**
 * Descrição da seção "Segurança" dos Ajustes. Com 0 códigos de recuperação, a frase vira um aviso (texto da UX,
 * EDU-28 item 6): sem os códigos e sem o celular não há como entrar, e gerar novos pede o app autenticador.
 */
export function securitySummary(codes: number, enabledAt: Date | null | undefined): string {
  const since = enabledAt ? ` desde ${formatDateBR(enabledAt)}` : '';
  if (codes === 0) {
    return (
      `Verificação em duas etapas ativa${since}. Sem códigos de recuperação: se você perder o celular, não consegue ` +
      'entrar. Gere novos agora, enquanto o app autenticador ainda funciona.'
    );
  }
  return `Verificação em duas etapas ativa${since}, ${codes === 1 ? '1 código' : `${codes} códigos`} de recuperação sobrando.`;
}
