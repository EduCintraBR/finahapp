'use client';

import { startTransition, useActionState, useEffect, useState } from 'react';
import { AuthFrame } from '@/components/auth/auth-frame';
import { requestPreparation } from '../preparando/preparation-client';
import { confirmVerificationAction, type VerificationState } from './actions';
import type { loadVerification } from './data';
import { RecoveryScreen } from './recovery-screen';
import { VerificationScreen } from './verification-screen';

type Result = VerificationState | { situacao: 'conexao' } | null;

async function confirm(_previous: Result, code: string): Promise<Result> {
  const form = new FormData();
  form.set('code', code);
  try {
    const response = await confirmVerificationAction(null, form);
    switch (response.situacao) {
      case 'ok':
      case 'cadastro-vencido':
      case 'etapa-expirada':
      case 'codigo-invalido':
      case 'muitas-tentativas':
        return response;
    }
  } catch {
    // Não exponha detalhes do servidor ou da conexão.
  }
  return { situacao: 'conexao' };
}

export function VerificationFlow({
  data,
  retomada,
}: {
  data: Awaited<ReturnType<typeof loadVerification>>;
  retomada?: 'mesma' | 'nova';
}) {
  const [result, submit, pending] = useActionState(confirm, null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (
      !data &&
      !pending &&
      result?.situacao !== 'ok' &&
      result?.situacao !== 'etapa-expirada' &&
      result?.situacao !== 'cadastro-vencido'
    )
      window.location.replace('/preparando');
  }, [data, pending, result]);

  async function proceed() {
    if (leaving) return;
    setLeaving(true);
    const answer = await requestPreparation('entrar');
    if (answer === 'unauthorized') window.location.replace('/login');
    else if (typeof answer === 'object' && answer.situacao === 'pronta') window.location.replace('/');
    else window.location.replace('/preparando');
  }

  if (result?.situacao === 'ok') {
    return <RecoveryScreen codes={result.recoveryCodes} pending={leaving} onContinue={proceed} />;
  }
  if (result?.situacao === 'cadastro-vencido' || result?.situacao === 'etapa-expirada')
    return <VerificationScreen reason={result.situacao} />;
  if (!data) return <AuthFrame label="Finah">{null}</AuthFrame>;
  if (data.situacao !== 'ok') return <VerificationScreen reason={data.situacao} />;

  return (
    <VerificationScreen
      prazo={data.prazo}
      qr={data.qrDataUrl}
      chave={data.secret}
      retomada={retomada}
      pending={pending}
      error={result?.situacao}
      onConfirm={(code) => startTransition(() => submit(code))}
    />
  );
}
