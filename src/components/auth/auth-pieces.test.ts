import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AuthenticatorKey, AuthenticatorKeyBlocks, AuthenticatorQr } from './authenticator-key';
import { CopyButton } from './copy-button';
import { RecoveryCodesList } from './recovery-codes-list';

// chave fictícia, do tamanho da real (32 caracteres)
const SECRET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('chave do autenticador', () => {
  it('em texto corrido ou em blocos, o texto sai contínuo, sem espaço', () => {
    for (const piece of [AuthenticatorKey, AuthenticatorKeyBlocks]) {
      const html = renderToStaticMarkup(h(piece, { secret: SECRET }));
      expect(html).toContain('data-testid="totp-secret"');
      expect(text(html)).toBe(SECRET);
    }
  });

  it('são 8 blocos de 4, em 4 pares', () => {
    const html = renderToStaticMarkup(h(AuthenticatorKeyBlocks, { secret: SECRET }));
    expect(html.match(/>[A-Z2-7]{4}</g)).toHaveLength(8);
    expect(html.match(/w-\[max/g)).toHaveLength(4);
  });

  it('o QR guarda o fundo branco e o tamanho', () => {
    const html = renderToStaticMarkup(h(AuthenticatorQr, { src: 'data:image/png;base64,', alt: 'QR' }));
    expect(html).toContain('bg-white');
    expect(html).toContain('width="220" height="220"');
  });
});

it('códigos de recuperação: um item por código, com o data-testid de sempre', () => {
  const html = renderToStaticMarkup(h(RecoveryCodesList, { codes: ['abcd-efgh', 'ijkl-mnop'] }));
  expect(html).toContain('data-testid="recovery-codes"');
  expect(html.match(/<li/g)).toHaveLength(2);
});

it('botão de copiar: não envia o formulário e não põe o valor no HTML', () => {
  const html = renderToStaticMarkup(
    h(CopyButton, { value: SECRET, label: 'Copiar chave', copied: 'Chave copiada', failed: 'Não deu' }),
  );
  expect(html).toContain('type="button"');
  expect(text(html)).toBe('Copiar chave');
  expect(html).toContain('role="status"');
  expect(html).not.toContain(SECRET);
});
