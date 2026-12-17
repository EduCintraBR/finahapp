'use client';

import { type FormEvent, startTransition, useActionState, useState } from 'react';
import { confirmPaymentAction } from '@/app/(app)/lancamentos/actions';
import { Field, FormError, MoneyInput, NativeSelect } from '@/components/forms/fields';
import { FundingFields } from '@/components/forms/funding-fields';
import { Amount } from '@/components/money/amount';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatDateBR } from '@/domain/dates';
import { type Cents, tryParseBRL } from '@/domain/money';
import { useHydrated } from '@/lib/use-hydrated';
import { type WalletOption, WalletOptions } from './wallet-options';

/**
 * "Confirmar pagamento" (baixa): data e valor reais, pré-preenchidos com hoje e o estimado. Despesa pode ser paga
 * com uma carteira do cartão de benefícios (D69); sem saldo na conta, vira um 2º passo, "Falta saldo na conta", que
 * pede o aporte (de onde veio o que faltou). Os campos do 1º passo continuam no formulário (escondidos), com o que
 * foi digitado; "Voltar" mostra de novo e desliga o aporte até o servidor pedir outra vez.
 */
export function ConfirmPaymentDialog({
  id,
  version,
  description,
  income,
  amountCents,
  today,
  trigger,
  wallets = [],
}: {
  id: string;
  version: number;
  description: string;
  income: boolean;
  amountCents: Cents;
  today: string;
  trigger?: React.ReactNode;
  wallets?: WalletOption[];
}) {
  const [open, setOpen] = useState(false);
  // guardados aqui: fechar e abrir o painel, ou o servidor pedir o aporte, não perde o que foi digitado
  const [amount, setAmount] = useState<string>();
  const [date, setDate] = useState(today);
  const [walletId, setWalletId] = useState('');
  const [editing, setEditing] = useState(false);
  const [state, action, pending] = useActionState(
    async (prev: Awaited<ReturnType<typeof confirmPaymentAction>> | null, fd: FormData) => {
      const r = await confirmPaymentAction(prev, fd);
      if (r.ok) setOpen(false);
      return r;
    },
    null,
  );
  // o envio é pelo onSubmit: antes de o React assumir, o botão não envia
  const hydrated = useHydrated();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setEditing(false);
    startTransition(() => action(fd));
  };
  const short = !income && !walletId && state && !state.ok ? state.details?.fundingShortCents : undefined;
  // 2º passo: o servidor disse quanto falta na conta
  const funding = short !== undefined && !editing;
  const typed = amount === undefined ? null : tryParseBRL(amount);
  const paidCents = typed?.ok ? typed.value : amountCents;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button size="sm" variant="outline">
            {income ? 'Recebi' : 'Paguei'}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent money>
        <DialogHeader>
          <DialogTitle>
            {funding ? 'Falta saldo na conta' : income ? 'Confirmar recebimento' : 'Confirmar pagamento'}
          </DialogTitle>
          <DialogDescription>
            {description}
            {funding && (
              <>
                : <Amount cents={paidCents} /> em {formatDateBR(date)}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="version" value={version} />
          <div hidden={funding} className="space-y-4">
            <Field label={income ? 'Valor recebido' : 'Valor pago'} htmlFor={`amount-${id}`}>
              <MoneyInput
                id={`amount-${id}`}
                name="amount"
                required
                defaultValue={amount}
                defaultCents={amountCents}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
            <Field label="Data" htmlFor={`date-${id}`}>
              <Input
                id={`date-${id}`}
                name="date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </Field>
            {!income && wallets.length > 0 && (
              <Field
                label="Pagar com"
                htmlFor={`wallet-${id}`}
                hint={
                  walletId
                    ? 'O valor sai da carteira do cartão de benefícios, não da conta.'
                    : 'Conta bancária, ou uma carteira do cartão de benefícios.'
                }
              >
                <NativeSelect
                  id={`wallet-${id}`}
                  name="walletId"
                  value={walletId}
                  onChange={(e) => setWalletId(e.target.value)}
                >
                  <option value="">Conta bancária</option>
                  <WalletOptions wallets={wallets} />
                </NativeSelect>
              </Field>
            )}
          </div>
          {/* "Voltar" sai do aporte de verdade: desabilitado, o bloco não é validado nem enviado (o que foi digitado
              fica); se ainda faltar saldo, o servidor pede de novo, com a falta nova */}
          {short !== undefined && (
            <fieldset hidden={!funding} disabled={!funding} className="min-w-0">
              <FundingFields
                shortCents={short}
                openingUnknown={!!state && !state.ok && !!state.details?.openingUnknown}
                idPrefix={`pay-${id}`}
              />
            </fieldset>
          )}
          <FormError message={state && !state.ok && !editing ? state.error : null} />
          <DialogFooter className="gap-2">
            {funding && (
              <Button
                type="button"
                variant="ghost"
                className="w-full sm:w-auto"
                onClick={() => setEditing(true)}
              >
                Voltar
              </Button>
            )}
            <Button type="submit" className="h-11 w-full sm:w-auto" disabled={pending || !hydrated}>
              {pending ? 'Confirmando…' : 'Confirmar'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
