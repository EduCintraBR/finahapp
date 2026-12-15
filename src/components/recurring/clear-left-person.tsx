'use client';

import { useActionState } from 'react';
import { clearLeftPersonAction } from '@/app/(app)/fixos/actions';
import { FormError } from '@/components/forms/fields';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Aviso do fixo de quem saiu (EDU-107): as próximas contas ainda saem com o nome; `Tirar o nome` vale para elas
 * (as já geradas não mudam). É aviso, não erro: texto normal. No erro, a faixa vermelha fica acima do botão.
 * Fica montado também sem aviso (`name` nulo): ao tirar, a tela lê de novo e a frase de sucesso fica no lugar dele.
 */
export function ClearLeftPerson({
  id,
  title,
  name,
  couple,
  className,
}: {
  id: string;
  /** descrição do fixo: na lista há vários botões iguais, e o leitor de tela precisa dizer de qual é */
  title: string;
  /** nome com o sufixo, ex.: `Ana (saiu da Família)`; nulo: o fixo não é de quem saiu */
  name: string | null;
  /** 2 pessoas ativas: sem pessoa vira "Casal" */
  couple: boolean;
  className?: string;
}) {
  const [state, action, pending] = useActionState(clearLeftPersonAction, null);
  if (state?.ok) {
    return (
      <p role="status" className={cn('text-sm', className)}>
        {couple
          ? 'Pronto. As próximas contas saem como Casal.'
          : 'Pronto. As próximas contas saem sem pessoa.'}
      </p>
    );
  }
  if (!name) return null;
  return (
    <form action={action} className={cn('space-y-3', className)}>
      <input type="hidden" name="id" value={id} />
      <p className="text-sm break-words">De {name}. As próximas contas ainda saem com esse nome.</p>
      <FormError message={state && !state.ok ? state.error : null} />
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? 'Tirando…' : 'Tirar o nome'}
        <span className="sr-only"> do fixo {title}</span>
      </Button>
    </form>
  );
}
