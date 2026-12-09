import { describe, expect, it } from 'vitest';
import { shortcutFor } from './keyboard-shortcuts';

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
