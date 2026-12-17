'use client';

import { useActionState, useState } from 'react';
import { updateOpeningBalanceAction } from '@/app/(app)/ajustes/actions';
import { Field, FormError, MoneyInput, NegativeBalance } from '@/components/forms/fields';
import { useMoney } from '@/components/money/hide-values';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ISODate } from '@/domain/dates';
import { openingDateHint } from '@/lib/first-balance';
import { cn } from '@/lib/utils';

type Saved = { amountCents: number; date: ISODate; today: ISODate };

export function OpeningBalanceForm(saved: Saved) {
  const [state, action, pending] = useActionState(updateOpeningBalanceAction, null);
  return (
    <form action={action} className="grid grid-cols-2 gap-3">
      {/* saldo salvo mudou: os campos recomeçam dele ("-120,00" digitado volta como 120,00 com a caixa marcada) */}
      <OpeningBalanceFields key={`${saved.amountCents}|${saved.date}`} {...saved} />
      <div className="col-span-2 space-y-2">
        <FormError message={state && !state.ok ? state.error : null} />
        {state?.ok && <p className="text-sm text-income">Saldo inicial atualizado.</p>}
        <Button type="submit" variant="outline" className="h-11" disabled={pending}>
          {pending ? 'Salvando…' : 'Salvar saldo inicial'}
        </Button>
      </div>
    </form>
  );
}

/**
 * O React volta o formulário aos valores iniciais depois da action, também quando o servidor recusa. Por isso o que a
 * pessoa mudou vira o valor inicial, como no `MoneyInput`.
 */
function OpeningBalanceFields({ amountCents, date, today }: Saved) {
  const [negative, setNegative] = useState(amountCents < 0);
  const [day, setDay] = useState<string>(date);
  // com os valores ocultos, a caixa marcada diria o sinal do saldo: só aparece quando a pessoa abre o campo
  const { hidden } = useMoney();
  const [opened, setOpened] = useState(false);
  const [wasHidden, setWasHidden] = useState(hidden);
  if (wasHidden !== hidden) {
    setWasHidden(hidden);
    if (hidden) setOpened(false); // ocultar de novo (olho ou outra aba) esconde a caixa junto com o valor
  }
  return (
    <>
      <Field label="Saldo inicial" htmlFor="ob-amount">
        <MoneyInput
          id="ob-amount"
          name="amount"
          required
          defaultCents={Math.abs(amountCents)}
          onFocus={() => setOpened(true)}
        />
      </Field>
      <Field label="Em" htmlFor="ob-date">
        <Input
          id="ob-date"
          name="date"
          type="date"
          required
          max={today}
          defaultValue={day}
          onChange={(e) => setDay(e.target.value)}
          aria-describedby="ob-hint"
        />
      </Field>
      <NegativeBalance
        className={cn('col-span-2', hidden && !opened && 'hidden')}
        defaultChecked={negative}
        onChange={(e) => setNegative(e.target.checked)}
      />
      <p id="ob-hint" className="col-span-2 text-meta text-muted-foreground">
        {openingDateHint(day, today)} Mudar aqui recalcula o saldo de todo o histórico e fica registrado.
      </p>
    </>
  );
}
