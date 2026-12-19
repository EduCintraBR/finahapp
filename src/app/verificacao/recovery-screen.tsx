'use client';

import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { AuthFrame } from '@/components/auth/auth-frame';
import { CopyButton } from '@/components/auth/copy-button';
import { RecoveryCodesList } from '@/components/auth/recovery-codes-list';
import { SetupButton } from '@/components/auth/setup-controls';
import { FormError } from '@/components/forms/fields';

export function RecoveryScreen({
  codes,
  pending,
  onContinue,
}: {
  codes: string[];
  pending: boolean;
  onContinue: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const saved = useRef<HTMLInputElement>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  return (
    <AuthFrame label="Códigos de recuperação" privacyInNewTab>
      <div className="space-y-4">
        <div>
          <p className="flex items-center gap-1.5 text-meta font-medium text-income">
            <Check className="size-4 shrink-0" aria-hidden="true" />
            Verificação ativada
          </p>
          <h2
            ref={title}
            tabIndex={-1}
            className="mt-1 text-[1.1875rem] leading-tight font-semibold tracking-[-0.01em] outline-none"
          >
            Guarde os seus códigos de recuperação
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            Se você perder ou trocar de celular, um destes códigos entra no lugar do aplicativo autenticador.
            Cada código vale uma vez só.
          </p>
        </div>
        <p className="rounded-md border bg-background px-3 py-2.5 text-meta leading-relaxed">
          Eles aparecem só agora. Guarde em um lugar seguro, como num gerenciador de senhas ou anotados em
          papel.
        </p>
        <div className="space-y-2.5">
          <RecoveryCodesList codes={codes} />
          <CopyButton
            value={codes.join('\n')}
            label="Copiar códigos"
            copied="Códigos copiados"
            failed="Não deu para copiar sozinho. Selecione os códigos acima e copie."
          />
        </div>
        <p className="text-meta leading-relaxed text-muted-foreground">
          Se você fechar esta tela antes de guardar, ainda poderá gerar códigos novos depois em Ajustes,
          usando o aplicativo autenticador.
        </p>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input
            ref={saved}
            type="checkbox"
            className="size-5 shrink-0 accent-foreground"
            required
            disabled={pending}
            aria-invalid={missing || undefined}
            aria-describedby={missing ? 'saved-error' : undefined}
            onChange={() => setMissing(false)}
          />
          Guardei os meus códigos de recuperação
        </label>
        {missing && (
          <div id="saved-error">
            <FormError message="Marque que você guardou os códigos antes de continuar." />
          </div>
        )}
        <SetupButton
          pending={pending}
          busyLabel="Verificando…"
          onClick={() => {
            if (!saved.current?.checked) {
              setMissing(true);
              saved.current?.focus();
              return;
            }
            onContinue();
          }}
        >
          Continuar
        </SetupButton>
      </div>
    </AuthFrame>
  );
}
