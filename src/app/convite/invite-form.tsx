'use client';

import Link from 'next/link';
import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Field, FormError } from '@/components/forms/fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { useHydrated } from '@/lib/use-hydrated';
import { acceptInviteAction, type AcceptInviteState } from './actions';

const EMPTY = { token: '', name: '', email: '', password: '', passwordRepeat: '' };
/** A partir de 768 px (`md`), o campo do convite e a faixa do erro aparecem juntos na tela. */
const WIDE_QUERY = '(min-width: 48rem)';

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

/** O trecho depois do `#`. No servidor é sempre vazio: o navegador não manda o fragmento. */
function useHash(): string {
  return useSyncExternalStore(
    subscribeToHash,
    () => window.location.hash.slice(1),
    () => '',
  );
}

function subscribeToWide(onChange: () => void) {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

function useWideViewport(): boolean {
  return useSyncExternalStore(
    subscribeToWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => false,
  );
}

/**
 * Passo 1 do cadastro por convite (EDU-104). O token do link fica só no `#` e na memória: nunca aparece na tela nem no
 * HTML, e vai ao servidor só no corpo do POST. A validação é toda do servidor, que devolve uma mensagem por campo.
 */
export function InviteForm() {
  // Controlados: o React limpa o formulário depois de cada envio, e o erro precisa manter o que foi digitado.
  const [values, setValues] = useState(EMPTY);
  // O token do link que a pessoa trocou ou que o servidor recusou: daí em diante vale o campo. Outro link reabre a caixa.
  const [discarded, setDiscarded] = useState('');
  const hash = useHash();
  const wide = useWideViewport();
  const linkToken = hash === discarded ? '' : hash;
  const hydrated = useHydrated();

  const [state, action, pending] = useActionState(
    async (prev: AcceptInviteState | null, formData: FormData): Promise<AcceptInviteState> => {
      if (linkToken) formData.set('token', linkToken);
      let next: AcceptInviteState;
      try {
        next = await acceptInviteAction(prev, formData);
      } catch {
        // Sem rede a ação nem chega ao servidor. Mesmo texto do erro `failed` dele.
        return {
          ok: false,
          reason: 'failed',
          error: 'Não foi possível criar a conta agora. Confira a internet e tente de novo.',
        };
      }
      if (next.ok) window.history.replaceState(null, '', '/convite');
      // Só o do link sai: o código colado fica no campo para a pessoa conferir.
      else if (next.reason === 'refused' && linkToken) setDiscarded(linkToken);
      return next;
    },
    null,
  );

  const failure = state && !state.ok ? state : null;
  const refused = failure?.reason === 'refused';
  // Em 375 px o campo do convite e a faixa acima do botão não cabem juntos; no desktop aparecem juntos, sem repetir.
  const repeatRefused = refused && !wide;
  // Os erros somem durante o envio: se voltarem iguais, o leitor de tela lê de novo.
  const errors = !pending && failure?.reason === 'fields' ? failure.fields : {};
  const formError = !pending && failure && failure.reason !== 'fields' ? failure.error : null;
  const readOnly = pending || !hydrated;

  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!state || state.ok) return;
    const firstInvalid = formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]');
    if (state.reason === 'fields') firstInvalid?.focus();
    if (state.reason === 'refused' && !window.matchMedia(WIDE_QUERY).matches) {
      // No celular, a faixa do erro e o campo do convite não cabem juntos: sobe até o título e o foco vai para o campo.
      firstInvalid?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, [state]);

  const bind = (name: keyof typeof EMPTY) => ({
    id: name,
    name,
    required: true,
    readOnly,
    value: values[name],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setValues((current) => ({ ...current, [name]: e.target.value })),
  });

  if (state?.ok) return <AccountCreated />;

  return (
    <>
      <p className="text-meta text-muted-foreground">Passo 1 de 2 · Criar conta</p>
      <h2 className="mt-1 text-[1.1875rem] font-semibold tracking-[-0.01em]">Criar sua conta</h2>
      <p className="mt-1 text-sm text-muted-foreground">Preencha seus dados para ativar o convite.</p>
      <noscript>
        <p className="mt-4 rounded-md border bg-background px-3 py-2 text-sm">
          Ative o JavaScript neste navegador para usar o convite com segurança.
        </p>
      </noscript>

      {/* noValidate: as mensagens são as do servidor, todas de uma vez e ao lado de cada campo */}
      <form
        ref={formRef}
        action={action}
        noValidate
        className="mt-4 space-y-4"
        data-hydrated={hydrated ? 'true' : undefined}
      >
        {linkToken ? (
          <div className="flex flex-wrap items-center justify-between gap-x-3 rounded-md border bg-background px-3 text-sm">
            <p className="py-2">Convite recebido pelo link.</p>
            <Button
              type="button"
              variant="link"
              className="px-0"
              disabled={pending}
              onClick={() => setDiscarded(linkToken)}
            >
              Usar outro
            </Button>
          </div>
        ) : (
          <Field
            label="Código ou link do convite"
            htmlFor="token"
            hint="Cole o link completo que você recebeu ou só o código."
            error={repeatRefused ? formError : errors.token}
            quietError={repeatRefused}
          >
            {/* Nasce com foco quando abre no lugar da caixa do link: o botão apertado sumiu. */}
            {(aria) => (
              <Input
                {...bind('token')}
                {...aria}
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus={discarded !== ''}
              />
            )}
          </Field>
        )}
        <Field
          label="Seu nome"
          htmlFor="name"
          hint="Como você vai aparecer para a sua Família nos lançamentos."
          error={errors.name}
        >
          {(aria) => <Input {...bind('name')} {...aria} type="text" autoComplete="name" maxLength={80} />}
        </Field>
        <Field
          label="E-mail"
          htmlFor="email"
          hint="Você vai usar este e-mail para entrar no Finah."
          error={errors.email}
        >
          {(aria) => (
            <Input
              {...bind('email')}
              {...aria}
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
        </Field>
        <Field
          label="Senha"
          htmlFor="password"
          hint="Pelo menos 12 caracteres. Uma frase que só você lembre funciona bem; senhas muito comuns não são aceitas."
          error={errors.password}
        >
          {(aria) => <PasswordInput {...bind('password')} {...aria} autoComplete="new-password" />}
        </Field>
        <Field label="Repita a senha" htmlFor="passwordRepeat" error={errors.passwordRepeat}>
          {(aria) => <PasswordInput {...bind('passwordRepeat')} {...aria} autoComplete="new-password" />}
        </Field>

        <div className="space-y-2 rounded-md border bg-background px-3 py-2.5 text-meta leading-relaxed">
          <p>
            No próximo passo, você vai ligar a verificação em duas etapas com um aplicativo autenticador. A
            conta só entra no Finah depois disso.
          </p>
          <p>
            Você tem 72 horas, a partir de agora, para terminar. Se passar disso, o cadastro é apagado e você
            precisa de um convite novo.
          </p>
        </div>

        <FormError message={formError} />
        <Button type="submit" className="w-full" disabled={readOnly}>
          {pending ? 'Criando conta…' : 'Criar conta e continuar'}
        </Button>
      </form>

      <p className="mt-2 flex flex-wrap items-center justify-center gap-x-1 text-center text-sm text-muted-foreground">
        {refused ? 'Já começou o cadastro e parou no meio?' : 'Já tem conta?'}
        <Button asChild variant="link" className="min-w-11 px-0">
          <Link href="/login">{refused ? 'Entrar para continuar.' : 'Entrar'}</Link>
        </Button>
      </p>
    </>
  );
}

/** Fim provisório: no PR C a pessoa segue direto para `/verificacao` (EDU-105) e esta tela sai. */
function AccountCreated() {
  return (
    <div>
      {/* O botão apertado sumiu com o formulário: o foco vai para o título. */}
      <h2
        ref={(el) => el?.focus()}
        tabIndex={-1}
        className="text-[1.1875rem] font-semibold tracking-[-0.01em] outline-none"
      >
        Conta criada
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        O próximo passo é ligar a verificação em duas etapas.
      </p>
    </div>
  );
}
