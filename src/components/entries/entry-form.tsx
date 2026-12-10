'use client';

import { type FormEvent, startTransition, useActionState, useState } from 'react';
import { benefitSpendAction } from '@/app/(app)/beneficios/actions';
import { cardPurchaseAction } from '@/app/(app)/cartoes/actions';
import { saveEntryAction } from '@/app/(app)/lancamentos/actions';
import { CategoryPicker } from '@/components/categories/category-picker';
import { Field, FormError, MoneyInput, NativeSelect } from '@/components/forms/fields';
import { FundingFields, useFundingRequest } from '@/components/forms/funding-fields';
import { StickyActions } from '@/components/forms/sticky-actions';
import { useMoney } from '@/components/money/hide-values';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { CategoryOption, UserOption } from '@/db/queries/lookups';
import { checkInvoicePurchaseDate } from '@/domain/card/current-invoice';
import { purchaseInterest, formatPercent } from '@/domain/card/store-credit';
import { addMonths, formatDateBR, formatMonthLabel } from '@/domain/dates';
import { type Cents, splitInstallments, tryParseBRL } from '@/domain/money';
import { ACCOUNT_PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from '@/lib/labels';
import { useHydrated } from '@/lib/use-hydrated';
import { cn } from '@/lib/utils';
import { type WalletOption, WalletOptions } from './wallet-options';

export type EntryFormDefaults = {
  id: string;
  version: number;
  kind: 'INCOME' | 'EXPENSE';
  amountCents: Cents;
  description: string;
  categoryId: string;
  paymentMethod: string;
  date: string;
  beneficiaryUserId: string | null;
  notes: string | null;
  pending: boolean;
  /** pago e pode voltar a "a pagar"/"a receber": a edição mostra a chave "Já paguei"/"Recebi" ligada (D69, D93) */
  reopenable?: boolean;
  /** gasto no cartão de benefícios (D78): a carteira dele; o formulário abre no modo Benefício */
  walletId?: string;
};

type Mode = 'EXPENSE' | 'INCOME' | 'CARD' | 'BENEFIT';
/** `nextDueDate`: no crediário (D73), quando vence a fatura de uma compra feita hoje (para a taxa de juros) */
export type CardOption = { id: string; name: string; kind: 'CARD' | 'STORE_CREDIT'; nextDueDate?: string };
/** D99: compra lançada de dentro da fatura atual: cartão travado e data só dentro da janela da fatura */
export type InvoiceTarget = {
  invoiceId: string;
  cardId: string;
  cardName: string;
  referenceMonth: string;
  closingDate: string;
  window: { from: string; to: string };
};
/** como escrever dinheiro nas prévias: o `brl` do `useMoney()`, que obedece ao olho */
type FormatMoney = (cents: Cents) => string;

/** Prévia das parcelas com a mesma regra do servidor (resto na 1ª). Só exibição. */
function installmentPreview(amountText: string, count: number, brl: FormatMoney): string | null {
  const r = tryParseBRL(amountText);
  if (!r.ok || r.value <= 0 || !Number.isInteger(count) || count < 2 || count > 72 || r.value < count)
    return null;
  const [first, ...rest] = splitInstallments(r.value, count);
  return first === rest[0]
    ? `${count}× de ${brl(first!)}`
    : `1ª de ${brl(first!)} + ${count - 1}× de ${brl(rest[0]!)}`;
}

/** D73: acréscimo, % sobre o valor da compra e taxa mensal aproximada (só exibição). */
function interestPreview(
  originalText: string,
  totalText: string,
  count: number,
  purchaseDate: string,
  nextDueDate: string | undefined,
  brl: FormatMoney,
): string | null {
  const original = tryParseBRL(originalText);
  const total = tryParseBRL(totalText);
  if (!original.ok || !total.ok || original.value <= 0 || total.value <= 0) return null;
  if (total.value < original.value) return 'O total não pode ser menor que o valor da compra.';
  if (total.value === original.value) return 'Sem juros.';
  const n = Number.isInteger(count) && count >= 1 && count <= 72 && total.value >= count ? count : 1;
  const firstDue = nextDueDate ?? addMonths(purchaseDate, 1);
  const parcels = splitInstallments(total.value, n).map((amountCents, i) => ({
    amountCents,
    dueDate: addMonths(firstDue, i),
  }));
  const r = purchaseInterest(original.value, parcels, purchaseDate);
  return `Acréscimo de ${brl(r.extraCents)} (${formatPercent(r.percent)}, ~${formatPercent(r.monthlyRate!)} ao mês)`;
}

export function EntryForm({
  categories,
  users,
  today,
  defaults,
  returnTo,
  cards = [],
  wallets = [],
  initialMode,
  initialCardId,
  initialWalletId,
  invoiceTarget,
}: {
  categories: CategoryOption[];
  users: UserOption[];
  today: string;
  defaults?: EntryFormDefaults;
  returnTo: string;
  cards?: CardOption[];
  wallets?: WalletOption[];
  initialMode?: Mode;
  /** cartão já escolhido (quando se vem da tela de um cartão); sem isso, o primeiro da lista */
  initialCardId?: string;
  /** carteira já escolhida (vindo da tela do cartão de benefícios) */
  initialWalletId?: string;
  /** D99: vindo de "Lançar compra" na fatura atual em aberto */
  invoiceTarget?: InvoiceTarget;
}) {
  const [entryState, entryAction, entryPending] = useActionState(saveEntryAction, null);
  const [cardState, cardAction, cardPending] = useActionState(cardPurchaseAction, null);
  const [benefitState, benefitAction, benefitPending] = useActionState(benefitSpendAction, null);
  const editMode: Mode | undefined = defaults ? (defaults.walletId ? 'BENEFIT' : defaults.kind) : undefined;
  const [mode, setMode] = useState<Mode>(
    editMode ??
      ((initialMode === 'CARD' || invoiceTarget) && cards.length
        ? 'CARD'
        : initialMode === 'BENEFIT' && wallets.length
          ? 'BENEFIT'
          : initialMode === 'INCOME'
            ? 'INCOME'
            : 'EXPENSE'),
  );
  const { brl } = useMoney();
  const [categoryId, setCategoryId] = useState(defaults?.categoryId ?? '');
  // o que foi digitado no valor, para as prévias; o campo guarda o próprio texto
  const [amountText, setAmountText] = useState('');
  const [installments, setInstallments] = useState('1');
  const [cardId, setCardId] = useState(invoiceTarget?.cardId ?? initialCardId ?? cards[0]?.id ?? '');
  // crediário: o campo grande é o valor da compra; o total com juros vem à parte (vazio = sem juros)
  const [totalText, setTotalText] = useState('');
  const [date, setDate] = useState(defaults?.date ?? today);
  const [dateError, setDateError] = useState<string | null>(null);
  // despesa/receita nova nasce "a pagar"/"a receber" (D69, D93); com a chave ligada, já mexeu na conta
  const [paid, setPaid] = useState(false);
  // edição de um lançamento pago: desmarcar "Já paguei"/"Recebi" e salvar o devolve para "a pagar"/"a receber"
  const [keepPaid, setKeepPaid] = useState(true);
  const reopening = !!defaults?.reopenable && !keepPaid;
  const [notesOpen, setNotesOpen] = useState(!!defaults?.notes);
  const [categoryMissing, setCategoryMissing] = useState(false);
  const categoryKind = mode === 'INCOME' ? 'INCOME' : 'EXPENSE';
  const options = categories.filter((c) => c.kind === categoryKind);
  const isCard = mode === 'CARD';
  // D99: a fatura só trava a compra no cartão (o formulário de cartão é o único que aparece)
  const target = isCard ? invoiceTarget : undefined;
  const isBenefit = mode === 'BENEFIT';
  const card = cards.find((c) => c.id === cardId);
  const store = isCard && card?.kind === 'STORE_CREDIT';
  const kinds = new Set(cards.map((c) => c.kind));
  // o aporte só existe em despesa paga: trocar o tipo ou desmarcar "Já paguei" tira o bloco da tela e esquece a
  // resposta que o pediu, senão ele volta com a falta antiga (D69)
  const {
    shown: shownEntry,
    stale: entryStale,
    forget: forgetEntry,
    onFormChange: onEntryFormChange,
  } = useFundingRequest(entryState);
  const state = isCard ? cardState : isBenefit ? benefitState : shownEntry;
  const hideError = !isCard && !isBenefit && entryStale;
  const pending = isCard ? cardPending : isBenefit ? benefitPending : entryPending;
  // o envio é pelo onSubmit: antes de o React assumir, o botão não envia
  const hydrated = useHydrated();
  const modes: Mode[] = editMode
    ? [editMode]
    : invoiceTarget
      ? ['CARD']
      : [
          'EXPENSE',
          'INCOME',
          ...(cards.length ? (['CARD'] as const) : []),
          ...(wallets.length ? (['BENEFIT'] as const) : []),
        ];

  const pick = (m: Mode) => {
    setMode(m);
    forgetEntry();
    const kind = m === 'INCOME' ? 'INCOME' : 'EXPENSE';
    if (!categories.some((c) => c.id === categoryId && c.kind === kind)) setCategoryId('');
    setCategoryMissing(false);
  };
  const preview = isCard
    ? installmentPreview(store && totalText ? totalText : amountText, Number(installments), brl)
    : null;
  const interest = store
    ? interestPreview(amountText, totalText, Number(installments), date, card?.nextDueDate, brl)
    : null;
  const income = mode === 'INCOME';
  // despesa ou receita nova pelo app: escolhe se já foi paga/recebida (a edição não mexe nisso)
  const paidChoice = (mode === 'EXPENSE' || income) && !defaults;
  // enviado por onSubmit (e não por <form action>) para o React não limpar o formulário quando o servidor
  // devolve "faltam R$ X, informe o aporte"
  const act = isCard ? cardAction : isBenefit ? benefitAction : entryAction;
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // a categoria é um campo oculto (CategoryPicker): o navegador não a exige sozinho
    if (!categoryId) {
      setCategoryMissing(true);
      return;
    }
    // D99: data fora da janela da fatura (o min/max do campo não segura tudo, ex.: digitação em alguns navegadores)
    const outside = target ? checkInvoicePurchaseDate(date, target.window) : null;
    if (outside) {
      setDateError(outside);
      return;
    }
    const fd = new FormData(e.currentTarget);
    // crediário sem total informado: sem juros, o total é o próprio valor da compra
    if (store && !String(fd.get('amount') ?? '').trim()) fd.set('amount', amountText);
    startTransition(() => act(fd));
  };
  const fundingShort =
    !isCard && !isBenefit && !income && paid && state && !state.ok
      ? state.details?.fundingShortCents
      : undefined;
  // 1º pedido de aporte: o bloco já diz a falta (e vira o alerta); o aviso vermelho só fica para os outros erros
  // ("O aporte precisa cobrir…", "Explique de onde veio…"), que o bloco não diz
  const shortageError =
    fundingShort !== undefined && !!state && !state.ok && state.error.startsWith('Saldo insuficiente');

  return (
    <form onSubmit={submit} onChange={onEntryFormChange} className="space-y-4">
      {defaults && (
        <>
          <input type="hidden" name="id" value={defaults.id} />
          <input type="hidden" name="version" value={defaults.version} />
        </>
      )}
      <input type="hidden" name="returnTo" value={returnTo} />
      {target && <input type="hidden" name="expectedInvoiceId" value={target.invoiceId} />}
      {!isCard && !isBenefit && <input type="hidden" name="kind" value={mode} />}

      {modes.length > 1 && (
        <div
          role="radiogroup"
          aria-label="Tipo"
          className={cn(
            'grid gap-1 rounded-lg bg-muted p-1',
            modes.length === 4 ? 'grid-cols-4' : modes.length === 3 ? 'grid-cols-3' : 'grid-cols-2',
          )}
        >
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => pick(m)}
              className={cn(
                'min-h-11 rounded-md text-sm font-medium transition-[background-color,color] duration-120 ease-concreto',
                mode === m
                  ? 'bg-card font-semibold text-foreground shadow-[inset_0_-3px_0_var(--foreground)]'
                  : 'text-muted-foreground',
                mode === m && m === 'INCOME' && 'text-income',
              )}
            >
              {m === 'EXPENSE'
                ? 'Despesa'
                : m === 'INCOME'
                  ? 'Receita'
                  : m === 'CARD'
                    ? 'Cartão'
                    : 'Benefício'}
            </button>
          ))}
        </div>
      )}

      {target && (
        <p
          data-testid="invoice-target"
          className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm font-medium text-primary"
        >
          <span>
            Cai na fatura de {formatMonthLabel(target.referenceMonth)}, fecha{' '}
            {formatDateBR(target.closingDate).slice(0, 5)}
          </span>
        </p>
      )}

      <Field
        label={store ? 'Valor da compra' : isCard ? 'Valor total da compra' : 'Valor'}
        htmlFor="amount"
        hint={store ? 'O preço do produto, sem os juros do crediário.' : undefined}
      >
        <MoneyInput
          id="amount"
          name={store ? 'originalAmount' : 'amount'}
          required
          autoFocus={!defaults}
          defaultCents={defaults?.amountCents}
          onChange={(e) => setAmountText(e.target.value)}
          className={cn(
            'h-14 pl-12 text-3xl font-semibold tracking-tight md:text-3xl',
            mode === 'INCOME' ? 'text-income' : 'text-foreground',
          )}
          prefixClassName="text-lg"
        />
      </Field>

      {isCard && (
        <div className="grid grid-cols-2 gap-3">
          {target ? (
            // cartão travado: a compra é desta fatura (para trocar de cartão, volte e abra a fatura dele)
            <Field label={store ? 'Crediário' : 'Cartão'} htmlFor="cardName">
              <input type="hidden" name="cardId" value={target.cardId} />
              <Input id="cardName" value={target.cardName} readOnly aria-readonly className="bg-muted" />
            </Field>
          ) : (
            <Field label={kinds.has('CARD') ? 'Cartão' : 'Crediário'} htmlFor="cardId">
              <NativeSelect
                id="cardId"
                name="cardId"
                required
                value={cardId}
                onChange={(e) => setCardId(e.target.value)}
              >
                {kinds.size > 1
                  ? (['CARD', 'STORE_CREDIT'] as const).map((k) => (
                      <optgroup key={k} label={k === 'CARD' ? 'Cartões' : 'Crediários'}>
                        {cards
                          .filter((c) => c.kind === k)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </optgroup>
                    ))
                  : cards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
              </NativeSelect>
            </Field>
          )}
          <Field label="Parcelas" htmlFor="installments" hint={preview ?? 'À vista = 1'}>
            <Input
              id="installments"
              name="installments"
              type="number"
              inputMode="numeric"
              min={1}
              max={72}
              required
              value={installments}
              onChange={(e) => setInstallments(e.target.value)}
            />
          </Field>
          {store && (
            <Field
              label="Total a pagar"
              htmlFor="total"
              hint={interest ?? 'Com os juros da loja. Vazio = sem juros.'}
              className="col-span-2"
            >
              <MoneyInput
                id="total"
                name="amount"
                value={totalText}
                onChange={(e) => setTotalText(e.target.value)}
              />
            </Field>
          )}
        </div>
      )}

      {isBenefit && (
        <Field label="Carteira" htmlFor="walletId" hint="Cartão pré-pago: o gasto sai do saldo da carteira.">
          <NativeSelect
            id="walletId"
            name="walletId"
            required
            defaultValue={defaults?.walletId ?? initialWalletId ?? wallets[0]?.id}
          >
            <WalletOptions wallets={wallets} />
          </NativeSelect>
        </Field>
      )}

      <Field label="Descrição" htmlFor="description">
        <Input
          id="description"
          name="description"
          required
          maxLength={180}
          defaultValue={defaults?.description}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field
          label="Categoria"
          htmlFor="categoryId"
          error={categoryMissing ? 'Escolha uma categoria.' : null}
        >
          <CategoryPicker
            id="categoryId"
            name="categoryId"
            options={options}
            kind={categoryKind}
            value={categoryId}
            invalid={categoryMissing}
            onChange={(id) => {
              setCategoryId(id);
              setCategoryMissing(false);
            }}
          />
        </Field>
        {!isCard && !isBenefit && (
          <Field label="Meio" htmlFor="paymentMethod">
            <NativeSelect
              id="paymentMethod"
              name="paymentMethod"
              defaultValue={defaults?.paymentMethod ?? 'PIX'}
            >
              {ACCOUNT_PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABEL[m]}
                </option>
              ))}
            </NativeSelect>
          </Field>
        )}
        {(isCard || isBenefit) && (
          <BeneficiaryField users={users} defaultValue={defaults?.beneficiaryUserId ?? ''} />
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field
          label={
            defaults?.pending || reopening || (paidChoice && !paid)
              ? income
                ? 'Previsão'
                : 'Vencimento'
              : isCard
                ? 'Data da compra'
                : isBenefit
                  ? 'Data do gasto'
                  : 'Data'
          }
          htmlFor="date"
          error={dateError}
          hint={
            target
              ? `De ${formatDateBR(target.window.from)} a ${formatDateBR(target.window.to)}.`
              : !isCard && !defaults?.pending && paid && date > today
                ? `Data futura: fica agendado e só entra no saldo em ${formatDateBR(date)}.`
                : undefined
          }
        >
          <Input
            id="date"
            name="date"
            type="date"
            required
            min={target?.window.from}
            max={target?.window.to}
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setDateError(null);
            }}
          />
        </Field>
        {!isCard && !isBenefit && (
          <BeneficiaryField users={users} defaultValue={defaults?.beneficiaryUserId ?? ''} />
        )}
      </div>

      {defaults?.reopenable && (
        <div>
          {reopening && <input type="hidden" name="paid" value="false" />}
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm">
            <input
              type="checkbox"
              checked={keepPaid}
              onChange={(e) => setKeepPaid(e.target.checked)}
              className="mt-0.5 size-4 accent-primary"
            />
            <span>
              <span className="font-medium">{income ? 'Recebi' : 'Já paguei'}</span>
              <span className="block text-xs text-muted-foreground">
                {income
                  ? keepPaid
                    ? 'Desmarque para voltar a “a receber”: sai do saldo da conta até você dar baixa em “Recebi”.'
                    : 'Ao salvar, volta a ficar a receber, previsto para a data escolhida, e só entra no saldo na baixa em “Recebi”.'
                  : keepPaid
                    ? 'Desmarque para voltar a “a pagar”: sai do pago e o valor volta para o saldo da conta.'
                    : 'Ao salvar, volta a ficar a pagar, vencendo na data escolhida, e só sai do saldo na baixa em “Paguei”.'}
              </span>
            </span>
          </label>
        </div>
      )}

      {paidChoice && (
        <div>
          <input type="hidden" name="paid" value="false" />
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm">
            <input
              type="checkbox"
              name="paid"
              value="true"
              checked={paid}
              onChange={(e) => {
                setPaid(e.target.checked);
                forgetEntry();
              }}
              className="mt-0.5 size-4 accent-primary"
            />
            <span>
              <span className="font-medium">{income ? 'Recebi' : 'Já paguei'}</span>
              <span className="block text-xs text-muted-foreground">
                {income
                  ? paid
                    ? 'Entra no saldo da conta agora, na data escolhida.'
                    : 'Fica a receber, e só entra no saldo quando você der baixa em “Recebi”. Passou da data sem baixa, fica atrasada.'
                  : paid
                    ? 'Sai do saldo da conta agora, na data escolhida.'
                    : 'Fica a pagar, e só sai do saldo quando você der baixa em “Paguei”. Passou do vencimento sem baixa, fica atrasada.'}
              </span>
            </span>
          </label>
        </div>
      )}

      {notesOpen ? (
        <Field label="Observações" htmlFor="notes">
          <Textarea
            id="notes"
            name="notes"
            rows={2}
            maxLength={2000}
            autoFocus={!defaults?.notes}
            defaultValue={defaults?.notes ?? ''}
          />
        </Field>
      ) : (
        <button
          type="button"
          onClick={() => setNotesOpen(true)}
          className="relative text-sm font-medium text-primary underline-offset-4 after:absolute after:inset-x-0 after:-inset-y-3 after:content-[''] hover:underline focus-visible:underline"
        >
          + Adicionar observação
        </button>
      )}

      {fundingShort !== undefined && (
        <FundingFields
          shortCents={fundingShort}
          idPrefix="entry"
          stale={entryStale}
          announce={shortageError}
        />
      )}

      <FormError message={!hideError && !shortageError && state && !state.ok ? state.error : null} />

      {defaults ? (
        <Button type="submit" className="h-11 w-full" disabled={pending || !hydrated}>
          {pending ? 'Salvando…' : 'Salvar alterações'}
        </Button>
      ) : (
        // lançar novo: o botão fica sempre à vista, acima da barra inferior e do teclado
        <StickyActions>
          <Button type="submit" className="h-11" disabled={pending || !hydrated}>
            {pending ? 'Salvando…' : 'Lançar'}
          </Button>
        </StickyActions>
      )}
    </form>
  );
}

function BeneficiaryField({ users, defaultValue }: { users: UserOption[]; defaultValue: string }) {
  return (
    <Field label="De quem é" htmlFor="beneficiaryUserId">
      <NativeSelect id="beneficiaryUserId" name="beneficiaryUserId" defaultValue={defaultValue}>
        <option value="">Casal</option>
        {users.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}
