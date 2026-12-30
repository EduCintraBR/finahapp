export function resumeMode(query: Record<string, string | string[] | undefined>) {
  if (query.retomada !== '1') return undefined;
  return query.chave === 'nova' ? 'nova' : 'mesma';
}
