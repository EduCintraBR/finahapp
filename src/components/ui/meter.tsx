import { cn } from '@/lib/utils';

/**
 * Barra de orçamento e limite (DESIGN.md §8): quadrada, 10px, borda em `--input` (≥ 3:1). Gasto cheio em tinta;
 * estourado em perigo; previsto como segmento tracejado depois do gasto. "Perto do limite" é dito pela `Tag` ao lado,
 * nunca pelo amarelo. As larguras são só estilo (proporção do limite); o texto com os valores fica com quem usa.
 */
export function Meter({
  value,
  max,
  forecast,
  over,
  label,
  className,
}: {
  /** gasto, em centavos */
  value: number;
  /** limite, em centavos */
  max: number;
  /** gasto + previsto, em centavos */
  forecast?: number;
  /** passou do limite: perigo (vem de quem já sabe, ex. o nível do orçamento) */
  over?: boolean;
  /** resumo em texto para leitor de tela, ex.: "R$ 8.417,67 de R$ 9.000,00, 93%" */
  label: string;
  className?: string;
}) {
  const pct = (cents: number) => (max > 0 ? Math.min(Math.max(cents / max, 0), 1) * 100 : 0);
  const spent = pct(value);
  const planned = forecast !== undefined ? pct(forecast) : spent;
  return (
    <div
      data-slot="meter"
      role="img"
      aria-label={label}
      className={cn('relative h-2.5 w-full border border-input', className)}
    >
      <div
        className={cn('absolute inset-y-0 left-0', over ? 'bg-destructive' : 'bg-foreground')}
        style={{ width: `${spent}%` }}
      />
      {planned > spent && (
        <div
          className="absolute -inset-y-px border border-dashed border-foreground"
          style={{ left: `${spent}%`, width: `${planned - spent}%` }}
        />
      )}
    </div>
  );
}
