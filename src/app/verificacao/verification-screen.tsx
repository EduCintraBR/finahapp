'use client';

import { useEffect, useRef, useState } from 'react';
import { AuthFrame } from '@/components/auth/auth-frame';
import { AuthenticatorKeyBlocks, AuthenticatorQr } from '@/components/auth/authenticator-key';
import { CopyButton } from '@/components/auth/copy-button';
import { SetupButton, SetupLink, SetupSignOut } from '@/components/auth/setup-controls';
import { Field, FormError } from '@/components/forms/fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useHydrated } from '@/lib/use-hydrated';

const errors = {
  'codigo-invalido':
    'Código inválido. Confira o aplicativo autenticador e tente de novo. Se continuar dando erro, veja se o horário do celular está no automático.',
  'muitas-tentativas': 'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
  conexao: 'Não foi possível confirmar agora. Confira a internet e tente de novo.',
};

type Enrollment = {
  prazo: string;
  qr: string;
  chave: string;
  retomada?: 'mesma' | 'nova';
  error?: keyof typeof errors;
  pending: boolean;
  onConfirm: (code: string) => void;
};

type Notice = { reason: 'cadastro-vencido' | 'etapa-expirada' | 'muitas-tentativas' };

export function VerificationScreen(props: Enrollment | Notice) {
  const resume = 'retomada' in props && props.retomada;
  return (
    <AuthFrame label="Verificação em duas etapas" privacyInNewTab>
      {resume && (
        <div className="mb-4 space-y-1 rounded-md border bg-background px-3 py-2.5 text-meta leading-relaxed">
          <p className="font-medium">
            Falta só ligar a verificação em duas etapas para concluir o seu cadastro.
          </p>
          {resume === 'nova' && (
            <p className="text-muted-foreground">
              Se você já tinha adicionado o Finah no aplicativo autenticador antes, apague a entrada antiga e
              use o código novo abaixo.
            </p>
          )}
        </div>
      )}
      <p className="text-meta text-muted-foreground">Passo 2 de 2 · Verificação em duas etapas</p>
      <h2 className="mt-1 text-[1.1875rem] leading-tight font-semibold tracking-[-0.01em]">
        Ligue a verificação em duas etapas
      </h2>
      {'reason' in props ? <VerificationNotice reason={props.reason} /> : <EnrollmentForm {...props} />}
    </AuthFrame>
  );
}

function VerificationNotice({ reason }: Notice) {
  if (reason === 'muitas-tentativas') {
    return (
      <div className="mt-4 space-y-4">
        <FormError message={errors[reason]} />
        <SetupSignOut>Sair e continuar depois</SetupSignOut>
      </div>
    );
  }
  const deleted = reason === 'cadastro-vencido';
  return (
    <div className="mt-4 space-y-4">
      <p role="alert" className="rounded-md border bg-background px-3 py-2.5 text-sm leading-relaxed">
        {deleted
          ? 'Este cadastro venceu e foi apagado. Peça um convite novo a quem enviou o link.'
          : 'Esta etapa venceu por tempo. Entre com o seu e-mail e senha para continuar daqui.'}
      </p>
      {deleted ? (
        <SetupLink href="/convite">Já tenho um convite novo</SetupLink>
      ) : (
        <Button asChild className="h-auto min-h-11 w-full py-2 whitespace-normal">
          <a href="/login">Ir para entrar</a>
        </Button>
      )}
    </div>
  );
}

function EnrollmentForm({ prazo, qr, chave, error, pending, onConfirm }: Enrollment) {
  const hydrated = useHydrated();
  const input = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!pending && error === 'codigo-invalido' && input.current) {
      input.current.value = '';
      input.current.focus();
    }
  }, [pending, error]);

  return (
    <>
      <p className="mt-1 text-sm text-muted-foreground">
        Além da senha, o Finah pede um código de um aplicativo autenticador. Sem isso, a conta não abre.
      </p>
      <p className="mt-2 text-sm leading-relaxed">
        Termine até {prazo}. Depois disso o cadastro é apagado e você precisa de um convite novo.
      </p>
      <div className="mt-4 space-y-3">
        <p className="text-sm leading-relaxed">
          1. Abra um aplicativo autenticador (como Google Authenticator, Microsoft Authenticator, 1Password ou
          o app Senhas do iPhone) e leia o QR code:
        </p>
        <div className="mx-auto w-fit rounded-md border">
          <AuthenticatorQr src={qr} alt="QR code para o aplicativo autenticador" />
        </div>
        <div className="space-y-2">
          <p className="text-meta leading-relaxed text-muted-foreground">
            Está no mesmo celular ou sem câmera? Copie a chave e cole no aplicativo autenticador:
          </p>
          <AuthenticatorKeyBlocks secret={chave} />
          <CopyButton
            value={chave}
            label="Copiar chave"
            copied="Chave copiada"
            failed="Não deu para copiar sozinho. Selecione a chave acima e copie."
          />
        </div>
      </div>
      <form
        className="mt-4 space-y-3 border-t pt-4"
        data-hydrated={hydrated ? 'true' : undefined}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!hydrated || pending || !input.current) return;
          const code = input.current.value.replace(/\s/g, '');
          if (!/^\d{6}$/.test(code)) {
            setInvalid(true);
            input.current.focus();
            return;
          }
          setInvalid(false);
          onConfirm(code);
        }}
      >
        <p className="text-sm leading-relaxed">
          2. Digite o código de 6 dígitos que apareceu no aplicativo autenticador:
        </p>
        <Field
          htmlFor="code"
          label="Código de 6 dígitos"
          error={invalid ? 'Digite os 6 dígitos do aplicativo autenticador.' : undefined}
        >
          {(aria) => (
            <Input
              {...aria}
              ref={input}
              id="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={10}
              readOnly={pending || !hydrated}
              className="h-auto min-h-11 tabular-nums pointer-fine:text-base"
              onChange={() => setInvalid(false)}
            />
          )}
        </Field>
        <FormError message={!invalid && !pending && error ? errors[error] : null} />
        <SetupButton disabled={!hydrated} pending={pending} busyLabel="Confirmando…">
          Confirmar código
        </SetupButton>
      </form>
      <div className="mt-3 space-y-1">
        <SetupSignOut>Sair e continuar depois</SetupSignOut>
        <p className="text-center text-meta leading-relaxed text-muted-foreground">
          Seu e-mail e sua senha já estão salvos. Quando entrar de novo, você volta para esta tela. O prazo
          continua valendo até {prazo}.
        </p>
      </div>
    </>
  );
}
