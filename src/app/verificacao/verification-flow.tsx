'use client';

import { startTransition, useActionState, useEffect, useRef, useState } from 'react';
import { AuthFrame } from '@/components/auth/auth-frame';
import type { ActionStatus } from '../preparando/messages';
import { PreparationFlow } from '../preparando/preparation-flow';
import { deadline, isLimited, requestPreparation } from '../preparando/preparation-client';
import { confirmVerificationAction, type VerificationState } from './actions';
import type { loadVerification } from './data';
import { RecoveryScreen } from './recovery-screen';
import { VerificationScreen } from './verification-screen';

type Result = VerificationState | { situacao: 'conexao' } | null;
type Data = Awaited<ReturnType<typeof loadVerification>>;
type Expired = 'cadastro-vencido' | 'etapa-expirada';

/**
 * Sem tíquete (`data` nulo), a página segue para o preparo, que decide entre Família e login.
 * Exceções: confirmação em andamento ou já respondida, e vencimento mostrado na abertura. Apagar o tíquete
 * vencido redesenha a rota sem ele, e o aviso tem de ficar na tela.
 */
export function shouldLeave(data: Data, pending: boolean, result: Result, expired: Expired | null) {
  return (
    !data &&
    !expired &&
    !pending &&
    result?.situacao !== 'ok' &&
    result?.situacao !== 'etapa-expirada' &&
    result?.situacao !== 'cadastro-vencido'
  );
}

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
  clearTicket,
}: {
  data: Data;
  retomada?: 'mesma' | 'nova';
  // Apaga o tíquete vencido ao abrir. O aviso já desenhado fica na tela e nada é redirecionado.
  clearTicket?: () => Promise<void>;
}) {
  const [result, submit, pending] = useActionState(confirm, null);
  const [status, setStatus] = useState<ActionStatus>();
  const [replaced, setReplaced] = useState(false);
  const cleared = useRef(false);
  // O vencimento visto na abertura fica congelado: o redesenho sem tíquete não pode apagar o aviso.
  const [expired] = useState<Expired | null>(
    data?.situacao === 'cadastro-vencido' || data?.situacao === 'etapa-expirada' ? data.situacao : null,
  );

  useEffect(() => {
    if (!expired || !clearTicket || cleared.current) return;
    cleared.current = true;
    clearTicket().catch(() => {
      // Sem detalhes: a próxima abertura ainda mostra o mesmo aviso.
    });
  }, [expired, clearTicket]);

  useEffect(() => {
    if (shouldLeave(data, pending, result, expired)) window.location.replace('/preparando');
  }, [data, pending, result, expired]);

  // O servidor só cria a Família depois de gravar o "Guardei".
  // Se o pedido não chegar, os códigos ficam na tela: no preparo, eles teriam de ser trocados.
  async function proceed(conjunto: string) {
    if (status === 'pending' || typeof status === 'object') return;
    setStatus('pending');
    const saved = await requestPreparation('guardei', conjunto);
    if (saved === 'unauthorized') return window.location.replace('/login');
    if (isLimited(saved)) {
      // O botão volta só quando acaba a espera pedida pelo servidor.
      const limited = { limitado: saved.limitado };
      setStatus(limited);
      window.setTimeout(() => setStatus((s) => (s === limited ? 'released' : s)), saved.limitado * 1000);
      return;
    }
    if (typeof saved !== 'object') return setStatus('failed');
    // Outra aba gerou códigos novos: nada gravado. Tire estes da tela e ofereça gerar de novo.
    if (saved.situacao === 'codigos-pendentes') return setReplaced(true);
    const answer = saved.situacao === 'pronta' ? await requestPreparation('entrar') : saved;
    if (answer === 'unauthorized') window.location.replace('/login');
    else if (typeof answer === 'object' && 'situacao' in answer && answer.situacao === 'pronta')
      window.location.replace('/');
    else window.location.replace('/preparando');
  }

  if (replaced) return <PreparationFlow replaced />;
  if (result?.situacao === 'ok') {
    const { conjunto } = result;
    return (
      <RecoveryScreen
        codes={result.recoveryCodes}
        // Prazo pronto do servidor (EDU-202); fora do formato, a frase some e os códigos ficam.
        prazo={deadline(result.prazo)}
        status={status}
        onContinue={() => proceed(conjunto)}
      />
    );
  }
  if (result?.situacao === 'cadastro-vencido' || result?.situacao === 'etapa-expirada')
    return <VerificationScreen reason={result.situacao} />;
  if (expired && !result) return <VerificationScreen reason={expired} />;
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
