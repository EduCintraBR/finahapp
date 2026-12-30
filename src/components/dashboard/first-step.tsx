import type { ReactNode } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { chooseFirstStepAction } from '@/app/(app)/(inicio)/actions';
import { FirstBalanceForm } from '@/components/dashboard/first-balance-form';
import { Button } from '@/components/ui/button';
import type { ISODate } from '@/domain/dates';
import type { FirstStepFacts } from '@/domain/first-step';
import { HOME_TITLE_ID } from '@/lib/first-balance';

const LINK = 'font-semibold underline decoration-rule-strong underline-offset-4';

/** "Vamos começar" (EDU-106): no lugar do Início, enquanto a Família nova não informou o saldo nem tocou em "Agora não". */
export function Welcome({ today }: { today: ISODate }) {
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <div className="space-y-2">
        {/* id do Início: o foco volta para cá ao fechar o tour aberto por "Ver o tour de novo" */}
        <h1
          id={HOME_TITLE_ID}
          tabIndex={-1}
          className="text-[1.4375rem] leading-tight font-semibold tracking-[-0.01em] outline-none"
        >
          Vamos começar
        </h1>
        <p className="text-base">
          Primeiro, diga quanto tem na conta. É daí que o Finah calcula o seu saldo.
        </p>
      </div>
      <FirstBalanceForm today={today} />
      <p className="border-t pt-4 text-meta text-muted-foreground">
        As categorias mais comuns já estão criadas. Dá para mudar em{' '}
        <Link href="/categorias" className={`${LINK} text-foreground`}>
          Categorias
        </Link>
        .
      </p>
    </div>
  );
}

/** Aviso sob o valor do saldo enquanto ninguém informou o saldo inicial da Família nova. */
export function BalanceNotice() {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      Saldo inicial não informado.
      <Link
        href="/ajustes#saldo-inicial"
        className={`${LINK} inline-flex min-h-11 items-center text-foreground`}
      >
        Informar
      </Link>
    </p>
  );
}

type Step = {
  title: string;
  done: boolean;
  href: string;
  action: string;
  /** nome do botão para leitor de tela, quando o título não começa pelo texto do botão */
  label?: string;
  hint?: ReactNode;
};

/**
 * "Primeiros passos" (EDU-106): no espaço dos lembretes do Início, até o primeiro lançamento ou "Dispensar". Só o
 * primeiro passo em aberto tem botão cheio. O convite do cônjuge entra aqui quando existir no app.
 */
export function FirstSteps({ facts }: { facts: FirstStepFacts }) {
  const steps: Step[] = [
    {
      title: 'Saldo da conta',
      done: facts.balanceConfirmed,
      href: '/ajustes#saldo-inicial',
      action: 'Informar',
      label: 'Informar o saldo da conta',
    },
    {
      title: 'Cadastrar um cartão',
      done: facts.hasCard,
      href: '/cartoes/novo',
      action: 'Cadastrar',
      hint: 'Compra parcelada antiga se registra depois, na tela do cartão.',
    },
    {
      title: 'Cadastrar o que se repete',
      done: facts.hasRecurring,
      href: '/fixos/novo',
      action: 'Cadastrar',
      hint: 'Salário, aluguel, assinaturas.',
    },
    {
      title: 'Lançar a primeira despesa ou receita',
      done: !facts.empty,
      href: '/lancamentos/novo',
      action: 'Lançar',
      hint: (
        <>
          Ou{' '}
          <Link
            href="/lancamentos/importar"
            className={`${LINK} inline-flex min-h-6 items-center text-foreground`}
          >
            importe o extrato do banco
          </Link>
          .
        </>
      ),
    },
  ];
  const next = steps.findIndex((s) => !s.done);
  return (
    <section aria-label="Primeiros passos" className="mt-4 flex flex-col gap-2">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Primeiros passos</h2>
        <form action={chooseFirstStepAction.bind(null, 'dismissed')}>
          <button
            type="submit"
            className={`${LINK} -mr-2 min-h-11 cursor-pointer rounded-md px-2 text-sm transition-[background-color] duration-120 ease-concreto hover:bg-accent`}
          >
            Dispensar
          </button>
        </form>
      </div>
      <ol className="divide-y overflow-hidden rounded-lg border bg-card">
        {steps.map((s, i) => (
          <li key={s.title} className="flex items-start gap-3 px-4 py-3 sm:items-center">
            {s.done ? (
              <span
                aria-hidden
                className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-foreground text-background"
              >
                <Check className="size-4" strokeWidth={3} />
              </span>
            ) : (
              <span aria-hidden className="size-6 shrink-0 rounded-sm border border-dashed border-input" />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <div className="min-w-0">
                <p className="text-base leading-6 font-[550]">{s.title}</p>
                {!s.done && s.hint && <p className="text-meta text-muted-foreground">{s.hint}</p>}
              </div>
              {!s.done && (
                <Button
                  asChild
                  variant={i === next ? 'default' : 'outline'}
                  className="h-11 w-fit shrink-0 sm:w-28"
                >
                  <Link href={s.href} aria-label={s.label ?? s.title}>
                    {s.action}
                  </Link>
                </Button>
              )}
            </div>
            {s.done && <span className="shrink-0 text-meta leading-6 font-medium">Feito</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}
