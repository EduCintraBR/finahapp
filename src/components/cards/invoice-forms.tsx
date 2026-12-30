'use client';

import { type FormEvent, startTransition, useActionState, useState } from 'react';
import { invoiceDatesAction, payInvoiceAction } from '@/app/(app)/cartoes/actions';
import { Field, FormError, MoneyInput, NativeSelect } from '@/components/forms/fields';
import { FundingFields, useFundingRequest } from '@/components/forms/funding-fields';
import { useMoney } from '@/components/money/hide-values';
import { Button } from '@/components/ui/button';
import { useActionDone } from '@/components/ui/sheet-action';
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
import { addDays, formatDateBR, isISODate } from '@/domain/dates';
import { tryParseBRL } from '@/domain/money';
import type { ActionResult } from '@/lib/action-result';
import { useHydrated } from '@/lib/use-hydrated';

/**
 * "Pagar fatura" (fatura fechada): sugere o que falta pagar; parcial é permitido (D25).
 * "Adiantar fatura" (D98, fatura atual em aberto): o mesmo pagamento, com teto no que falta pagar agora e data
 * entre o início do controle e hoje (antes do fechamento). O servidor confere tudo de novo.
 */
export function PayInvoiceDialog({
  invoiceId,
  label,
  amountCents,
  today,
  additionalHolder,
  advance,
  triggerClassName = 'h-11 w-full sm:w-auto',
}: {
  invoiceId: string;
  label: string;
  /** valor sugerido: o que falta pagar */
  amountCents: number;
  today: string;
  additionalHolder: string | null;
  advance?: { remainingCents: number; closingDate: string; openingBalanceDate: string };
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const { brl } = useMoney();
  const [overRemaining, setOverRemaining] = useState(false);
  const [state, action, pending] = useActionState(async (prev: ActionResult<null> | null, fd: FormData) => {
    const r = await payInvoiceAction(prev, fd);
    if (r.ok) setOpen(false);
    return r;
  }, null);
  // onSubmit (e não <form action>): o React não limpa o formulário quando o servidor pede o aporte. Antes de o React
  // assumir, o botão não envia
  const hydrated = useHydrated();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    if (advance) {
      const parsed = tryParseBRL(String(fd.get('amount') ?? ''));
      if (parsed.ok && parsed.value > advance.remainingCents) {
        setOverRemaining(true);
        return;
      }
    }
    setOverRemaining(false);
    startTransition(() => action(fd));
  };
  const clientError =
    advance && overRemaining
      ? `O adiantamento não pode passar do que falta pagar agora (${brl(advance.remainingCents)}).`
      : null;
  const title = advance ? 'Adiantar fatura' : 'Pagar fatura';
  // fechar o painel esquece a resposta: ao reabrir, valor e data voltam ao padrão e a falta antiga não vale (D69)
  const { shown, stale, forget, onFormChange } = useFundingRequest(state);
  const fundingShort = shown && !shown.ok ? shown.details?.fundingShortCents : undefined;
  const openingUnknown = !!shown && !shown.ok && !!shown.details?.openingUnknown;
  const openChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      forget();
      setOverRemaining(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={openChange}>
      <DialogTrigger asChild>
        <Button className={triggerClassName}>{title}</Button>
      </DialogTrigger>
      <DialogContent money>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {label}
            {additionalHolder && `, Pix para ${additionalHolder}`}. Sai da conta principal.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} onChange={onFormChange} className="space-y-4">
          <input type="hidden" name="id" value={invoiceId} />
          {advance && (
            <p
              data-testid="advance-notice"
              className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm text-primary"
            >
              Ainda entram compras até {formatDateBR(addDays(advance.closingDate, -1)).slice(0, 5)}. O que
              você adiantar sai da conta hoje e abate do total.
            </p>
          )}
          <Field
            label={advance ? 'Valor a adiantar' : 'Valor pago'}
            htmlFor={`pay-${invoiceId}`}
            hint={
              advance
                ? `Até ${brl(advance.remainingCents)}, o que falta pagar agora. Pode adiantar só uma parte.`
                : 'Sugestão: o que falta pagar. Pode pagar só uma parte.'
            }
          >
            <MoneyInput id={`pay-${invoiceId}`} name="amount" required defaultCents={amountCents} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Data" htmlFor={`paydate-${invoiceId}`}>
              <Input
                id={`paydate-${invoiceId}`}
                name="date"
                type="date"
                required
                defaultValue={today}
                // adiantamento: do início do controle até hoje (hoje é sempre antes do fechamento)
                min={advance?.openingBalanceDate}
                max={advance ? today : undefined}
              />
            </Field>
            <Field label="Como" htmlFor={`paymethod-${invoiceId}`}>
              <NativeSelect id={`paymethod-${invoiceId}`} name="paymentMethod" defaultValue="PIX">
                <option value="PIX">Pix</option>
                <option value="BOLETO">Boleto</option>
                <option value="AUTO_DEBIT">Débito automático</option>
                <option value="BANK_TRANSFER">Transferência</option>
                <option value="OTHER">Outro</option>
              </NativeSelect>
            </Field>
          </div>
          {fundingShort !== undefined && (
            <FundingFields
              shortCents={fundingShort}
              openingUnknown={openingUnknown}
              idPrefix={`inv-${invoiceId}`}
              stale={stale}
            />
          )}
          <FormError message={clientError ?? (!stale && shown && !shown.ok ? shown.error : null)} />
          <DialogFooter>
            <Button type="submit" className="h-11 w-full sm:w-auto" disabled={pending || !hydrated}>
              {advance
                ? pending
                  ? 'Adiantando…'
                  : 'Confirmar adiantamento'
                : pending
                  ? 'Pagando…'
                  : 'Confirmar pagamento'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Datas reais da fatura (D27): mudar o fechamento realoca as compras afetadas. No crediário (D73), o vencimento
 * escolhido pode valer também para as faturas seguintes: todas passam a vencer nesse dia e a fechar alguns dias antes.
 */
export function InvoiceDatesForm({
  invoiceId,
  closingDate,
  dueDate,
  closingEditable,
  storeCredit,
}: {
  invoiceId: string;
  closingDate: string;
  dueDate: string;
  closingEditable: boolean;
  /** crediário e fatura ainda não paga: dias entre o fechamento e o vencimento do cadastro */
  storeCredit?: { closeBeforeDays: number };
}) {
  const [state, action, pending] = useActionState(invoiceDatesAction, null);
  const [due, setDue] = useState(dueDate);
  const [all, setAll] = useState(Boolean(storeCredit));
  useActionDone(
    state,
    state?.ok
      ? `Datas atualizadas.${
          state.data.moved.length > 0
            ? ` Compras realocadas: ${state.data.moved
                .map(
                  (m) =>
                    `${m.description} (${m.direction === 'forward' ? 'para a próxima fatura' : 'para esta fatura'})`,
                )
                .join(', ')}.`
            : ''
        }`
      : undefined,
  );
  const validDue = isISODate(due);
  // no modo "próximas faturas" o fechamento é calculado pelo servidor; aqui só para mostrar
  const closing =
    all && storeCredit && validDue && closingEditable
      ? addDays(due, -storeCredit.closeBeforeDays)
      : closingDate;
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="id" value={invoiceId} />
      {(!closingEditable || all) && <input type="hidden" name="closingDate" value={closing} />}
      {all && storeCredit ? (
        <Field label="Vencimento" htmlFor="inv-due" hint="No mesmo mês desta fatura">
          <Input
            id="inv-due"
            name="dueDate"
            type="date"
            required
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
        </Field>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Fechamento"
            htmlFor="inv-closing"
            hint={closingEditable ? undefined : 'Fatura já fechou'}
          >
            <Input
              id="inv-closing"
              name={closingEditable ? 'closingDate' : undefined}
              type="date"
              required
              disabled={!closingEditable}
              defaultValue={closingDate}
            />
          </Field>
          <Field label="Vencimento" htmlFor="inv-due" hint="No mesmo mês">
            <Input
              id="inv-due"
              name="dueDate"
              type="date"
              required
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </Field>
        </div>
      )}
      {storeCredit && (
        <div className="space-y-1.5 rounded-lg border px-3 py-2.5 text-sm">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              name="applyToNext"
              value="on"
              checked={all}
              onChange={(e) => setAll(e.target.checked)}
              className="mt-0.5 size-4 accent-primary"
            />
            <span>
              <span className="font-medium">Valer também para as próximas faturas</span>
              <span className="block text-xs text-muted-foreground">
                As faturas abertas e futuras vencem no mesmo dia, e as novas também.
              </span>
            </span>
          </label>
          {all && validDue && (
            <p className="pl-7 text-xs text-muted-foreground" data-testid="due-day-summary">
              Vencem todo dia {Number(due.slice(8))}
              {closingEditable
                ? ` e fecham ${storeCredit.closeBeforeDays} dias antes (esta fatura fecha em ${formatDateBR(closing)}).`
                : ' (esta fatura já fechou: só o vencimento muda).'}
            </p>
          )}
        </div>
      )}
      <FormError message={state && !state.ok ? state.error : null} />
      <Button type="submit" variant="outline" disabled={pending} className="w-full sm:w-auto">
        {pending ? 'Salvando…' : 'Salvar datas'}
      </Button>
    </form>
  );
}
