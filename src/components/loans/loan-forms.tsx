'use client';

import { type FormEvent, startTransition, useActionState, useState } from 'react';
import { createLoanAction, payLoanAction } from '@/app/(app)/emprestimos/actions';
import { Field, FormError, MoneyInput } from '@/components/forms/fields';
import { FundingFields, useFundingRequest } from '@/components/forms/funding-fields';
import { StickyActions } from '@/components/forms/sticky-actions';
import { Amount } from '@/components/money/amount';
import { useMoney } from '@/components/money/hide-values';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tag } from '@/components/ui/tag';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toaster';
import type { LoanInstallmentView } from '@/db/queries/loans';
import { buildLoanInstallments, MAX_LOAN_INSTALLMENTS } from '@/domain/loans/loans';
import { tryParseBRL, type Cents } from '@/domain/money';
import { formatDateBR } from '@/domain/dates';
import { cn } from '@/lib/utils';
import { useHydrated } from '@/lib/use-hydrated';

/** Prévia do parcelamento com a mesma regra do servidor (resto na 1ª). Só exibição. */
function loanPreview(
  totalText: string,
  principalText: string,
  count: number,
  brl: (cents: Cents) => string,
): string | null {
  const total = tryParseBRL(totalText);
  const principal = tryParseBRL(principalText);
  if (
    !total.ok ||
    total.value <= 0 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > MAX_LOAN_INSTALLMENTS
  ) {
    return null;
  }
  if (total.value < count) return null;
  const [first, ...rest] = buildLoanInstallments(total.value, count, '2026-01-01').map((p) => p.amountCents);
  const parcels =
    rest.length === 0 || first === rest[0]
      ? `${count}× de ${brl(first!)}`
      : `1ª de ${brl(first!)} + ${count - 1}× de ${brl(rest[0]!)}`;
  if (!principal.ok || principal.value <= 0 || total.value < principal.value) return parcels;
  const interest = total.value - principal.value;
  const pct = ((interest * 10000) / principal.value / 100).toFixed(2).replace('.', ',');
  return `${parcels}, juros embutidos ${brl(interest)} (${pct}% sobre o recebido)`;
}

