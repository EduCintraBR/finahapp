import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LoginForm } from './login-form';

// a ação de login fica de fora: aqui só importa o HTML que o servidor manda antes de o React assumir
vi.mock('./actions', () => ({ login: vi.fn() }));

const html = renderToStaticMarkup(h(LoginForm, { callbackUrl: '/' }));
const tag = (re: RegExp) => html.match(re)?.[0] ?? '';

describe('LoginForm antes de o React assumir', () => {
  it('email e senha saem somente leitura: o que se digita antes não some no 1º render', () => {
    expect(tag(/<input[^>]*id="email"[^>]*>/)).toContain(' readOnly=""');
    expect(tag(/<input[^>]*id="password"[^>]*>/)).toContain(' readOnly=""');
  });

  it('o botão sai desabilitado, o que também barra o envio pelo Enter', () => {
    expect(tag(/<button[^>]*type="submit"[^>]*>/)).toContain(' disabled=""');
  });

  it('o formulário sai sem data-hydrated', () => {
    expect(tag(/<form[^>]*>/)).not.toContain('data-hydrated');
  });
});
