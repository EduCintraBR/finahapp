import { expect, it } from 'vitest';
import { isCommonPassword } from './common-passwords';

it('reconhece senha comum sem diferenciar maiúscula', () => {
  for (const p of ['123456789012', 'Password1234', 'QWERTYUIOP123', 'MinhaSenha123', 'holidaysecure123$']) {
    expect(isCommonPassword(p), p).toBe(true);
  }
});

it('não recusa frase longa nem texto vazio', () => {
  for (const p of ['', 'quatro tijolos azuis no muro', '123456789012 ']) {
    expect(isCommonPassword(p), p).toBe(false);
  }
});
