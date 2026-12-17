'use client';

import { type FormEvent, startTransition, useActionState, useState } from 'react';
import { chooseFirstStepAction, saveFirstBalanceAction } from '@/app/(app)/(inicio)/actions';
import { Field, FormError, MoneyInput } from '@/components/forms/fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { compareDates, formatDateBR, isISODate, type ISODate } from '@/domain/dates';
import { FIRST_BALANCE_FAILED, type FirstBalanceState } from '@/lib/first-balance';
import { useHydrated } from '@/lib/use-hydrated';

const TODAY_HINT =
  'Use o valor que o app do banco mostra agora. O que já saiu ou entrou hoje está nesse valor: não lance de novo.';

/** "01/12"; com o ano quando não é o de hoje. */
const dayLabel = (date: ISODate, today: ISODate) =>
  formatDateBR(date).slice(0, date.slice(0, 4) === today.slice(0, 4) ? 5 : undefined);

export function balanceDateHint(date: string, today: ISODate): string {
  return isISODate(date) && compareDates(date, today) < 0
    ? `Use o saldo no começo do dia ${dayLabel(date, today)}, antes de qualquer movimento desse dia. Ele está no extrato do banco.`
    : TODAY_HINT;
}

/** Sem internet a action nem chega ao servidor: a falha também vira a faixa acima do botão, e não a tela de erro. */
async function save(prev: FirstBalanceState, fd: FormData): Promise<FirstBalanceState> {
  try {
    return await saveFirstBalanceAction(prev, fd);
  } catch {
    return { form: FIRST_BALANCE_FAILED };
  }
}

/** Formulário de "Vamos começar" (EDU-106). Quem valida é o servidor: cada erro volta embaixo do seu campo. */
export function FirstBalanceForm({ today }: { today: ISODate }) {
  const [state, act, pending] = useActionState(save, null);
  const [date, setDate] = useState<string>(today);
  // o envio é pelo onSubmit: o React não limpa o formulário quando dá erro, e antes de ele assumir o botão não envia
  const hydrated = useHydrated();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => act(fd));
  };
  return (
    <div className="space-y-3">
      <form id="first-balance" onSubmit={submit} noValidate className="space-y-3">
        <Field label="Saldo na conta" htmlFor="fb-amount" error={state?.amount}>
          <MoneyInput
            id="fb-amount"
            name="amount"
            placeholder=""
            aria-invalid={state?.amount ? true : undefined}
          />
        </Field>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input
            type="checkbox"
            name="negative"
            className="size-5 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2"
          />
          O saldo está negativo
        </label>
        <div className="space-y-1.5">
          <Field
            label="A partir de"
            htmlFor="fb-date"
            hint={balanceDateHint(date, today)}
            error={state?.date}
          >
            <Input
              id="fb-date"
              name="date"
              type="date"
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-invalid={state?.date ? true : undefined}
            />
          </Field>
          <p className="text-xs text-muted-foreground">
            Quer lançar o que já passou neste mês? Escolha o dia 1º.
          </p>
        </div>
        <FormError message={state?.form} />
      </form>
      <div className="flex flex-col gap-1 pt-1">
        <Button type="submit" form="first-balance" className="h-11 w-full" disabled={!hydrated || pending}>
          {pending ? 'Salvando…' : 'Salvar saldo'}
        </Button>
        <form action={chooseFirstStepAction.bind(null, 'later')} className="flex justify-center">
          <button
            type="submit"
            className="min-h-11 cursor-pointer rounded-md px-3 text-sm font-semibold underline decoration-rule-strong underline-offset-4 transition-[background-color] duration-120 ease-concreto hover:bg-accent"
          >
            Agora não
          </button>
        </form>
      </div>
    </div>
  );
}
