'use client';

import { type ReactNode, useEffect, useId, useRef } from 'react';
import { SetupButton } from '@/components/auth/setup-controls';
import { FormError } from '@/components/forms/fields';
import { type ActionStatus, type Clickable, RELEASED, actionMessage, isActionError } from './messages';

/** Botão de uma ação do cadastro com a faixa de erro acima e o aviso de fim da espera do 429. */
export function ActionButton({
  action,
  status,
  busyLabel,
  onClick,
  children,
}: {
  action: Clickable;
  status?: ActionStatus;
  busyLabel: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const waiting = typeof status === 'object';

  // O botão ficou desabilitado no envio e perdeu o foco. Devolva o foco a ele.
  useEffect(() => {
    if (status === 'failed') button.current?.focus();
  }, [status]);

  return (
    <>
      {isActionError(status) && (
        <div id={id}>
          <FormError message={actionMessage(action, status)} />
        </div>
      )}
      <SetupButton
        ref={button}
        pending={status === 'pending'}
        disabled={!onClick}
        waiting={waiting}
        describedBy={waiting ? id : undefined}
        busyLabel={busyLabel}
        onClick={onClick}
      >
        {children}
      </SetupButton>
      <p role="status" className="sr-only">
        {status === 'released' ? RELEASED : ''}
      </p>
    </>
  );
}
