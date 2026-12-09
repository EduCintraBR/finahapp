'use client';

import { useMoney } from '@/components/money/hide-values';
import { toast } from '@/components/ui/toaster';
import { setHideValues } from '@/lib/hide-values';

/** A mesma escolha do olho do cabeçalho, com lugar fixo no menu e o aviso do que ela não esconde. */
export function HideValuesSetting() {
  const { hidden } = useMoney();
  return (
    <div className="space-y-2 border-t pt-3">
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm font-medium">
        Ocultar valores
        <input
          type="checkbox"
          role="switch"
          checked={hidden}
          aria-describedby="hide-values-help"
          className="size-5 shrink-0 accent-primary"
          onChange={(e) => {
            if (!setHideValues(e.target.checked) && e.target.checked)
              toast('Valores ocultos só até recarregar. Este navegador não guardou a escolha.');
          }}
        />
      </label>
      <p id="hide-values-help" className="max-w-[65ch] text-meta text-muted-foreground">
        Esconde saldos, valores e gráficos de valores na tela, para você usar o Finah perto de outras pessoas.
        Vale para este navegador e continua depois que você sai da conta. Não é senha: quem usar o seu
        aparelho pode mostrar os valores de novo.
      </p>
      <p className="max-w-[65ch] text-xs text-muted-foreground">
        <span className="font-medium">O que não é escondido:</span> o que você escreve em nomes e descrições,
        capturas de tela, a miniatura do app na lista de apps abertos e o que as ferramentas do navegador
        mostram.
      </p>
      <p className="max-w-[65ch] text-xs text-muted-foreground">
        A escolha fica num cookie deste navegador por até 1 ano desde a última vez que você abriu ou
        recarregou o app. Para apagar, mostre os valores de novo. O cookie não guarda nenhum valor.
      </p>
    </div>
  );
}
