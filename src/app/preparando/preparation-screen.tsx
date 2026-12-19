'use client';

import { AuthFrame } from '@/components/auth/auth-frame';
import { SetupButton, SetupLink } from '@/components/auth/setup-controls';
import { FormError } from '@/components/forms/fields';
import styles from './preparation-screen.module.css';

// A situação vem pronta. O relógio do aparelho não decide prazos nem libera tentativas.
type Preparation =
  | { situacao: 'preparando' | 'demorando' | 'limite-do-dia' | 'pronta' }
  | { situacao: 'aguarde'; minutos?: number }
  | { situacao: 'falhou'; onRetry: () => void; retry?: 'pending' | 'failed' };

function waitMessage(minutes?: number) {
  if (minutes === undefined) return 'Aguarde 10 minutos para tentar de novo.';
  return `Você já tentou há pouco. Aguarde cerca de ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'} para tentar de novo.`;
}

const titles = {
  preparando: 'Preparando sua Família',
  demorando: 'Está demorando mais que o normal',
  falhou: 'Sua Família ainda não ficou pronta',
  aguarde: 'Aguarde para tentar de novo',
  'limite-do-dia': 'Limite de tentativas de hoje atingido',
};

export function PreparationScreen({ state, offline }: { state: Preparation | null; offline?: boolean }) {
  const title = state && state.situacao !== 'pronta' ? titles[state.situacao] : null;
  const waiting = state?.situacao === 'preparando' || state?.situacao === 'demorando';

  return (
    <AuthFrame label="Finah">
      <div className="space-y-4">
        <div role="status" aria-live="polite" aria-atomic="true">
          {title && (
            <h2 className="text-[1.1875rem] leading-tight font-semibold tracking-[-0.01em]">{title}</h2>
          )}
          {waiting && (
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {state.situacao === 'preparando'
                ? 'Estamos criando a conta e as categorias padrão. A tela avança sozinha.'
                : 'Seguimos preparando sua Família. Você pode continuar nesta tela ou fechar o Finah e entrar de novo daqui a pouco. Não precisa fazer o cadastro outra vez.'}
            </p>
          )}
        </div>
        {waiting && (
          <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-sm bg-muted">
            <div className={`${styles.segment} h-full w-2/5 rounded-sm bg-foreground/75`} />
          </div>
        )}
        {state?.situacao === 'falhou' && (
          <>
            <FormError message="Não deu para preparar sua Família agora. O responsável já foi avisado." />
            <p className="text-sm leading-relaxed text-muted-foreground">
              Sua conta e a verificação em duas etapas estão salvas. Você não precisa de um convite novo.
            </p>
            {state.retry === 'failed' && (
              <FormError message="Não foi possível enviar o pedido agora. Confira a internet e tente de novo." />
            )}
            <SetupButton pending={state.retry === 'pending'} busyLabel="Tentando…" onClick={state.onRetry}>
              Tentar de novo
            </SetupButton>
          </>
        )}
        {(state?.situacao === 'aguarde' || state?.situacao === 'limite-do-dia') && (
          <>
            <FormError
              message={
                state.situacao === 'aguarde'
                  ? waitMessage(state.minutos)
                  : 'Você atingiu o limite de 3 tentativas por hoje. O responsável já foi avisado. Aguarde o retorno ou tente de novo amanhã.'
              }
            />
            <p className="text-sm leading-relaxed text-muted-foreground">
              {state.situacao === 'aguarde' && 'O responsável já foi avisado. '}
              Sua conta e a verificação em duas etapas continuam salvas. Você não precisa de um convite novo.
            </p>
          </>
        )}
        {offline && (
          <p role="status" className="text-meta text-muted-foreground">
            Sem conexão no momento. Tentando reconectar…
          </p>
        )}
        {(title || offline) && <SetupLink href="/sair">Sair</SetupLink>}
      </div>
    </AuthFrame>
  );
}
