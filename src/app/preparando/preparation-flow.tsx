'use client';

import { useEffect, useRef, useState } from 'react';
import { type Preparation, pollDelay, requestPreparation } from './preparation-client';
import { PreparationScreen } from './preparation-screen';

export function PreparationFlow() {
  const [state, setState] = useState<Preparation | null>(null);
  const [offline, setOffline] = useState(false);
  const [retry, setRetry] = useState<'pending' | 'failed'>();
  const onRetry = useRef<() => void>(undefined);

  useEffect(() => {
    let stopped = false;
    let busy = false;
    let retryQueued = false;
    let current: Preparation | null = null;
    let timer: number;

    // Uma consulta por vez, inclusive quando a aba volta durante a troca por sessão.
    async function check(attempt = false) {
      if (stopped) return;
      if (busy) {
        // Um clique durante a leitura automática não pode sumir nem disparar dois pedidos.
        if (attempt) {
          retryQueued = true;
          setRetry('pending');
        }
        return;
      }
      busy = true;
      clearTimeout(timer);
      if (attempt) setRetry('pending');
      let result = await requestPreparation(attempt ? 'tentar' : undefined);
      if (stopped) return;
      const ready = typeof result === 'object' && result.situacao === 'pronta';
      if (ready) result = await requestPreparation('entrar');
      if (stopped) return;
      if (result === 'unauthorized' || (typeof result === 'object' && result.situacao === 'pronta')) {
        stopped = true;
        window.location.replace(result === 'unauthorized' ? '/login' : '/');
        return;
      }

      const sendFailed = attempt && !ready && result === 'offline';
      setOffline(result === 'offline' && !sendFailed);
      if (attempt) setRetry(sendFailed ? 'failed' : undefined);
      if (typeof result === 'object') {
        current = result;
        setState(result);
        if (result.situacao !== 'falhou') setRetry(undefined);
      }
      busy = false;
      if (retryQueued) {
        retryQueued = false;
        if (!attempt && !ready && current?.situacao === 'falhou') return void check(true);
        setRetry(undefined);
      }
      timer = window.setTimeout(check, pollDelay(current));
    }

    function resume() {
      if (document.visibilityState === 'visible') void check();
    }
    onRetry.current = () => void check(true);
    document.addEventListener('visibilitychange', resume);
    timer = window.setTimeout(check, 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);

  return (
    <PreparationScreen
      offline={offline}
      state={state?.situacao === 'falhou' ? { ...state, retry, onRetry: () => onRetry.current?.() } : state}
    />
  );
}
