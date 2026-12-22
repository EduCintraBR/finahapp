'use client';

import { useEffect, useRef, useState } from 'react';
import { RecoveryScreen } from '../verificacao/recovery-screen';
import type { ActionStatus, Clickable } from './messages';
import { isLimited, type Preparation, pollDelay, requestPreparation } from './preparation-client';
import { PreparationScreen } from './preparation-screen';

type Status = { action: Clickable; status: ActionStatus };

export function PreparationFlow({ replaced: replacedOnOpen = false }: { replaced?: boolean } = {}) {
  const [state, setState] = useState<Preparation | null>(null);
  const [offline, setOffline] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [status, setStatus] = useState<Status>();
  const [focusTitle, setFocusTitle] = useState(false);
  // Os códigos mostrados foram trocados em outra aba: aviso acima de "Gerar novos códigos".
  const [replaced, setReplaced] = useState(replacedOnOpen);
  const openedReplaced = useRef(replacedOnOpen);
  const run = useRef<(action: Clickable) => void>(undefined);

  useEffect(() => {
    let stopped = false;
    let busy = false;
    let queued: Clickable | undefined;
    let current: Preparation | null = null;
    let showingCodes = false;
    // Marca do conjunto que está na tela. Vai no "Guardei".
    let shownSet: string | undefined;
    // Chegou da Tela 2 com os códigos trocados: o título da C1 recebe o foco quando aparecer.
    let focusNext = openedReplaced.current;
    let timer: number;

    // Cada clique só vale no estado em que o botão aparece.
    function allowed(action: Clickable) {
      if (action === 'guardei') return showingCodes;
      if (action === 'novos-codigos') return !showingCodes && current?.situacao === 'codigos-pendentes';
      return current?.situacao === 'falhou';
    }

    // Depois de um 429, o botão volta só quando acaba a espera pedida pelo servidor.
    function limit(action: Clickable, seconds: number) {
      const limited = { limitado: seconds };
      setStatus({ action, status: limited });
      window.setTimeout(
        () => setStatus((s) => (s?.status === limited ? { action, status: 'released' } : s)),
        seconds * 1000,
      );
    }

    // Uma consulta por vez, inclusive quando a aba volta durante a troca por sessão.
    async function check(action?: Clickable) {
      if (stopped) return;
      // Aba escondida ou códigos na tela: nada de consulta automática. A volta da aba consulta de novo.
      if (!action && (showingCodes || document.visibilityState === 'hidden')) return;
      // Cadastro vencido não volta: a tela fica parada no aviso (a conta vai ser limpa).
      if (!action && current?.situacao === 'cadastro-vencido') return;
      if (busy) {
        // Um clique durante a leitura automática não pode sumir nem disparar dois pedidos.
        if (action) {
          queued = action;
          setStatus({ action, status: 'pending' });
        }
        return;
      }
      busy = true;
      clearTimeout(timer);
      if (action) {
        setStatus({ action, status: 'pending' });
        setFocusTitle(false);
        setReplaced(false);
        focusNext = false;
      }
      let result = await requestPreparation(action, action === 'guardei' ? shownSet : undefined);
      if (stopped) return;
      const ready = typeof result === 'object' && !isLimited(result) && result.situacao === 'pronta';
      if (ready) result = await requestPreparation('entrar');
      if (stopped) return;
      if (
        result === 'unauthorized' ||
        (!isLimited(result) && typeof result === 'object' && result.situacao === 'pronta')
      ) {
        stopped = true;
        window.location.replace(result === 'unauthorized' ? '/login' : '/');
        return;
      }

      let delay: number;
      if (isLimited(result)) {
        // Na consulta automática, o 429 fica em silêncio: só espera e consulta de novo.
        delay = result.limitado * 1000;
        setOffline(false);
        if (action) limit(action, result.limitado);
      } else {
        const answer = typeof result === 'object' ? result : undefined;
        // "Gerar novos códigos" sem os códigos na resposta não serve: nada mudou para a pessoa.
        const noCodes =
          action === 'novos-codigos' && answer?.situacao === 'codigos-pendentes' && !answer.codigos;
        const sendFailed = !!action && !ready && (!answer || noCodes);
        setOffline(result === 'offline' && !sendFailed);
        if (action) setStatus(sendFailed ? { action, status: 'failed' } : undefined);
        if (answer && !noCodes) {
          const { codigos, ...rest } = answer;
          if (codigos && rest.situacao === 'codigos-pendentes') {
            showingCodes = true;
            shownSet = rest.conjunto;
            setCodes(codigos);
          } else if (action === 'guardei') {
            // Os códigos só existem na memória desta tela: some com eles ao confirmar.
            // Ainda pendente = outra aba gerou códigos novos e o "Guardei" não gravou nada.
            showingCodes = false;
            shownSet = undefined;
            setCodes(null);
            setReplaced(rest.situacao === 'codigos-pendentes');
            setFocusTitle(true);
          } else if (focusNext) {
            focusNext = false;
            setFocusTitle(true);
          }
          current = rest;
          setState(rest);
        }
        delay = pollDelay(current);
      }
      busy = false;
      if (queued) {
        const next = queued;
        queued = undefined;
        if (!action && !ready && allowed(next)) return void check(next);
        setStatus(undefined);
      }
      if (!showingCodes) timer = window.setTimeout(check, delay);
    }

    function resume() {
      if (document.visibilityState === 'visible') void check();
    }
    run.current = (action) => void check(action);
    document.addEventListener('visibilitychange', resume);
    timer = window.setTimeout(check, 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);

  const statusOf = (action: Clickable) => (status?.action === action ? status.status : undefined);

  if (codes)
    return (
      <RecoveryScreen
        codes={codes}
        fresh
        // Depois de "Gerar novos códigos", o prazo recomeça: vale o da resposta que trouxe estes códigos.
        prazo={state?.situacao === 'codigos-pendentes' ? state.prazo : undefined}
        status={statusOf('guardei')}
        onContinue={() => run.current?.('guardei')}
      />
    );

  return (
    <PreparationScreen
      offline={offline}
      focusTitle={focusTitle}
      state={
        state?.situacao === 'falhou'
          ? { ...state, retry: statusOf('tentar'), onRetry: () => run.current?.('tentar') }
          : state?.situacao === 'codigos-pendentes'
            ? {
                ...state,
                generate: statusOf('novos-codigos'),
                replaced,
                onGenerate: () => run.current?.('novos-codigos'),
              }
            : state
      }
    />
  );
}
