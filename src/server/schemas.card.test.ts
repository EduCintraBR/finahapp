import { describe, expect, it } from 'vitest';
import { cardInput } from './schemas';

const card = { name: 'Cartão Teste', closingDay: '3', dueDay: '10' };
const store = { name: 'Carnê Teste', kind: 'STORE_CREDIT', firstDueDays: '30', closeBeforeDays: '7' };
const messages = (r: ReturnType<typeof cardInput.safeParse>) => r.error?.issues.map((i) => i.message) ?? [];

describe('cardInput: limite', () => {
  it('cartão próprio sem limite (vazio, só espaço ou ausente) é recusado', () => {
    for (const limitTotal of ['', '   ', undefined]) {
      const r = cardInput.safeParse({ ...card, limitTotal });
      expect(r.success).toBe(false);
      expect(messages(r)).toContain('Informe o limite.');
      expect(r.error!.issues.find((i) => i.message === 'Informe o limite.')!.path).toEqual(['limitTotal']);
    }
  });

  it('crediário sem limite é recusado, mesmo marcado como adicional', () => {
    expect(messages(cardInput.safeParse({ ...store, limitTotal: '' }))).toContain('Informe o limite.');
    expect(
      messages(cardInput.safeParse({ ...store, isAdditional: 'on', holderName: 'Fulana', limitTotal: '' })),
    ).toContain('Informe o limite.');
  });

  it('adicional de terceiro pode ficar sem limite; com limite, ele vale', () => {
    const extra = { ...card, isAdditional: 'on', holderName: 'Fulana' };
    expect(cardInput.parse({ ...extra, limitTotal: '' }).limitTotal).toBeNull();
    expect(cardInput.parse({ ...extra, limitTotal: '500,00' }).limitTotal).toBe(50_000);
  });

  it('com limite, cartão e crediário passam', () => {
    expect(cardInput.parse({ ...card, limitTotal: '1.000,00' }).limitTotal).toBe(100_000);
    expect(cardInput.parse({ ...store, limitTotal: '1.000,00' }).limitTotal).toBe(100_000);
  });
});
