import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusSearchWhenReady, leftSearchRoute, shortcutFor } from './keyboard-shortcuts';

const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
  shortcutFor({
    key: k,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    target: null,
    ...extra,
  });

describe('atalhos do teclado (DESIGN.md §10)', () => {
  it('N, /, [, ] e V (pelo caractere: vale no ABNT2)', () => {
    expect(key('n')).toBe('new-entry');
    expect(key('N')).toBe('new-entry');
    expect(key('/')).toBe('search');
    expect(key('[')).toBe('month-prev');
    expect(key(']')).toBe('month-next');
    expect(key('v')).toBe('hide-values');
    expect(key('V')).toBe('hide-values');
    expect(key('x')).toBeNull();
    expect(key('Escape')).toBeNull(); // o Esc é do Radix
  });

  it('ignora com Ctrl, Alt (AltGr) ou Meta', () => {
    expect(key('n', { ctrlKey: true })).toBeNull();
    expect(key('[', { altKey: true })).toBeNull();
    expect(key('[', { ctrlKey: true, altKey: true })).toBeNull();
    expect(key('/', { metaKey: true })).toBeNull();
    expect(key('v', { ctrlKey: true })).toBeNull(); // colar
    expect(key('v', { metaKey: true })).toBeNull();
  });

  it('ignora durante a composição de acento e tecla repetida', () => {
    expect(key('n', { isComposing: true })).toBeNull();
    expect(key('n', { keyCode: 229 })).toBeNull();
    expect(key(']', { repeat: true })).toBeNull();
    expect(key('v', { repeat: true })).toBeNull();
  });
});

describe('"/" foca a busca quando ela aceita o foco (EDU-215)', () => {
  // campo falso: o foco só pega quando ele está visível, como no navegador
  const page = { activeElement: null as unknown, inputs: [] as unknown[] };
  const field = (visible: () => boolean) => {
    const input = {
      focus: vi.fn(() => {
        if (visible()) page.activeElement = input;
      }),
      select: vi.fn(),
    };
    return input;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    page.activeElement = null;
    page.inputs = [];
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('document', {
      querySelector: () => page.inputs[0] ?? null,
      querySelectorAll: () => page.inputs,
      get activeElement() {
        return page.activeElement;
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('tenta de novo enquanto o campo está escondido e foca quando ele aparece', () => {
    let visible = false;
    const input = field(() => visible);
    page.inputs = [input];
    focusSearchWhenReady();
    expect(page.activeElement).toBeNull();
    vi.advanceTimersByTime(200);
    visible = true;
    vi.advanceTimersByTime(100);
    expect(page.activeElement).toBe(input);
    expect(input.focus).toHaveBeenCalledTimes(4);
    expect(input.select).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(input.focus).toHaveBeenCalledTimes(4); // parou ao pegar o foco
  });

  it('espera o campo existir', () => {
    const input = field(() => true);
    focusSearchWhenReady();
    vi.advanceTimersByTime(300);
    page.inputs = [input];
    vi.advanceTimersByTime(100);
    expect(page.activeElement).toBe(input);
    expect(input.select).toHaveBeenCalledTimes(1);
  });

  it('com um campo escondido e outro visível, foca o visível', () => {
    const hidden = field(() => false);
    const shown = field(() => true);
    page.inputs = [hidden, shown];
    focusSearchWhenReady();
    expect(page.activeElement).toBe(shown);
    expect(shown.select).toHaveBeenCalledTimes(1);
    expect(hidden.select).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('para de tentar quando a pessoa já está em outro campo', () => {
    // campo falso de outra parte da tela, reconhecido como editável
    class FakeElement {
      tagName = 'INPUT';
      isContentEditable = false;
      closest() {
        return null;
      }
    }
    vi.stubGlobal('HTMLElement', FakeElement);
    let visible = false;
    const input = field(() => visible);
    page.inputs = [input];
    focusSearchWhenReady();
    vi.advanceTimersByTime(200);
    const other = new FakeElement();
    page.activeElement = other;
    visible = true;
    vi.advanceTimersByTime(10_000);
    expect(page.activeElement).toBe(other);
    expect(input.focus).toHaveBeenCalledTimes(3);
    expect(input.select).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('um novo "/" troca o laço anterior, sem criar outro', () => {
    const input = field(() => false);
    page.inputs = [input];
    focusSearchWhenReady();
    vi.advanceTimersByTime(200);
    focusSearchWhenReady();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(input.focus).toHaveBeenCalledTimes(3 + 51);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('para quando a pessoa sai de Lançamentos', () => {
    let visible = false;
    const input = field(() => visible);
    page.inputs = [input];
    focusSearchWhenReady();
    vi.advanceTimersByTime(200);
    leftSearchRoute('/lancamentos');
    expect(vi.getTimerCount()).toBe(1);
    leftSearchRoute('/cartoes');
    expect(vi.getTimerCount()).toBe(0);
    visible = true;
    vi.advanceTimersByTime(10_000);
    expect(input.focus).toHaveBeenCalledTimes(3);
    expect(page.activeElement).toBeNull();
  });

  it('desiste depois das mesmas 50 tentativas de 100 ms', () => {
    const input = field(() => false);
    page.inputs = [input];
    focusSearchWhenReady();
    vi.advanceTimersByTime(60_000);
    expect(input.focus).toHaveBeenCalledTimes(51);
    expect(input.select).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
