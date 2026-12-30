'use client';

import { useEffect, useRef } from 'react';
import { Check } from 'lucide-react';
import { AuthFrame } from '@/components/auth/auth-frame';
import { SetupLink, SetupSignOut } from '@/components/auth/setup-controls';
import { FormError } from '@/components/forms/fields';
import { ActionButton } from './action-button';
import { type ActionStatus, REPLACED } from './messages';
import styles from './preparation-screen.module.css';

// A situação vem pronta. O relógio do aparelho não decide prazos nem libera tentativas.
type Preparation =
  | { situacao: 'preparando' | 'demorando' | 'limite-do-dia' | 'pronta' | 'cadastro-vencido' }
  | { situacao: 'aguarde'; minutos?: number }
  | { situacao: 'falhou'; onRetry: () => void; retry?: ActionStatus }
  | {
      situacao: 'codigos-pendentes';
      prazo?: string;
      onGenerate?: () => void;
      generate?: ActionStatus;
      // Os códigos que estavam na tela foram trocados em outra aba.
      replaced?: boolean;
    };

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
  'codigos-pendentes': 'Falta guardar os seus códigos de recuperação',
  'cadastro-vencido': 'Este cadastro venceu',
};

/** Prazo do "Guardei" (EDU-202): texto normal, sem contagem. Mesma forma da Tela 1. */
export function CodesDeadline({ prazo, className = '' }: { prazo: string; className?: string }) {
  return (
    <p className={`${className} text-sm leading-relaxed`.trim()}>
      Guarde os códigos até {prazo}. Depois desse prazo, você precisará de um convite novo.
    </p>
  );
}

export function PreparationScreen({
  state,
  offline,
  focusTitle,
}: {
  state: Preparation | null;
  offline?: boolean;
  // A tela de códigos saiu por um clique e levou o foco junto: o título recebe o foco.
  focusTitle?: boolean;
}) {
  const title = state && state.situacao !== 'pronta' ? titles[state.situacao] : null;
  const waiting = state?.situacao === 'preparando' || state?.situacao === 'demorando';
  const pendingCodes = state?.situacao === 'codigos-pendentes';
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!focusTitle) return;
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [focusTitle]);

  return (
    <AuthFrame label="Finah">
      <div className="space-y-4">
        <div role="status" aria-live="polite" aria-atomic="true">
          {pendingCodes && (
            <p className="mb-1 flex items-center gap-1.5 text-meta font-medium text-income">
              <Check className="size-4 shrink-0" aria-hidden="true" />
              Verificação ativada
            </p>
          )}
          {title && (
            <h2
              ref={heading}
              tabIndex={-1}
              className="text-[1.1875rem] leading-tight font-semibold tracking-[-0.01em] outline-none"
            >
              {title}
            </h2>
          )}
          {pendingCodes && (
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              Os códigos criados antes não aparecem de novo. Para continuar, gere códigos novos.
            </p>
          )}
          {pendingCodes && state.prazo && <CodesDeadline prazo={state.prazo} className="mt-2" />}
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
            <FormError message="Não deu para preparar sua Família agora." />
            <p className="text-sm leading-relaxed text-muted-foreground">
              Sua conta e a verificação em duas etapas estão salvas. Você não precisa de um convite novo.
            </p>
            <ActionButton action="tentar" status={state.retry} busyLabel="Tentando…" onClick={state.onRetry}>
              Tentar de novo
            </ActionButton>
          </>
        )}
        {state?.situacao === 'codigos-pendentes' && (
          <>
            <p className="rounded-md border bg-background px-3 py-2.5 text-meta leading-relaxed">
              Os códigos antigos deixam de valer. Se você guardou algum, pode apagar.
            </p>
            {state.replaced && <FormError message={REPLACED} />}
            <ActionButton
              action="novos-codigos"
              status={state.generate}
              busyLabel="Gerando…"
              onClick={state.onGenerate}
            >
              Gerar novos códigos
            </ActionButton>
          </>
        )}
        {(state?.situacao === 'aguarde' || state?.situacao === 'limite-do-dia') && (
          <>
            <FormError
              message={
                state.situacao === 'aguarde'
                  ? waitMessage(state.minutos)
                  : 'Você atingiu o limite de 3 tentativas por hoje. Tente de novo amanhã.'
              }
            />
            <p className="text-sm leading-relaxed text-muted-foreground">
              Sua conta e a verificação em duas etapas continuam salvas. Você não precisa de um convite novo.
            </p>
          </>
        )}
        {state?.situacao === 'cadastro-vencido' && (
          <>
            <p role="alert" className="rounded-md border bg-background px-3 py-2.5 text-sm leading-relaxed">
              O prazo para guardar os códigos de recuperação acabou. Peça um convite novo a quem enviou o
              link.
            </p>
            <SetupLink href="/convite">Já tenho um convite novo</SetupLink>
          </>
        )}
        {offline && (
          <p role="status" className="text-meta text-muted-foreground">
            Sem conexão no momento. Tentando reconectar…
          </p>
        )}
        {(title || offline) && <SetupSignOut>Sair</SetupSignOut>}
      </div>
    </AuthFrame>
  );
}
