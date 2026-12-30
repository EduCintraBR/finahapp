'use client';

import { type FormEvent, useCallback, useState } from 'react';
import Link from 'next/link';
import { Field, MoneyInput } from '@/components/forms/fields';
import { Amount } from '@/components/money/amount';
import { Input } from '@/components/ui/input';

/**
 * Aporte (D69): aparece quando o pagamento deixaria a conta sem saldo. O usuário diz quanto entrou e de onde veio;
 * isso vira uma entrada no saldo (fora das receitas) com a observação, para ele entender depois.
 * `shortCents` = o mínimo exigido (vem do servidor).
 *
 * A falta vale para o valor e a data daquele envio. O formulário-pai controla `stale` via `useFundingRequest`:
 * quando a pessoa mexe em qualquer outro campo depois da resposta do servidor (baixa o valor, troca a data, outra
 * parcela), o bloco fica oculto e desabilitado (não é validado nem enviado) e o `<FormError>` da falta antiga some
 * junto. Sem isso, o "Valor do aporte" antigo ia junto e o servidor, que aceita qualquer aporte que cubra a falta,
 * gravava um aporte maior que a falta nova. Enquanto o formulário fica aberto, o que foi digitado em "De onde veio"
 * continua; se ainda faltar saldo, o servidor pede de novo com a falta nova.
 *
 * Quando o bloco sai da tela (fecha o painel, troca parcelas, desmarca "Já paguei", troca o tipo), `forget()` em
 * `useFundingRequest` descarta a resposta antiga para o bloco não voltar ao reabrir.
 */
export function FundingFields({
  shortCents,
  idPrefix,
  stale = false,
  announce = false,
  openingUnknown = false,
}: {
  shortCents: number;
  idPrefix: string;
  stale?: boolean;
  /** o formulário não mostra o `<FormError>` da mesma falta: o título do bloco é o alerta lido pelo leitor de tela */
  announce?: boolean;
  /** Família nova que ainda não informou o saldo inicial (EDU-106): aporte não é saldo inicial */
  openingUnknown?: boolean;
}) {
  return (
    <fieldset
      data-funding-fields=""
      hidden={stale}
      disabled={stale}
      aria-label="Aporte"
      data-testid="funding-fields"
      className="min-w-0 space-y-3 rounded-lg border border-warning bg-warning/10 p-3 focus-within:border-foreground"
    >
      {/* um alerta só: o aviso do saldo inicial vai junto da falta */}
      <div role={announce ? 'alert' : undefined} className="space-y-3">
        <p className="text-sm font-medium">
          Saldo insuficiente: faltam <Amount cents={shortCents} /> na conta.
        </p>
        {openingUnknown && (
          <p className="text-sm">
            O saldo inicial ainda não foi informado. Informe em{' '}
            <Link
              href="/ajustes#saldo-inicial"
              className="font-semibold underline decoration-foreground underline-offset-4"
            >
              Ajustes, em Conta principal
            </Link>
            . Ao sair desta tela, o que você digitou não fica salvo.
          </p>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Registre de onde veio o dinheiro que cobre a diferença. Ele entra no saldo como um aporte (fora das
        receitas do mês), com a sua observação.
      </p>
      <Field label="Valor do aporte" htmlFor={`${idPrefix}-fundingAmount`}>
        <MoneyInput
          key={shortCents}
          id={`${idPrefix}-fundingAmount`}
          name="fundingAmount"
          required
          defaultCents={shortCents}
        />
      </Field>
      <Field
        label="De onde veio"
        htmlFor={`${idPrefix}-fundingNote`}
        hint="Ex.: poupança, empréstimo da mãe, venda do notebook."
      >
        <Input id={`${idPrefix}-fundingNote`} name="fundingNote" required minLength={3} maxLength={300} />
      </Field>
    </fieldset>
  );
}

/** Campos cujo valor muda o cálculo da falta de saldo (editar descrição, meio ou observações não caduca o aporte). */
const BALANCE_FIELDS = new Set(['amount', 'paid', 'date']);

/**
 * Controla a validade da resposta do servidor (`state` do `useActionState`) que pediu aporte (D69):
 * - `onFormChange`: ligado no `onChange` do `<form>` (roda no mesmo lote do React, depois do `onChange` de campos
 *   controlados como `MoneyInput`). Mudar valor ou data (`amount`, `paid`, `date`) enquanto `FundingFields` está no
 *   formulário marca `stale = true`, escondendo/desabilitando o bloco (preservando "De onde veio") e sumindo com o
 *   `<FormError>`. Editar descrição, meio ou observações mantém o bloco visível.
 * - `forget()`: o bloco saiu da tela (fechou painel, trocou parcelas, desmarcou "Já paguei", trocou tipo) →
 *   descarta `shown` até a próxima resposta, para o bloco não reaparecer ao voltar.
 */
export function useFundingRequest<S>(state: S) {
  const [forgotten, setForgotten] = useState<{ state: S } | null>(null);
  const [edited, setEdited] = useState<{ state: S } | null>(null);
  const isForgotten = forgotten !== null && forgotten.state === state;
  const shown = isForgotten ? null : state;
  const stale = isForgotten || (edited !== null && edited.state === state);
  const forget = useCallback(
    () => setForgotten((prev) => (prev && prev.state === state ? prev : { state })),
    [state],
  );
  const onFormChange = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      if (!(e.target instanceof Element)) return;
      if (e.target.closest('[data-funding-fields]')) return;
      const name = e.target.getAttribute('name');
      if (!name || !BALANCE_FIELDS.has(name)) return;
      if (!e.currentTarget.querySelector('[data-funding-fields]')) return;
      setEdited((prev) => (prev && prev.state === state ? prev : { state }));
    },
    [state],
  );
  return { shown, stale, forget, onFormChange };
}
