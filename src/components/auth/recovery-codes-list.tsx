/**
 * Códigos de recuperação (aparecem uma vez só): lista para copiar ou anotar. Duas colunas; com a letra grande, quando o
 * código não cabe em metade da largura, uma.
 */
export function RecoveryCodesList({ codes }: { codes: string[] }) {
  return (
    <ul
      data-testid="recovery-codes"
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,max(50%-0.25rem,10ch)),1fr))] gap-1 rounded-md border bg-background p-2 font-mono text-sm"
    >
      {codes.map((c) => (
        <li key={c} className="text-center">
          {c}
        </li>
      ))}
    </ul>
  );
}
