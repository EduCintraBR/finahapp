import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Sem DOM no Vitest: um renderizador mínimo guarda o estado dos ganchos entre desenhos e roda os efeitos.
const hooks = vi.hoisted(() => {
  const slots: unknown[] = [];
  const effects: { deps?: unknown[]; run: () => void }[] = [];
  const pendingEffects: (() => void)[] = [];
  let index = 0;
  let actionResult: unknown = null;
  const changed = (a?: unknown[], b?: unknown[]) => !a || !b || a.some((v, i) => !Object.is(v, b[i]));
  return {
    reset() {
      slots.length = 0;
      effects.length = 0;
      actionResult = null;
    },
    answer(result: unknown) {
      actionResult = result;
    },
    render<P>(component: (props: P) => unknown, props: P) {
      index = 0;
      const out = component(props);
      pendingEffects.splice(0).forEach((run) => run());
      return out;
    },
    useState<T>(initial: T | (() => T)) {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? (initial as () => T)() : initial;
      return [slots[i] as T, (v: T) => (slots[i] = v)] as const;
    },
    useRef<T>(initial: T) {
      const i = index++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i] as { current: T };
    },
    useActionState() {
      index++;
      return [actionResult, () => {}, false] as const;
    },
    useEffect(run: () => void, deps?: unknown[]) {
      const i = index++;
      const previous = effects[i];
      if (!previous || changed(previous.deps, deps)) {
        effects[i] = { deps, run };
        pendingEffects.push(run);
      }
    },
  };
});

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: hooks.useState,
  useRef: hooks.useRef,
  useActionState: hooks.useActionState,
  useEffect: hooks.useEffect,
}));
vi.mock('./actions', () => ({ confirmVerificationAction: vi.fn() }));
// As telas puxam o Sair (servidor); aqui só importa qual tela e qual aviso.
vi.mock('./verification-screen', () => ({ VerificationScreen: () => null }));
vi.mock('./recovery-screen', () => ({ RecoveryScreen: () => null }));
vi.mock('../preparando/preparation-flow', () => ({ PreparationFlow: () => null }));
vi.mock('../preparando/preparation-client', async (original) => ({
  deadline: (await original<typeof import('../preparando/preparation-client')>()).deadline,
  isLimited: vi.fn(),
  requestPreparation: vi.fn(),
}));

const { VerificationFlow, shouldLeave } = await import('./verification-flow');
const { VerificationScreen } = await import('./verification-screen');
const { RecoveryScreen } = await import('./recovery-screen');

type Element = { type: unknown; props: { reason?: string } };
const replace = vi.fn();

describe('Aviso de vencido na abertura (Q1)', () => {
  beforeEach(() => {
    hooks.reset();
    replace.mockReset();
    vi.stubGlobal('window', { location: { replace } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['cadastro-vencido', 'etapa-expirada'] as const)(
    '%s: o aviso fica depois que o tíquete é apagado e a rota redesenha sem dados',
    async (situacao) => {
      const clearTicket = vi.fn().mockRejectedValue(new Error('falha fictícia'));
      const first = hooks.render(VerificationFlow, { data: { situacao }, clearTicket }) as Element;
      expect(first.type).toBe(VerificationScreen);
      expect(first.props.reason).toBe(situacao);

      const again = hooks.render(VerificationFlow, { data: null, clearTicket }) as Element;
      expect(again.type).toBe(VerificationScreen);
      expect(again.props.reason).toBe(situacao);

      hooks.render(VerificationFlow, { data: null, clearTicket });
      await Promise.resolve();
      expect(clearTicket).toHaveBeenCalledOnce();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it('sem tíquete e sem vencimento na abertura, segue para o preparo sem apagar nada', () => {
    const clearTicket = vi.fn();
    hooks.render(VerificationFlow, { data: null, clearTicket });
    expect(replace).toHaveBeenCalledExactlyOnceWith('/preparando');
    expect(clearTicket).not.toHaveBeenCalled();
  });

  it('shouldLeave: só sai sem dados, sem vencimento, sem envio e sem resposta final', () => {
    expect(shouldLeave(null, false, null, null)).toBe(true);
    expect(shouldLeave(null, false, null, 'cadastro-vencido')).toBe(false);
    expect(shouldLeave(null, false, null, 'etapa-expirada')).toBe(false);
    expect(shouldLeave(null, true, null, null)).toBe(false);
    expect(shouldLeave(null, false, { situacao: 'etapa-expirada' }, null)).toBe(false);
    expect(shouldLeave(null, false, { situacao: 'conexao' }, null)).toBe(true);
  });
});

describe('Tela 2 com o prazo do "Guardei" (EDU-202)', () => {
  beforeEach(() => hooks.reset());
  // Dados fictícios.
  const codes = Array.from({ length: 10 }, (_, i) => `abcd-efg${i}`);
  const ok = { situacao: 'ok', recoveryCodes: codes, conjunto: 'conjuntoFicticio_A-123' };
  const data = { situacao: 'ok', secret: 'X', prazo: '20/12/2026 às 15:10', qrDataUrl: '' } as never;

  it.each([
    ['25/12/2026 às 10:00', '25/12/2026 às 10:00'],
    [undefined, undefined],
    ['25/12/2026 10:00', undefined],
    [1766667600000, undefined],
  ])('prazo %j vai para a tela como %j', (prazo, shown) => {
    hooks.answer(prazo === undefined ? ok : { ...ok, prazo });
    const screen = hooks.render(VerificationFlow, { data }) as { type: unknown; props: { prazo?: string } };
    expect(screen.type).toBe(RecoveryScreen);
    expect(screen.props.prazo).toBe(shown);
  });
});