export function LoanForm({ today, defaultFirstDue }: { today: string; defaultFirstDue: string }) {
  const { brl } = useMoney();
  const [state, action, pending] = useActionState(createLoanAction, null);
  const [principal, setPrincipal] = useState('');
  const [total, setTotal] = useState('');
  const [count, setCount] = useState('12');
  const preview = loanPreview(total, principal, Number(count), brl);

  return (
    <form action={action} className="space-y-4">
      <Field label="Nome" htmlFor="l-name" hint="Ex.: Empréstimo pessoal, Consignado">
        <Input id="l-name" name="name" required maxLength={80} />
      </Field>
      <Field label="Quem emprestou (opcional)" htmlFor="l-lender">
        <Input id="l-lender" name="lender" maxLength={80} placeholder="Banco, financeira…" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Valor recebido" htmlFor="l-principal" hint="O que caiu na conta.">
          <MoneyInput
            id="l-principal"
            name="principal"
            required
            value={principal}
            onChange={(e) => setPrincipal(e.target.value)}
          />
        </Field>
        <Field label="Total a pagar" htmlFor="l-total" hint="Já com os juros.">
          <MoneyInput
            id="l-total"
            name="total"
            required
            value={total}
            onChange={(e) => setTotal(e.target.value)}
          />
        </Field>
      </div>
      <Field label="Parcelas" htmlFor="l-count" hint={preview ?? 'O app divide o total em parcelas mensais.'}>
        <Input
          id="l-count"
          name="installments"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_LOAN_INSTALLMENTS}
          required
          value={count}
          onChange={(e) => setCount(e.target.value)}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Recebi em" htmlFor="l-received">
          <Input id="l-received" name="receivedDate" type="date" required defaultValue={today} max={today} />
        </Field>
        <Field label="Vence a 1ª parcela" htmlFor="l-first">
          <Input id="l-first" name="firstDueDate" type="date" required defaultValue={defaultFirstDue} />
        </Field>
      </div>
      <Field label="Observações" htmlFor="l-notes">
        <Textarea id="l-notes" name="notes" rows={2} maxLength={2000} />
      </Field>
      <p className="max-w-[65ch] text-meta text-muted-foreground">
        O valor recebido entra no saldo da conta (sem contar como receita). Cada parcela vira uma conta a
        pagar no dia do vencimento, e você dá baixa quando pagar. Para adiantar, use “Pagar parcelas” no
        empréstimo.
      </p>
      <FormError message={state && !state.ok ? state.error : null} />
      {/* cadastrar: o botão fica sempre à vista, acima da barra inferior e do teclado */}
      <StickyActions>
        <Button type="submit" className="h-11" disabled={pending}>
          {pending ? 'Salvando…' : 'Cadastrar empréstimo'}
        </Button>
      </StickyActions>
    </form>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export type PayPreviewState = { kind: 'empty' } | { kind: 'invalid' } | { kind: 'diff'; diff: Cents };

/** Prévia de "Pagar parcelas": valor `<= 0` é inválido (não vira desconto; o servidor recusa `paid <= 0`). */
export function payPreviewState(scheduledSum: Cents, paidText: string | null): PayPreviewState {
  if (paidText === null) return { kind: 'diff', diff: 0 };
  const paid = tryParseBRL(paidText);
  if (!paid.ok) return { kind: 'empty' };
  if (paid.value <= 0) return { kind: 'invalid' };
  return { kind: 'diff', diff: scheduledSum - paid.value };
}

export function PayPreview({ scheduledSum, paidText }: { scheduledSum: Cents; paidText: string | null }) {
  const preview = payPreviewState(scheduledSum, paidText);
  return (
    <p className="text-sm text-muted-foreground" aria-live="polite" data-testid="pay-preview">
      {preview.kind === 'diff' ? 'Programado' : 'Parcelas escolhidas:'} <Amount cents={scheduledSum} />
      {preview.kind === 'invalid' && '. O valor pago precisa ser maior que zero.'}
      {preview.kind === 'diff' && preview.diff === 0 && ', sem desconto'}
      {preview.kind === 'diff' && preview.diff !== 0 && (
        <>
          , {preview.diff > 0 ? 'desconto' : 'acréscimo'} de <Amount cents={Math.abs(preview.diff)} />
        </>
      )}
    </p>
  );
}

/**
 * Parcelas do empréstimo numa lista só: as pagas com o que foi pago (adiantou/atrasou, desconto/acréscimo) e as
 * pendentes com seleção. "Pagar N parcelas" fica sempre à vista e abre o painel que pergunta quanto você pagou e
 * quando; o desconto é a soma das escolhidas menos o que você pagou (ou o acréscimo, se pagou mais).
 */
export function LoanInstallments({
  loanId,
  installments,
  total,
  today,
}: {
  loanId: string;
  installments: LoanInstallmentView[];
  total: number;
  today: string;
}) {
  const { hidden, brl } = useMoney();
  const pendingList = installments.filter((i) => i.paidCents === null);
  const [chosen, setChosen] = useState<string[]>(() => (pendingList[0] ? [pendingList[0].id] : []));
  const [paidText, setPaidText] = useState<string | null>(null); // null = ainda segue a soma das parcelas
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(
    async (prev: Awaited<ReturnType<typeof payLoanAction>> | null, fd: FormData) => {
      const r = await payLoanAction(prev, fd);
      if (r.ok) {
        // pagou: fecha o painel, limpa a escolha e avisa no rodapé
        setOpen(false);
        setChosen([]);
        setPaidText(null);
        toast(
          `Pagamento registrado: ${brl(r.data.paidCents)}${
            r.data.savingsCents > 0 ? `, economia de ${brl(r.data.savingsCents)}` : ''
          }${r.data.lateFeesCents > 0 ? `, acréscimo de ${brl(r.data.lateFeesCents)}` : ''}.`,
        );
      }
      return r;
    },
    null,
  );

  // depois de pagar, a lista muda: só vale o que continua pendente
  const selected = chosen.filter((id) => pendingList.some((p) => p.id === id));
  const scheduledSum = pendingList
    .filter((p) => selected.includes(p.id))
    .reduce((s, p) => s + p.scheduledCents, 0);

  // onSubmit (e não <form action>): o React não limpa o formulário quando o servidor pede o aporte. Antes de o React
  // assumir, o botão não envia
  const hydrated = useHydrated();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };
  // fechar o painel ou trocar parcelas esquece a resposta: as parcelas marcadas ficam fora do formulário (D69)
  const { shown, stale, forget, onFormChange } = useFundingRequest(state);
  const fundingShort = shown && !shown.ok ? shown.details?.fundingShortCents : undefined;
  const openingUnknown = !!shown && !shown.ok && !!shown.details?.openingUnknown;
  const openChange = (next: boolean) => {
    setOpen(next);
    if (!next) forget();
  };

  const choose = (ids: string[]) => {
    setChosen(ids);
    setPaidText(null); // trocou as parcelas: volta a sugerir a soma
    forget();
  };
  const toggle = (id: string) =>
    choose(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  return (
    <>
      <section aria-label="Parcelas" className="overflow-hidden rounded-lg border bg-card">
        <header className="space-y-1 border-b px-4 py-3">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Parcelas</h2>
            {pendingList.length > 0 && (
              <span className="-mr-2 flex gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => choose(pendingList.map((p) => p.id))}
                >
                  Todas ({pendingList.length})
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => choose([])}>
                  Limpar
                </Button>
              </span>
            )}
          </div>
          <p className="max-w-[65ch] text-meta text-muted-foreground">
            {pendingList.length > 0
              ? 'Marque as que você pagou. Cada parcela também aparece em Lançamentos e na Início quando chega o mês.'
              : 'Cada parcela também aparece em Lançamentos e na Início quando chega o mês.'}
          </p>
        </header>
        <ul className="divide-y">
          {installments.map((i) => {
            const isPaid = i.paidCents !== null;
            const diffPaid = isPaid ? i.scheduledCents - i.paidCents! : 0;
            const facts = isPaid
              ? [
                  `vencimento ${formatDateBR(i.dueDate)}`,
                  i.daysEarly !== null && i.daysEarly > 0 && `adiantou ${plural(i.daysEarly, 'dia', 'dias')}`,
                  i.daysEarly !== null && i.daysEarly < 0 && `atrasou ${plural(-i.daysEarly, 'dia', 'dias')}`,
                ]
                  .filter(Boolean)
                  .join(', ')
              : `${i.overdue ? 'venceu' : 'vence'} ${formatDateBR(i.dueDate)}`;
            const body = (
              <>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-base font-[550]">
                      {i.number}/{total}
                    </span>
                    {isPaid ? (
                      <Tag tone="paid">Paga em {formatDateBR(i.paidDate!)}</Tag>
                    ) : (
                      i.overdue && <Tag tone="late">Atrasada</Tag>
                    )}
                  </span>
                  <span className="text-meta text-muted-foreground">{facts}</span>
                  {isPaid && diffPaid !== 0 && (
                    <span
                      className={cn(
                        'text-meta',
                        hidden ? 'text-muted-foreground' : diffPaid > 0 ? 'text-income' : 'text-destructive',
                      )}
                    >
                      {diffPaid > 0 ? 'Desconto' : 'Acréscimo'} de <Amount cents={Math.abs(diffPaid)} />,
                      programado <Amount cents={i.scheduledCents} />
                    </span>
                  )}
                </span>
                <Amount
                  cents={isPaid ? i.paidCents! : i.scheduledCents}
                  pending={!isPaid}
                  className="shrink-0 text-base font-medium"
                />
              </>
            );
            const row = 'flex min-h-16 items-center gap-3 px-4 py-2 pointer-fine:min-h-13';
            return (
              <li key={i.id} data-testid="loan-installment">
                {isPaid ? (
                  <div className={row}>{body}</div>
                ) : (
                  <label
                    className={cn(
                      row,
                      'cursor-pointer transition-[background-color] duration-120 ease-concreto hover:bg-accent active:bg-accent/60 has-checked:bg-accent/60',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={selected.includes(i.id)}
                      onChange={() => toggle(i.id)}
                      className="size-5 shrink-0 accent-primary"
                    />
                    {body}
                  </label>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {pendingList.length > 0 && (
        <StickyActions>
          <Button
            type="button"
            className="h-11"
            disabled={selected.length === 0}
            onClick={() => setOpen(true)}
          >
            {selected.length === 0 ? (
              'Escolha as parcelas que pagou'
            ) : (
              <span>
                Pagar {plural(selected.length, 'parcela', 'parcelas')} (<Amount cents={scheduledSum} />)
              </span>
            )}
          </Button>
        </StickyActions>
      )}

      <Dialog open={open} onOpenChange={openChange}>
        <DialogContent money>
          <DialogHeader>
            <DialogTitle>Pagar parcelas</DialogTitle>
            <DialogDescription>
              {selected.length === 1 ? 'Parcela ' : 'Parcelas '}
              {pendingList
                .filter((p) => selected.includes(p.id))
                .map((p) => `${p.number}/${total}`)
                .join(', ')}
              . Programado <Amount cents={scheduledSum} />.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} onChange={onFormChange} className="space-y-3">
            <input type="hidden" name="loanId" value={loanId} />
            {selected.map((id) => (
              <input key={id} type="hidden" name="installmentId" value={id} />
            ))}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Valor que paguei" htmlFor="lp-paid">
                <MoneyInput
                  id="lp-paid"
                  name="paid"
                  required
                  defaultValue={paidText ?? undefined}
                  defaultCents={scheduledSum}
                  onChange={(e) => setPaidText(e.target.value)}
                />
              </Field>
              <Field label="Data do pagamento" htmlFor="lp-date">
                <Input id="lp-date" name="date" type="date" required defaultValue={today} max={today} />
              </Field>
            </div>
            <PayPreview scheduledSum={scheduledSum} paidText={paidText} />
            {fundingShort !== undefined && (
              <FundingFields
                shortCents={fundingShort}
                openingUnknown={openingUnknown}
                idPrefix="loan"
                stale={stale}
              />
            )}
            <FormError message={!stale && shown && !shown.ok ? shown.error : null} />
            <Button
              type="submit"
              disabled={pending || !hydrated || selected.length === 0}
              className="h-11 w-full"
            >
              {pending ? 'Registrando…' : 'Registrar pagamento'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
