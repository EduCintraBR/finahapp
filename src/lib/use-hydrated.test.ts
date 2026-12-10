import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useHydrated } from './use-hydrated';

function Probe() {
  const hydrated = useHydrated();
  return h('button', { type: 'submit', disabled: !hydrated }, 'Lançar');
}

describe('useHydrated', () => {
  it('no HTML do servidor é false: o botão de envio sai desabilitado', () => {
    expect(renderToStaticMarkup(h(Probe))).toBe('<button type="submit" disabled="">Lançar</button>');
  });
});
