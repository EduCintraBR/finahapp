'use client';

import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';
import { Meter } from '@/components/ui/meter';
import { cn } from '@/lib/utils';

/**
 * "Passou do limite em R$ X" de Cartões, da fatura, da Início e da previsão de caixa. `cents` é quanto passou (positivo,
 * sem sinal); o valor sai em vermelho e o `Amount` tira o vermelho com os valores ocultos.
 */
export function OverLimit({ cents, label = 'Passou do limite em' }: { cents: number; label?: string }) {
  return (
    <span>
      <span className="font-semibold text-foreground">{label}</span>{' '}
      <Amount cents={cents} className="font-semibold text-destructive" />
    </span>
  );
}

/**
 * Fato do limite na linha do cartão da Início, em minúscula como os outros fatos. Estourado, "passou do limite em
 * R$ X": valor sem sinal e em vermelho, e pode quebrar linha (valor longo em 375 px). Oculto, o `Amount` tira o vermelho.
 */
export function AvailableLimit({ cents }: { cents: number }) {
  if (cents < 0) {
    return <OverLimit cents={-cents} label="passou do limite em" />;
  }
  return (
    <span className="whitespace-nowrap">
      disponível <Amount cents={cents} />
    </span>
  );
}

/**
 * Barra do limite usado e, embaixo, o disponível e o total. Estourado, diz quanto passou (sem sinal) e o limite.
 * Oculto, ficam a barra, a porcentagem e a frase do estouro; o `Amount` tira o vermelho da máscara.
 */
export function LimitMeter({
  usedCents,
  limitCents,
  availableCents,
}: {
  usedCents: number;
  limitCents: number;
  availableCents: number;
}) {
  const { hidden, brl } = useMoney();
  const pct = limitCents > 0 ? Math.round((Math.min(usedCents, limitCents) * 100) / limitCents) : 0;
  const over = availableCents < 0;
  return (
    <div className="space-y-2">
      <Meter
        value={usedCents}
        max={limitCents}
        over={over}
        label={`Limite usado: ${pct}%${hidden ? '' : `, disponível ${brl(availableCents)} de ${brl(limitCents)}`}`}
      />
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-meta text-muted-foreground">
        {over ? (
          <OverLimit cents={-availableCents} />
        ) : (
          <span>
            Disponível <Amount cents={availableCents} className="font-semibold text-foreground" />
            {availableCents > limitCents && (
              <span className={cn('ml-1', !hidden && 'text-income')}>(crédito na fatura)</span>
            )}
          </span>
        )}
        <span>
          {over ? 'Limite' : 'de'} <Amount cents={limitCents} />
        </span>
      </div>
    </div>
  );
}
