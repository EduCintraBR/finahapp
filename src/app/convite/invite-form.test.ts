import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { InviteForm } from './invite-form';

// a ação fica de fora: aqui só importa o HTML que o servidor manda antes de o React assumir
vi.mock('./actions', () => ({ acceptInviteAction: vi.fn() }));

const html = renderToStaticMarkup(h(InviteForm));
const tag = (re: RegExp) => html.match(re)?.[0] ?? '';

describe('InviteForm antes de o React assumir', () => {
  it.each(['token', 'name', 'email', 'password', 'passwordRepeat'])(
    '%s sai vazio e somente leitura',
    (id) => {
      const input = tag(new RegExp(`<input[^>]*id="${id}"[^>]*>`));
      expect(input).toContain(' readOnly=""');
      expect(input).toContain(' value=""');
      expect(input).not.toContain(' placeholder=');
    },
  );

  it('o botão sai desabilitado, o que também barra o envio pelo Enter', () => {
    expect(tag(/<button[^>]*type="submit"[^>]*>/)).toContain(' disabled=""');
    expect(tag(/<form[^>]*>/)).not.toContain('data-hydrated');
  });

  it('avisa quem está sem JavaScript', () => {
    expect(tag(/<noscript>.*<\/noscript>/)).toContain(
      'Ative o JavaScript neste navegador para usar o convite com segurança.',
    );
  });

  it('a dica sai ligada ao campo', () => {
    expect(tag(/<input[^>]*id="token"[^>]*>/)).toContain('aria-describedby="token-message"');
    expect(html).toContain('id="token-message"');
  });
});
