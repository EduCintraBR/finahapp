'use client';

import { useEffect, useRef, useState } from 'react';
import { Field, MoneyInput } from '@/components/forms/fields';
import { Input } from '@/components/ui/input';
import { formatBRL, formatDecimalBR } from '@/domain/money';

/**
 * Aporte (D69): aparece quando o pagamento deixaria a conta sem saldo. O usuário diz quanto entrou e de onde veio;
 * isso vira uma entrada no saldo (fora das receitas) com a observação, para ele entender depois.
 * `shortCents` = o mínimo exigido (vem do servidor).
 *
 * A falta vale para o valor e a data daquele envio. `request` é a resposta do servidor que pediu o aporte (o `state`
 * do `useActionState`): se a pessoa mexe em qualquer outro campo do formulário depois dela (baixa o valor, troca a
 * data, outra parcela), o bloco some e fica desabilitado, então não é validado nem enviado. Sem isso, o "Valor do
 * aporte" antigo ia junto e o servidor, que aceita qualquer aporte que cubra a falta, gravava um aporte maior que a
 * falta nova. O que foi digitado fica; se ainda faltar saldo, o servidor pede de novo, com a falta nova (e uma resposta
 * nova reabre o bloco).
 */
export function FundingFields({
  shortCents,
  idPrefix,
  request,
}: {
  shortCents: number;
  idPrefix: string;
  request?: unknown;
}) {
  const ref = useRef<HTMLFieldSetElement>(null);
  // a resposta do servidor depois da qual o formulário mudou: o aporte dela não vale mais
  const [changedAfter, setChangedAfter] = useState<unknown>(undefined);
  const stale = request !== undefined && changedAfter === request;

  useEffect(() => {
    const fieldset = ref.current;
    const form = fieldset?.form ?? fieldset?.closest('form');
    if (!fieldset || !form || request === undefined) return;
    const onEdit = (e: Event) => {
      if (!fieldset.contains(e.target as Node)) setChangedAfter(request);
    };
    form.addEventListener('input', onEdit);
    form.addEventListener('change', onEdit);
    return () => {
      form.removeEventListener('input', onEdit);
      form.removeEventListener('change', onEdit);
    };
  }, [request]);

  return (
    <fieldset
      ref={ref}
      hidden={stale}
      disabled={stale}
      aria-label="Aporte"
      data-testid="funding-fields"
      className="min-w-0 space-y-3 rounded-lg border border-warning bg-warning/10 p-3"
    >
      <p className="text-sm font-medium">Saldo insuficiente: faltam {formatBRL(shortCents)} na conta.</p>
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
          defaultValue={formatDecimalBR(shortCents)}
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
