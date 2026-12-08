import { EyeOff } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * No lugar de um gráfico de valores no tempo, com os valores ocultos. O gráfico não monta (nem eixo, dica ou tabela para
 * leitor de tela); título e legenda ficam fora. `className` leva a altura do gráfico real, para a tela não pular.
 */
export function HiddenChart({ className }: { className?: string }) {
  return (
    <div
      data-slot="hidden-chart"
      className={cn(
        'flex flex-col items-center justify-center gap-1 rounded-md border bg-card px-4 text-center',
        className,
      )}
    >
      <EyeOff className="size-5 text-muted-foreground" aria-hidden />
      <p className="text-sm font-medium">Valores ocultos</p>
      <p className="text-xs text-muted-foreground">
        Gráficos de valores ficam escondidos. Use o olho, no topo da tela, para ver.
      </p>
    </div>
  );
}
